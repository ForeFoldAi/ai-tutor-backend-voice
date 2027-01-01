import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PCM_SAMPLE_RATE, packPcm } from "../../audio/pcm";
import { SileroVad } from "../../audio/vad";
import { config } from "../../config";
import { audioPieces } from "./providers/edge.tts";
import { soundsUnfinished } from "./stt-quality";
import { VoiceService } from "./voice.service";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const FRAME = 4096;
const frame = (loud: boolean) => {
  const a = new Int16Array(FRAME);
  if (loud) for (let i = 0; i < FRAME; i++) a[i] = 6000 * Math.sin(i / 5);
  return packPcm(a, PCM_SAMPLE_RATE, false);
};

/** A call whose speech recognition returns `texts` in turn. */
async function call(texts: string[]) {
  const session = { id: "s", studentId: "1", accessToken: "x", scope: { chapterNames: [] }, recentMessages: [], tutor: {}, state: "LISTENING" };
  const s = {} as never;
  const heard: number[] = [];
  const stt = { transcribe: async (pcm: Int16Array) => (heard.push(pcm.length), { text: texts[heard.length - 1], confidence: -0.1 }) };
  const memory = { get: async () => session, save: async () => undefined } as never;
  const ownership = { claim: async () => "ok", release: async () => true } as never;
  const filler = { enabledFor: () => false, release: () => undefined } as never;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const voice = new VoiceService(memory, ownership, s, s, s, s, s, s, stt as never, s, filler, s) as any;
  const asked: string[] = [];
  voice.runTurn = async (_id: string, text: string) => void asked.push(text);
  await voice.attachTransport("s", () => undefined, () => undefined);
  const live = voice.live.get("s");
  let p = 0;
  live.vad = new SileroVad({ hangMs: config.vadHangMs, infer: async (_f, state) => ({ p, state }) });
  const mic = async (loud: boolean, frames: number) => {
    for (let i = 0; i < frames; i++) {
      p = loud ? 0.9 : 0;
      voice.onPcm("s", frame(loud));
      await tick();
    }
  };
  /** One 256 ms frame: loudness, and how many of its 8 windows at the end are voice. */
  const part = async (loud: boolean, voiced: number) => {
    let n = 0;
    live.vad.infer = async (_f: Float32Array, state: Float32Array) => ({ p: n++ >= 8 - voiced ? 0.9 : 0, state });
    voice.onPcm("s", frame(loud));
    await tick();
    live.vad.infer = async (_f: Float32Array, state: Float32Array) => ({ p, state });
  };
  return { mic, asked, heard, part, live, voice };
}

