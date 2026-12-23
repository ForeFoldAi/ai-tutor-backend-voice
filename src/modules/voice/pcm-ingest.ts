/**
 * Mic audio waiting on Silero. Inference is often slower than realtime on a long call; queueing
 * every frame leaves the student's latest words — and barge-in — stuck behind minutes of old
 * audio. One frame is inferred at a time and only the newest few seconds wait, in order.
 *
 * A barge-in resends up to 8 held frames in one burst. Keeping only the newest of them cut the
 * middle out of a one-word "Stop." (heard as "What?", test 2026-12-23), so they all queue.
 */
export type PcmIngest = {
  busy: boolean;
  waiting: Buffer[];
  /** Bumped on an audible interrupt so audio already queued is not transcribed. */
  epoch: number;
};

/** ~3 s of 256 ms frames: a full barge-in burst plus the live frames that arrive meanwhile. */
export const MAX_WAITING_FRAMES = 12;

export function createPcmIngest(): PcmIngest {
  return { busy: false, waiting: [], epoch: 0 };
}

/** @returns true when the caller should start draining with this buffer. */
export function offerPcm(q: PcmIngest, buf: Buffer): boolean {
  if (q.busy) {
    q.waiting.push(buf);
    if (q.waiting.length > MAX_WAITING_FRAMES) q.waiting.shift();
    return false;
  }
  q.busy = true;
  return true;
}

export function takeNext(q: PcmIngest): Buffer | null {
  return q.waiting.shift() ?? null;
}

/** Drop audio captured before an interrupt. The client resends the words that cut in. */
export function invalidatePcm(q: PcmIngest): void {
  q.epoch += 1;
  q.waiting = [];
}

/** Mark the drain finished. A frame that arrived as we stopped is returned to be restarted. */
export function finishPcm(q: PcmIngest): Buffer | null {
  q.busy = false;
  return q.waiting.shift() ?? null;
}
