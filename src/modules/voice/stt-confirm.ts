/**
 * Confirm what we heard before acting on an unsure transcript (Phase 3, item 14).
 *
 * Grading "fifteen" that was really "fifty", or answering a question the student never
 * asked, is worse than one quick check. When speech-to-text is unsure:
 *   - an answer (a number) while a question is open → "Did you say 15?"
 *   - a question → "Just to check — you asked: <text>?"
 * The next utterance resolves it: yes → use the heard text, no → ask them to repeat,
 * anything else → treat it as a fresh utterance.
 */
import { isNumericAnswer } from "./stt-quality";

/** avg_logprob below which a numeric answer is confirmed (it was kept, but only just). */
const NUMBER_CONFIRM = Number(process.env.STT_CONFIRM_NUMBER_CONFIDENCE ?? "-0.75");
/** avg_logprob below which a longer question is read back before answering. */
const QUESTION_CONFIRM = Number(process.env.STT_CONFIRM_QUESTION_CONFIDENCE ?? "-1.0");

export type ConfirmKind = "answer" | "question";

export function needsConfirmation(
  text: string,
  confidence: number | undefined,
  opts: { awaitingAnswer: boolean },
): ConfirmKind | null {
  if (confidence === undefined || !(text || "").trim()) return null;
  if (/^(0|false|off)$/i.test(process.env.STT_CONFIRM ?? "1")) return null;
  if (opts.awaitingAnswer && isNumericAnswer(text)) return confidence < NUMBER_CONFIRM ? "answer" : null;
  const words = text.trim().split(/\s+/).length;
  if (words >= 4 && confidence < QUESTION_CONFIRM) return "question";
  return null;
}

export function confirmationLine(text: string, kind: ConfirmKind): string {
  const heard = text.trim().replace(/[?.!]+$/, "");
  return kind === "answer" ? `Did you say ${heard}?` : `Just to check, you asked: ${heard}?`;
}

const YES = /^(?:yes|yeah|yep|yup|ya|haan|correct|right|that's right|exactly|sure|ok(?:ay)?|mm+ ?hmm|uh huh)\b/i;
const NO = /^(?:no|nope|nah|not that|wrong|that's wrong|i said|i meant)\b/i;

export type ConfirmReply = "yes" | "no" | "other";

export function confirmReply(utterance: string): ConfirmReply {
  const t = (utterance || "").trim().replace(/^[,.\s]+/, "");
  if (NO.test(t)) return "no";
  if (YES.test(t) && t.split(/\s+/).length <= 4) return "yes";
  return "other";
}
