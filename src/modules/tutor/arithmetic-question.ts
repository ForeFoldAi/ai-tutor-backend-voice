/**
 * Answer key for a plain arithmetic check question the tutor asked aloud.
 *
 * The voice LLM asks things like "Let's try adding 4 plus 5 plus 6. What do you get?" —
 * the sum sits in the sentence BEFORE the question mark, and it is written in words.
 * FastAPI's SymPy key only reads the question sentence, so no key was stored, the
 * student's "14" was never graded, and the chat LLM cheerfully called it correct.
 *
 * Mirrors spoken_arithmetic_answer() in ai-tutor-backend/app/services/voice_tutor.py.
 */

const NUM = String.raw`-?\d+(?:\.\d+)?`;
const OP = String.raw`[+\-*/]`;
/** Bounded so "2 + 3^2", "√4 + 5" or "(2 + 3) × 4" are never read as a plain "2 + 3". */
const EXPR_RE = new RegExp(
  String.raw`(?<![\w.^)√/])${NUM}(?:\s*${OP}\s*${NUM})+(?![\w.]*\d|\s*[\^²³(!%]|\s*\))`,
  "g",
);
/** "4 + 5 = 9", "4 plus 5 is 9" — already worked out, not being asked. */
const STATED_AFTER = /^\s*(?:=|is|equals|makes|gives)\s*-?\d/i;

function normalize(text: string): string {
  return (
    (text || "")
      .toLowerCase()
      .replace(/(\d),(\d{3})\b/g, "$1$2")
      .replace(/[−–]/g, "-")
      .replace(/[×✕·]/g, "*")
      .replace(/÷/g, "/")
      .replace(/²/g, "^2")
      .replace(/³/g, "^3")
      // "add 4, 5, and 6" / "add 4 and 5" / "adding 7, 8 and 9 together"
      .replace(
        /\b(?:add|adding|sum\s+of|total\s+of)\s+(\d+(?:\s*,\s*\d+)*(?:\s*,?\s*and\s+\d+)?)/g,
        (_, list: string) => list.split(/\s*(?:,\s*and|,|and)\s*/).filter(Boolean).join(" + "),
      )
      // "subtract 4 from 10" → 10 - 4
      .replace(/\b(?:subtract|take\s+away)\s+(\d+)\s+from\s+(\d+)/g, "$2 - $1")
      .replace(/\bmultiplied\s+by\b|\btimes\b|(?<=\d)\s*x\s*(?=\d)/g, " * ")
      .replace(/\bdivided\s+by\b/g, " / ")
      .replace(/\bplus\b/g, " + ")
      .replace(/\bminus\b/g, " - ")
      .replace(/\s+/g, " ")
  );
}

/** Left-to-right with × ÷ before + −. Null on division by zero or junk. */
function evaluate(expr: string): number | null {
  const toks = expr.replace(/\s+/g, "").match(/-?\d+(?:\.\d+)?|[+\-*/]/g);
  if (!toks) return null;
  // Re-join a leading minus that the tokenizer split off as an operator.
  const items: (number | string)[] = [];
  for (const t of toks) {
    const prev = items[items.length - 1];
    if (/^-?\d/.test(t)) {
      if (typeof prev === "number") items.push("+");
      items.push(Number(t));
    } else items.push(t);
  }
  const terms: number[] = [];
  let sign = 1;
  let cur: number | null = null;
  let mulOp = "";
  for (const it of items) {
    if (typeof it === "number") {
      if (cur === null) cur = it;
      else if (mulOp === "*") cur *= it;
      else if (mulOp === "/") {
        if (it === 0) return null;
        cur /= it;
      }
      mulOp = "";
    } else if (it === "*" || it === "/") {
      mulOp = it;
    } else {
      if (cur !== null) terms.push(sign * cur);
      cur = null;
      sign = it === "-" ? -1 : 1;
    }
  }
  if (cur !== null) terms.push(sign * cur);
  if (!terms.length) return null;
  const v = terms.reduce((a, b) => a + b, 0);
  return Number.isFinite(v) ? v : null;
}

function fmt(n: number): string {
  return String(n);
}

/** The arithmetic expression a sentence asks about, or "". */
function askedExpression(sentence: string): string {
  const s = normalize(sentence);
  let found = "";
  for (const m of s.matchAll(EXPR_RE)) {
    const after = s.slice((m.index ?? 0) + m[0].length);
    if (STATED_AFTER.test(after)) continue;
    found = m[0];
  }
  return found;
}

/**
 * Answer to the arithmetic the reply's open question asks, or "".
 * Looks at the question sentence first, then the sentence just before it
 * ("Let's try adding 4 plus 5 plus 6. What do you get?").
 */
export function arithmeticAnswer(reply: string): string {
  const sentences = (reply || "")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const qi = sentences.map((s) => s.includes("?")).lastIndexOf(true);
  if (qi < 0) return "";
  for (const s of [sentences[qi], sentences[qi - 1]]) {
    if (!s) continue;
    const expr = askedExpression(s);
    if (!expr) continue;
    const v = evaluate(expr);
    // A fraction answer can be said many ways ("two and a half", "5 over 2"): leave it to the LLM.
    return v === null || !Number.isInteger(v) ? "" : fmt(v);
  }
  return "";
}

/** The check question with the sum it refers to: "What do you get?" alone means nothing to a grader. */
export function arithmeticQuestionText(reply: string, question: string): string {
  if (!question || askedExpression(question)) return question;
  const sentences = (reply || "")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const qi = sentences.lastIndexOf(question);
  const before = qi > 0 ? sentences[qi - 1] : "";
  return before && askedExpression(before) ? `${before} ${question}` : question;
}