describe("fast replies", () => {
  it("joins a second sentence that starts in a nearly silent frame", async () => {
    const c = await call(["My brother hits me every day.", "My brother hits me every day. I am scared."]);
    c.voice.runTurn = async (_i: string, t: string) => { c.live.turnActive = true; await tick(40); if (c.live.turnActive) c.asked.push(t); };
    await c.mic(true, 4);
    await c.mic(false, 2);
    await c.part(false, 1);
    await c.mic(true, 4);
    await c.mic(false, 2);
    await tick(80);
    assert.equal(c.asked.at(-1), "My brother hits me every day. I am scared.");
    assert.ok(c.heard.at(-1)! > 8 * FRAME, "both sentences were sent to be heard");
  });

  it("a joined sentence answers the step it was said to, not the one its first half moved to", async () => {
    const c = await call(["I understood.", "I understood. Next."]);
    const steps: number[] = [];
    c.voice.runTurn = async (id: string) => {
      const s = await c.voice.memory.get(id);
      steps.push(s.lesson?.step ?? 0);
      s.lesson = { step: (s.lesson?.step ?? 0) + 1 };
      await c.voice.memory.save(s);
    };
    for (let i = 0; i < 2; i++) {
      await c.mic(true, 4);
      await c.mic(false, 2);
      await tick(40);
    }
    assert.deepEqual(steps, [0, 0]);
    await tick(config.vadMergeMs); // a new reply, in two halves, the first one never handled
    c.voice.stt.transcribe = async () => ({ text: "Four times. And it is closed." });
    await c.mic(true, 4);
    c.voice.endUtterance(c.live);
    c.live.utterGen += 1;
    await tick(40);
    assert.equal(c.live.before, undefined, "the snapshot of the reply before is gone");
  });

  it("keeps soft first words for the words that follow, and never answers them alone", async () => {
    const c = await call(["What is cube root?"]);
    await c.part(true, 2);
    await c.mic(false, 2);
    await tick(30);
    assert.deepEqual(c.asked, []);
    await c.mic(true, 3);
    await c.mic(false, 2);
    await tick(30);
    assert.deepEqual(c.asked, ["What is cube root?"]);
    assert.ok(c.heard[0] > 5 * FRAME, "the soft first words are in front");
  });

  it("hears a quick one-word answer said right after the tutor's question", async () => {
    const c = await call(["Six."]);
    c.live.lastSpokeAt = Date.now() - 400; // the word starts 0.4 s after the tutor and is over within 1 s
    await c.mic(true, 4);
    await c.mic(false, 2);
    await tick(30);
    assert.deepEqual(c.asked, ["Six."]);
  });

  it("answers after a short silence", async () => {
    const c = await call(["What is friction?"]);
    await c.mic(true, 4);
    await c.mic(false, 2); // ~0.5 s
    await tick(20);
    assert.deepEqual(c.asked, ["What is friction?"]);
  });

  it("waits when the student stopped mid-sentence, then hears both halves as one question", async () => {
    const c = await call(["Can you tell me about the.", "Can you tell me about the types of friction?"]);
    await c.mic(true, 4);
    await c.mic(false, 2);
    await tick(60);
    assert.deepEqual(c.asked, [], "no answer to half a question");
    await c.mic(true, 4);
    await c.mic(false, 2);
    await tick(80);
    assert.deepEqual(c.asked, ["Can you tell me about the types of friction?"]);
    assert.ok(c.heard[1] >= 8 * FRAME, `both halves are heard: ${c.heard}`);
  });

  it("still answers when nothing more comes", async () => {
    const wait = config.unfinishedWaitMs;
    config.unfinishedWaitMs = 100;
    try {
      const c = await call(["Tell me about."]);
      await c.mic(true, 4);
      await c.mic(false, 2);
      await tick(250);
      assert.deepEqual(c.asked, ["Tell me about."]);
    } finally {
      config.unfinishedWaitMs = wait;
    }
  });

  it("tells half a sentence from a whole one", () => {
    for (const t of ["What is the", "What is the.", "Because", "So friction is...", "I think", "Um", "Can you?", "Explain the,"]) {
      assert.equal(soundsUnfinished(t), true, t);
    }
    for (const t of ["What is friction?", "Six.", "Yes, it is.", "I think so.", "Go on.", "What is this chapter about?", "Stop.", "What does it look like?", "I don't know."]) {
      assert.equal(soundsUnfinished(t), false, t);
    }
  });
});

describe("voice arriving in pieces", () => {
  const later = async function* (chunks: number[], fail = false) {
    for (const n of chunks) {
      await tick(1);
      yield new Uint8Array(n);
    }
    if (fail) throw new Error("line dropped");
  };
  it("loses no sound, whatever size the network delivers", async () => {
    let samples = 0;
    for await (const piece of audioPieces(later([1, 4001, 7, 9000, 3]))) samples += piece.length;
    assert.equal(samples, 13012 / 2);
  });
  it("plays what came before the line dropped, then reports it", async () => {
    let n = 0;
    await assert.rejects(async () => {
      for await (const _ of audioPieces(later([4000, 4000], true))) n += 1;
    });
    assert.equal(n, 2);
  });
});
