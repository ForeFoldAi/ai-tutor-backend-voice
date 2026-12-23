import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPcmIngest, finishPcm, invalidatePcm, MAX_WAITING_FRAMES, offerPcm, takeNext } from "./pcm-ingest";

const frame = (n: number) => Buffer.from([n]);

describe("pcm ingest", () => {
  it("keeps a whole barge-in burst in order", () => {
    const q = createPcmIngest();
    assert.equal(offerPcm(q, frame(1)), true);
    assert.equal(offerPcm(q, frame(2)), false);
    assert.equal(offerPcm(q, frame(3)), false);
    assert.deepEqual([takeNext(q)?.[0], takeNext(q)?.[0], takeNext(q)], [2, 3, null]);
  });

  it("drops the oldest frames when inference falls behind", () => {
    const q = createPcmIngest();
    for (let i = 0; i <= MAX_WAITING_FRAMES + 2; i++) offerPcm(q, frame(i));
    assert.equal(q.waiting.length, MAX_WAITING_FRAMES);
    assert.equal(takeNext(q)?.[0], 3);
  });

  it("drops audio queued before an interrupt", () => {
    const q = createPcmIngest();
    offerPcm(q, frame(1));
    offerPcm(q, frame(2));
    const epoch = q.epoch;
    invalidatePcm(q);
    assert.notEqual(q.epoch, epoch);
    assert.equal(q.waiting.length, 0);
  });

  it("hands a frame that arrived at the end of a drain back to the caller", () => {
    const q = createPcmIngest();
    offerPcm(q, frame(1));
    q.waiting.push(frame(4));
    const pending = finishPcm(q);
    assert.equal(pending?.[0], 4);
    assert.equal(q.busy, false);
    assert.equal(offerPcm(q, pending!), true);
  });
});