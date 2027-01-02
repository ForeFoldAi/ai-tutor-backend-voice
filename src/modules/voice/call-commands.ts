/**
 * Things a student says to steer the call rather than ask a question (Phase 3, item 17).
 * Handled without the LLM, so they work instantly and never get misread as a question.
 *
 *   "slower" / "slow down" / "too fast"      → speak 15% slower (down to -30%)
 *   "faster" / "speed up"                    → speak 10% faster (up to +20%)
 *   "normal speed"                           → back to normal
 *   "repeat that" / "say that again" / "pardon" → the last reply again, word for word
 *   "stop" / "wait" / "hold on" / "one second"  → stop talking and listen (no answer, no lesson move)
 *
 * "Repeat step 2" and "explain that again more simply" are NOT commands: they need the
 * conversation, so they still go to the tutor.
 */

export type CallCommand =
  | { kind: "rate"; offset: number; line: string }
  | { kind: "repeat" }
  | { kind: "stop"; line: string };

const SLOWER = /^(?:(?:please|can you|could you|sir|ma'?am|miss)\s+)*(?:speak\s+|talk\s+|go\s+)?(?:a\s+(?:bit|little)\s+)?(?:slower|more slowly|slowly|slow down)(?:\s+please)?[.!?]*$|^(?:you(?:'re| are)\s+)?(?:speaking\s+|talking\s+|going\s+)?too fast[.!?]*$/i;
const FASTER = /^(?:(?:please|can you|could you)\s+)*(?:speak\s+|talk\s+|go\s+)?(?:a\s+(?:bit|little)\s+)?(?:faster|quicker|speed up)(?:\s+please)?[.!?]*$|^(?:you(?:'re| are)\s+)?(?:speaking\s+|talking\s+|going\s+)?too slow(?:ly)?[.!?]*$/i;
const NORMAL = /^(?:(?:please|can you)\s+)*(?:speak\s+|talk\s+)?(?:at\s+)?(?:normal|regular|usual)\s+(?:speed|pace)(?:\s+please)?[.!?]*$/i;
const REPEAT = /^(?:(?:please|sorry|can you|could you)\s*,?\s*)*(?:repeat(?:\s+(?:that|it|again|please))?|say (?:that|it) again|come again|pardon(?: me)?|what did you say|i didn'?t (?:hear|catch) (?:that|you)|once more)(?:\s+please)?[.!?]*$/i;

const HALT = String.raw`(?:stop(?:\s+(?:it|that|talking|there))?|wait(?:\s+a\s+(?:sec(?:ond)?|minute|moment))?|hold\s+on|hang\s+on|pause|be\s+quiet|sh+|one\s+(?:sec(?:ond)?|minute|moment)|just\s+a\s+(?:sec(?:ond)?|minute|moment))`;
const STOP = new RegExp(
  String.raw`^(?:(?:okay|ok|please|no|hey|sorry|teacher|sir|ma'?am|miss)[\s,.!]+)*${HALT}(?:[\s,.!]+${HALT})*(?:[\s,]+please)?[.!]*$`,
  "i",
);
/** "…plane mirror, stop." — a stop said just after a question, merged into it by the VAD. */
const TRAILING_STOP = new RegExp(String.raw`[,.!?;]+\s*${HALT}(?:[\s,]+please)?[.!]*$`, "i");

/** Said when the student stops the tutor: short, so the floor goes straight back to them. */
export const STOP_LINE = "Okay, I'm listening.";

/** "Wait, I want to drink water": a break needs no answer and no lesson question thrown after it. */
const BREAK = /^(?!.*\b(?:why|what|how|when|much|should)\b)(?:[a-z' ]{0,20}[,.]?\s+)?(?:i|can i|may i)\s+(?:(?:want|need|have|am going|will)\s+(?:to\s+)?)?(?:go\s+(?:to|for)\s+)?(?:drink(?:\s+(?:some|a little))?\s+water|(?:the\s+|a\s+)?(?:toilet|washroom|bathroom|restroom|break)|(?:take|have)\s+a\s+break)[.!?]*$/i;
const BREAK_LINE = "Sure, take your time. Tell me when you are back.";

/** The question without a "stop"/"wait" the student tacked on after it; unchanged otherwise. */
export function stripTrailingStop(utterance: string): string {
  const t = (utterance || "").trim();
  const m = TRAILING_STOP.exec(t);
  if (!m) return t;
  const rest = t.slice(0, m.index).trim();
  if (rest.split(/\s+/).length < 3) return t;
  if (/[?.!]$/.test(rest)) return rest;
  return /^(?:what|why|how|who|where|when|which|is|are|was|were|do|does|did|can|could|will|would|should)\b/i.test(rest)
    ? `${rest}?`
    : `${rest}.`;
}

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
  if (BREAK.test(t)) return { kind: "stop", line: BREAK_LINE };
  if (STOP.test(t)) return { kind: "stop", line: STOP_LINE };
  return null;
}
