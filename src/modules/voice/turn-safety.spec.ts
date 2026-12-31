import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PCM_SAMPLE_RATE, packPcm } from "../../audio/pcm";
import { SILERO_WINDOW, SileroVad } from "../../audio/vad";
import { config } from "../../config";
import { VoiceService } from "./voice.service";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const FRAME = 4096;
const frame = (loud: boolean) => {
  const a = new Int16Array(FRAME);
  if (loud) for (let i = 0; i < FRAME; i++) a[i] = 6000 * Math.sin(i / 5);
  return packPcm(a, PCM_SAMPLE_RATE, false);
};

async function call(infer: () => number) {
  const session = { id: "s", studentId: "1", accessToken: "x", scope: {}, recentMessages: [], tutor: {}, state: "LISTENING" };
  const synth: { ok: () => void; fail: () => void }[] = [];
  const tts = {
    synthesize: () =>
      new Promise((res, rej) =>
        synth.push({ ok: () => res({ pcm: new Float32Array(1600), sampleRate: 16000 }), fail: () => rej(new Error("tts 502")) }),
      ),
  };
  const s = {} as never;
  const memory = { get: async () => session, save: async () => undefined } as never;
  const ownership = { claim: async () => "ok", release: async () => true } as never;
  const filler = { enabledFor: () => false, release: () => undefined } as never;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const voice = new VoiceService(memory, ownership, s, s, s, s, s, s, s, tts as never, filler, s) as any;
  const events: string[] = [];
  let audio = 0;
  await voice.attachTransport("s", (e: string) => events.push(e), () => void (audio += 1));
  const live = voice.live.get("s");
  live.vad = new SileroVad({ hangMs: config.vadHangMs, infer: async (_f, state) => ({ p: infer(), state }) });
  live.turnActive = true;
  live.turnId = 1;
  const speech = {
    dispatched: 0, begun: false, failed: false, misses: 0, queue: Promise.resolve(),
    signal: live.abort.signal, turnId: 1, spokenText: "",
  };
  return { voice, live, session, synth, events, speech, audio: () => audio };
}

describe("turn safety", () => {
  it("an interrupted answer finishing late keeps the student's new words", async () => {
    let p = 0;
    const c = await call(() => p);
    c.voice.streamSay(c.live, c.session, c.speech, "First sentence here.");
    c.voice.streamSay(c.live, c.session, c.speech, "Second sentence here.");
    const done = c.voice.finishSpeech(c.live, c.session, c.speech);
    c.synth[0].ok();
    await tick();
    await c.voice.interruptSession("s");
    p = 0.9;
    for (let i = 0; i < 4; i++) {
      c.voice.onPcm("s", frame(true));
      await tick();
    }
    c.synth[1].ok();
    await done;
    assert.equal(c.live.chunks.length, 4);
    assert.equal(c.live.vad.active, true);
  });

  it("a cough does not cancel the answer being prepared", async () => {
    let n = 0;
    const c = await call(() => (n++ < 2 ? 0.9 : 0)); // 64 ms of sound
    const signal = c.live.abort.signal;
    c.voice.onPcm("s", frame(true));
    for (let i = 0; i < 5; i++) c.voice.onPcm("s", frame(false));
    await tick(30);
    assert.equal(signal.aborted, false);
    assert.deepEqual(c.events, []);
    assert.equal(c.live.chunks.length, 0);
  });

  it("real speech while the answer is being prepared still takes over", async () => {
    let n = 0;
    const lateStart = FRAME / SILERO_WINDOW - 1; // speech begins in the last window of a frame
    const c = await call(() => (n++ < lateStart ? 0 : 0.9));
    const signal = c.live.abort.signal;
    c.voice.onPcm("s", frame(true));
    await tick();
    assert.equal(signal.aborted, false);
    c.voice.onPcm("s", frame(true));
    await tick();
    assert.equal(signal.aborted, true);
    assert.equal(c.live.chunks.length, 2, "the first words are kept");
    assert.ok(c.events.includes("student_started_speaking"));
  });

  it("one sentence that cannot be spoken does not end the answer", async () => {
    const c = await call(() => 0);
    for (const t of ["One is here.", "Two is here.", "Three is here.", "Four is here."]) {
      c.voice.streamSay(c.live, c.session, c.speech, t);
    }
    c.synth.forEach((x, i) => (i === 1 ? x.fail() : x.ok()));
    await c.speech.queue;
    assert.equal(c.audio(), 3);
  });

  it("two failures in a row end the audio and say so once", async () => {
    const c = await call(() => 0);
    for (const t of ["One is here.", "Two is here.", "Three is here."]) c.voice.streamSay(c.live, c.session, c.speech, t);
    c.synth.forEach((x) => x.fail());
    await c.voice.finishSpeech(c.live, c.session, c.speech);
    assert.equal(c.audio(), 0);
    assert.equal(c.events.filter((e) => e === "voice_error").length, 1);
  });

  it("tapping Interrupt and staying silent does not report speech", async () => {
    const c = await call(() => 0);
    c.live.speaking = true;
    await c.voice.interruptSession("s");
    assert.deepEqual(c.events, ["ai_interrupted"]);
  });
});
