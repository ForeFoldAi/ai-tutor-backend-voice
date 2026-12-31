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
