import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SILERO_WINDOW, SileroVad } from "./vad";

function pcm(n: number): Int16Array {
  return new Int16Array(n).fill(1000);
}

describe("SileroVad", () => {
  it("emits start then stop around hangMs", async () => {
    let p = 0;
    const vad = new SileroVad({
      hangMs: 50,
      infer: async (_frame, state) => ({ p, state }),
    });
    p = 0.9;
    assert.deepEqual(await vad.push(pcm(SILERO_WINDOW)), ["start"]);
    p = 0.1;
    assert.deepEqual(await vad.push(pcm(SILERO_WINDOW)), ["speech"]);
    assert.deepEqual(await vad.push(pcm(SILERO_WINDOW)), ["stop"]);
  });

  it("times silence by the audio, not by when it arrives", async () => {
    let p = 0.9;
    const vad = new SileroVad({ hangMs: 100, infer: async (_frame, state) => ({ p, state }) });
    await vad.push(pcm(SILERO_WINDOW));
    p = 0.1;
    await new Promise((r) => setTimeout(r, 150)); // network stall
    assert.deepEqual(await vad.push(pcm(SILERO_WINDOW)), ["speech"]);
    assert.ok((await vad.push(pcm(SILERO_WINDOW * 4))).includes("stop")); // burst of real silence
  });

  it("reports voiced length without the hang", async () => {
    let p = 0.9;
    const vad = new SileroVad({ hangMs: 50, infer: async (_frame, state) => ({ p, state }) });
    await vad.push(pcm(SILERO_WINDOW * 3));
    p = 0.1;
    await vad.push(pcm(SILERO_WINDOW));
    assert.deepEqual(await vad.push(pcm(SILERO_WINDOW)), ["stop"]);
    assert.equal(vad.lastVoicedMs, 96);
  });
});

it("forgets a long silence, so a single word after it is still heard", async () => {
  const states: number[] = [];
  const vad = new SileroVad({ infer: async (_f, state) => (states.push(state[0]), { p: 0, state: new Float32Array(state.length).fill(1) }) });
  await vad.push(new Int16Array(SILERO_WINDOW * 18));
  assert.deepEqual([states[1], states[15], states[16], states[17]], [1, 1, 0, 1]);
});

it("each window is sent with the 64 samples before it", async () => {
  const seen: Float32Array[] = [];
  const vad = new SileroVad({ infer: async (f, state) => (seen.push(f.slice()), { p: 0, state }) });
  await vad.push(Int16Array.from({ length: 700 }, (_, i) => i));
  await vad.push(Int16Array.from({ length: 700 }, (_, i) => 700 + i));
  assert.deepEqual(seen.map((f) => f.length), [576, 576]);
  assert.equal(Math.round(seen[1][0] * 32768), 512 - 64);
  assert.equal(Math.round(seen[1][64] * 32768), 512);
});
