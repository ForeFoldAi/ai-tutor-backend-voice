/**
 * Things a student says to steer the call rather than ask a question (Phase 3, item 17).
 * Handled without the LLM, so they work instantly and never get misread as a question.
 *
 *   "slower" / "slow down" / "too fast"      → speak 15% slower (down to -30%)
 *   "faster" / "speed up"                    → speak 10% faster (up to +20%)
 *   "normal speed"                           → back to normal
 *   "repeat that" / "say that again" / "pardon" → the last reply again, word for word
 *
 * "Repeat step 2" and "explain that again more simply" are NOT commands: they need the
 * conversation, so they still go to the tutor.
 */

export type CallCommand =
  | { kind: "rate"; offset: number; line: string }
  | { kind: "repeat" };

const SLOWER = /^(?:(?:please|can you|could you|sir|ma'?am|miss)\s+)*(?:speak\s+|talk\s+|go\s+)?(?:a\s+(?:bit|little)\s+)?(?:slower|more slowly|slowly|slow down)(?:\s+please)?[.!?]*$|^(?:you(?:'re| are)\s+)?(?:speaking\s+|talking\s+|going\s+)?too fast[.!?]*$/i;
const FASTER = /^(?:(?:please|can you|could you)\s+)*(?:speak\s+|talk\s+|go\s+)?(?:a\s+(?:bit|little)\s+)?(?:faster|quicker|speed up)(?:\s+please)?[.!?]*$|^(?:you(?:'re| are)\s+)?(?:speaking\s+|talking\s+|going\s+)?too slow(?:ly)?[.!?]*$/i;
const NORMAL = /^(?:(?:please|can you)\s+)*(?:speak\s+|talk\s+)?(?:at\s+)?(?:normal|regular|usual)\s+(?:speed|pace)(?:\s+please)?[.!?]*$/i;
const REPEAT = /^(?:(?:please|sorry|can you|could you)\s*,?\s*)*(?:repeat(?:\s+(?:that|it|again|please))?|say (?:that|it) again|come again|pardon(?: me)?|what did you say|i didn'?t (?:hear|catch) (?:that|you)|once more)(?:\s+please)?[.!?]*$/i;

export function callCommand(utterance: string, currentOffset = 0): CallCommand | null {
  const t = (utterance || "").trim();
  if (!t || t.split(/\s+/).length > 8) return null;
  if (SLOWER.test(t)) {
    return { kind: "rate", offset: Math.max(-30, currentOffset - 15), line: "Sure, I'll slow down." };
  }
  if (FASTER.test(t)) {
    return { kind: "rate", offset: Math.min(20, currentOffset + 10), line: "Okay, I'll speak a little faster." };
  }
  if (NORMAL.test(t)) return { kind: "rate", offset: 0, line: "Okay, back to my normal speed." };
  if (REPEAT.test(t)) return { kind: "repeat" };
  return null;
}
