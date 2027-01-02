/**
 * Where the time of one turn went, from the student's last sound to the tutor's first.
 * No words of the student or the tutor are ever in it.
 */
export type Clock = { start: number; marks: [step: string, at: number][] };

export function mark(clock: Clock | undefined, step: string, at = Date.now()): void {
  if (clock && !clock.marks.some(([s]) => s === step)) clock.marks.push([step, at]);
}

/** "2140 ms | silence 350 | speech to text 240 | front tutor 210 | answer 900 (search 300, AI 400) | voice 440" */
export function timeline(clock: Clock, backend?: Record<string, number>): string {
  let last = clock.start;
  const steps = clock.marks.map(([step, at]) => {
    const ms = at - last;
    last = at;
    return `${step} ${ms}${step === "answer" && backend ? inside(backend) : ""}`;
  });
  return [`${last - clock.start} ms`, ...steps].join(" | ");
}

/** FastAPI sends when each step ended, counted from the start of the answer. */
function inside(backend: Record<string, number>): string {
  let last = 0;
  const steps = Object.entries(backend)
    .sort((a, b) => a[1] - b[1])
    .map(([step, at]) => {
      const ms = at - last;
      last = at;
      return `${step} ${ms}`;
    });
  return steps.length ? ` (${steps.join(", ")})` : "";
}
