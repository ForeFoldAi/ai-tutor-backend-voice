import { Injectable, Logger } from "@nestjs/common";
import { config } from "../../../config";
import type { SessionScope } from "../../tutor/interfaces";
import { ITTSProvider, SpokenAudio } from "../interfaces/voice-provider";

/**
 * Indian English TTS, by way of the FastAPI backend's existing Edge TTS stack.
 *
 * Why not talk to Microsoft directly from here: the read-aloud endpoint refuses
 * every raw-PCM output format ("Unsupported Edge output format") and only emits
 * MP3/Opus, so a direct client would need an MP3 decoder in Node — there is no
 * ffmpeg on the host and nothing installed that decodes it. It also gates on a
 * Sec-MS-GEC token derived from a Chromium version string that Microsoft
 * rotates; the Python edge-tts package tracks that for us and the FastAPI side
 * already depends on it. So: POST the text, get PCM16 @16kHz back, which is
 * already this pipeline's wire format.
 *
 * Costs a localhost round trip per chunk and requires FastAPI to be up — which
 * it must be regardless, since every RAG answer goes through it.
 */
@Injectable()
export class EdgeTtsProvider implements ITTSProvider {
  private readonly log = new Logger(EdgeTtsProvider.name);

  private headers(token: string): Record<string, string> {
    if (config.voiceInternalToken) return { "X-Voice-Token": config.voiceInternalToken };
    if (token) return { Authorization: `Bearer ${token}` };
    throw new Error("edge tts needs VOICE_INTERNAL_TOKEN or a student access token");
  }

  /** A call is starting: FastAPI opens its connections and loads this chapter, so the first answer is not the slowest. */
  async warm(token = "", scope?: SessionScope): Promise<void> {
    try {
      const res = await fetch(`${config.tutorApiUrl}/auth/voice-warm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...this.headers(token) },
        body: JSON.stringify({
          board: scope?.board || "",
          class_level: scope?.classLevel || "",
          subject: scope?.subject || "",
          chapter_ids: scope?.chapterIds || [],
        }),
        signal: AbortSignal.timeout(config.edgeTtsTimeoutMs),
      });
      await res.body?.cancel();
    } catch (err) {
      this.log.debug(`warm: ${err}`);
    }
  }

  async synthesize(
    text: string,
    token = "",
    rateOffset = 0,
    stream = false,
  ): Promise<SpokenAudio> {
    const spoken = toSpeakable(text);
    if (!spoken) return { pcm: new Float32Array(0), sampleRate: 16000 };

    const headers = { "Content-Type": "application/json", ...this.headers(token) };

    // Limits silence, not length: a long sentence still arriving after 8 s was cut in the middle.
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new Error("edge tts went quiet")), config.edgeTtsTimeoutMs);
    timer.unref();
    const res = await fetch(`${config.tutorApiUrl}/auth/voice-tts-pcm`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        text: spoken,
        voice: config.edgeTtsVoice,
        ...(rateOffset ? { rate_offset: rateOffset } : {}),
      }),
      signal: ctl.signal,
    });
    if (!res.ok) {
      clearTimeout(timer);
      // Close the unread body: left open, the timeout can still fire on it later, outside
      // any handler, and take the whole server down.
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`edge tts http ${res.status}`);
    }
    const sampleRate = Number(res.headers.get("X-Sample-Rate")) || 16000;
    if (stream && res.body) {
      const rest = audioPieces(res.body, () => timer.refresh(), () => clearTimeout(timer));
      const first = await rest.next();
      if (first.done) throw new Error("edge tts sent no audio");
      return { pcm: first.value, sampleRate, rest };
    }
    const buf = Buffer.from(await res.arrayBuffer().finally(() => clearTimeout(timer)));
    return { pcm: pcmToFloat(buf), sampleRate };
  }
}

/** 100 ms of 16 kHz PCM16: small enough to start at once, big enough not to flood the socket. */
const PIECE_BYTES = 3200;

/**
 * The audio as it arrives. Read to the end at once, even if nobody listens any more: a body left
 * open can fail later, outside any handler, and take the whole server down.
 */
export async function* audioPieces(
  body: AsyncIterable<Uint8Array>,
  onChunk: () => void = () => undefined,
  onEnd: () => void = () => undefined,
): AsyncGenerator<Float32Array, void> {
  const ready: Buffer[] = [];
  let done = false;
  let failure: unknown;
  let wake: () => void = () => undefined;
  void (async () => {
    let held: Buffer = Buffer.alloc(0);
    try {
      for await (const chunk of body) {
        onChunk();
        held = Buffer.concat([held, chunk]);
        if (held.length < PIECE_BYTES) continue;
        const even = held.length & ~1;
        ready.push(held.subarray(0, even));
        held = held.subarray(even);
        wake();
      }
    } catch (err) {
      failure = err;
    }
    onEnd();
    if (held.length > 1) ready.push(held);
    done = true;
    wake();
  })();
  for (;;) {
    while (ready.length) yield pcmToFloat(ready.shift()!);
    if (done) break;
    await new Promise<void>((r) => (wake = r));
  }
  if (failure) throw failure;
}

/** The endpoint returns mono signed 16-bit little-endian PCM. */
function pcmToFloat(buf: Buffer): Float32Array {
  const n = Math.floor(buf.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 0x8000;
  return out;
}

/** Markdown / list / LaTeX markers out, words in: the student hears prose, not symbols. */
export function toSpeakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/\$\$?([^$]+)\$\$?/g, "$1")
    .replace(/\\(?:frac|dfrac)\{([^}]*)\}\{([^}]*)\}/g, "$1 over $2")
    .replace(/\^\{?2\}?(?![0-9])/g, " squared")
    .replace(/\^\{?3\}?(?![0-9])/g, " cubed")
    .replace(/[*#_~>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
