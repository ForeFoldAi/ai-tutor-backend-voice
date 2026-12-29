/**
 * The student's Normal reply / Topic lesson toggle (AI Voice; AI Tutor text has the same in
 * the frontend's lib/text-lesson.ts).
 *   normal — every question gets one answer; no lesson starts, a running one is paused.
 *   lesson — any question opens the topic that teaches it, step by step.
 */
export type ReplyMode = "normal" | "lesson";

export function normalizeReplyMode(raw: unknown): ReplyMode | undefined {
  const v = String(raw ?? "").trim().toLowerCase();
  return v === "normal" || v === "lesson" ? v : undefined;
}

/** Said when the topic named is not in this chapter ("start topic 50"); "3" then picks topic 3. */
export const WHICH_TOPIC_SPEECH =
  "I couldn't match that to a topic in this chapter. Which topic should we start with? Say a topic number, like topic 1, or its name.";
