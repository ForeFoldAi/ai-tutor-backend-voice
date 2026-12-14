/**
 * Why was the answer wrong? (Phase 4, item 18)
 *
 * "Not quite, try again" teaches nothing. When the question is an arithmetic expression
 * we recompute it the common wrong ways and, if the student's number matches one, name
 * that slip — without giving the answer:
 *
 *   left a number out       4 + 5 + 6 → 9 or 11
 *   wrong operation         3 × 4 → 7 (added instead of multiplied)
 *   carrying / borrowing    47 + 38 → 75 (off by 10)
 *   off by one              4 + 5 + 6 → 14
 *   sign                    3 − 8 → 5
 *   added the denominators  3/4 + 1/2 → 4/6
 *   subtracted backwards    3 − 8 → 5 (same as sign for two numbers)
 */
import { wordsToMath } from "./exact-answer";

const NUM = String.raw`-?\d+(?:\.\d+)?`;
const EXPR_RE = new RegExp(String.raw`${NUM}(?:\s*[-+*/×÷x]\s*${NUM})+`, "g");

type Term = { op: string; value: number };

function expressionIn(question: string): Term[] | null {
  const text = wordsToMath(question || "").replace(/[×x]/g, "*").replace(/÷/g, "/").replace(/−/g, "-");
  const found = text.match(EXPR_RE);
  if (!found) return null;
  const expr = found.sort((a, b) => b.length - a.length)[0];
  const parts = expr.match(new RegExp(String.raw`([-+*/])?\s*(${NUM})`, "g")) || [];
  const terms: Term[] = [];
  for (const [i, raw] of parts.entries()) {
    const m = raw.trim().match(new RegExp(String.raw`^([-+*/])?\s*(${NUM})$`));
    if (!m) return null;
    terms.push({ op: i === 0 ? "+" : m[1] || "+", value: Number(m[2]) });
  }
  return terms.length >= 2 ? terms : null;
}

function evaluate(terms: Term[], opOverride?: string): number {
  // Left-to-right with × and ÷ first, matching how the question is meant.
  const ops = terms.map((t, i) => (i === 0 ? "+" : opOverride || t.op));
  const vals = terms.map((t) => t.value);
  const sums: number[] = [vals[0]];
  const signs: string[] = ["+"];
  for (let i = 1; i < vals.length; i++) {
    if (ops[i] === "*" || ops[i] === "/") {
      const last = sums.pop()!;
      sums.push(ops[i] === "*" ? last * vals[i] : last / vals[i]);
    } else {
      sums.push(vals[i]);
      signs.push(ops[i]);
    }
  }
  return sums.reduce((acc, v, i) => (i === 0 ? v : signs[i] === "-" ? acc - v : acc + v), 0);
}

const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;

function fractionSlip(question: string, student: string): string | null {
  const q = question.match(/(\d+)\s*\/\s*(\d+)\s*([+-])\s*(\d+)\s*\/\s*(\d+)/);
  const s = student.match(/(-?\d+)\s*\/\s*(\d+)/) || wordsToMath(student).match(/(-?\d+)\s*\/\s*(\d+)/);
  if (!q || !s) return null;
  const [a, b, op, c, d] = [Number(q[1]), Number(q[2]), q[3], Number(q[4]), Number(q[5])];
  const [n, m] = [Number(s[1]), Number(s[2])];
  const wrongNum = op === "+" ? a + c : a - c;
  if (n === wrongNum && m === b + d) {
    return "It looks like you added the bottom numbers too. With fractions we first make the denominators the same, then add only the tops.";
  }
  if (n === wrongNum && m === b * d && b !== d) {
    return "You found a common denominator, but the top numbers need to be changed to match it before you add them.";
  }
  return null;
}

/** A short, answer-free hint naming the likely slip, or null when nothing matches. */
export function diagnoseMistake(question: string, expected: string, student: string): string | null {
  const frac = fractionSlip(question, student);
  if (frac) return frac;
  const terms = expressionIn(question);
  const said = wordsToMath(student).match(new RegExp(NUM, "g"));
  if (!terms || !said?.length) return null;
  const got = Number(said[said.length - 1]);
  const right = Number.isFinite(Number(expected)) ? Number(expected) : evaluate(terms);
  if (same(got, right)) return null;
  if (terms.length >= 3) {
    for (let i = 0; i < terms.length; i++) {
      const rest = terms.filter((_, j) => j !== i).map((t, j) => (j === 0 ? { ...t, op: "+" } : t));
      if (same(evaluate(rest), got)) {
        return `It looks like one of the numbers was left out. Check that you used all ${terms.length} of them.`;
      }
    }
  }
  const allOps = new Set(terms.slice(1).map((t) => t.op));
  if (allOps.size === 1) {
    const op = [...allOps][0];
    if ((op === "*" || op === "/") && same(evaluate(terms, "+"), got)) {
      return op === "*" ? "It looks like you added the numbers. This one asks you to multiply." : "It looks like you added. This one asks you to divide.";
    }
    if (op === "+" && same(evaluate(terms, "*"), got)) return "It looks like you multiplied. This one asks you to add.";
    if (op === "-" && same(evaluate(terms, "+"), got)) return "It looks like you added. This one asks you to subtract.";
    if (op === "-" && terms.length === 2 && same(terms[1].value - terms[0].value, got)) {
      return "Check the order: we take the second number away from the first, so watch the sign of the answer.";
    }
  }
  if (same(got, -right)) return "The size of your answer is right, but check the sign — is it positive or negative?";
  const diff = Math.abs(got - right);
  if (same(diff, 10) || same(diff, 100)) {
    return "You're close. Check the carrying or borrowing between the columns.";
  }
  if (same(diff, 1)) return "So close — you're just one away. Add it once more, slowly.";
  return null;
}
