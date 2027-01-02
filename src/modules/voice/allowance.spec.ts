import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Allowance } from "./allowance";
import { playedUntil } from "./voice.service";

describe("voice limits", () => {
  it("allows a burst, then refuses, then refills", () => {
    const a = new Allowance(2, 1);
    const t = Date.now();
    assert.deepEqual([a.take(1, t), a.take(1, t), a.take(1, t), a.take(1, t + 1100)], [true, true, false, true]);
  });
  it("never limits normal speech, even after a stalled minute arrives at once", () => {
    const a = new Allowance(2 * 1024 * 1024, 64 * 1024);
    const t = Date.now();
    assert.equal(a.take(60 * 32_000, t), true);
    for (let s = 1; s < 600; s += 1) assert.equal(a.take(32_000, t + s * 1000), true);
  });
});

describe("a lesson that starts by itself", () => {
  it("knows when the student has heard the last words", () => {
    assert.equal(playedUntil(undefined), 0);
    assert.equal(playedUntil({ parts: [{ text: "a", from: 1, to: 500 }, { text: "b", from: 500, to: 900 }] }), 900);
  });
});
