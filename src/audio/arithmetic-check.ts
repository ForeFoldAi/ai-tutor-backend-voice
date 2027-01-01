/**
 * Correct wrong arithmetic in a sentence before it is spoken.
 *
 * Mirrors ai-tutor-backend/app/services/arithmetic_check.py. The chat fixes the
 * whole answer once it is finished, but voice speaks each sentence as it
 * arrives, so a wrong sum would be heard before that fix runs:
 *
 *   powers    2⁵ = 64 → 32 · 2^5 is 64 → 32
 *   products  3 × 3 × 3 = 9 → 27
 *   sums      5² + 12² = 144 + 144 = 169 → 5² + 12² = 25 + 144 = 169 · 3 + 4 = 8 → 7
 *
 * Only exact integer claims are touched; anything ambiguous is left alone.
 */

const SUP: Record<string, string> = {
  "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
};
const NUM = String.raw`(?<![\d,.])\d{1,6}(?![.,]?\d)`;
const RESULT = String.raw`(\**\s*)(\d{1,3}(?:,\d{2,3})+|\d{1,12})(\s*\**)(?!\d|[⁰¹⁴⁵⁶⁷⁸⁹⁻]|\s*(?:[\^²³×✕*/·÷:√(]|\\times|\\cdot|[+\-−]\s*\d))`;
const EQ = String.raw`\s*(?:=|is|equals|gives(?:\s+you)?|makes)\s*`;

const POWER_RE = new RegExp(
  String.raw`\b(${NUM})\s*(?:\^|\*\*|([⁰¹²³⁴⁵⁶⁷⁸⁹]+)|\s+to\s+the\s+power(?:\s+of)?\s+)\s*(${NUM})?(\**)${EQ}${RESULT}`,
  "gi",
);
const PRODUCT_RE = new RegExp(String.raw`\b(${NUM}(?:\s*[×✕*]\s*${NUM}|\s+x\s+${NUM})+)\s*=\s*${RESULT}`, "gi");

const POW = String.raw`\d{1,6}(?:\s*\^\s*\{?\s*\d\s*\}?|[²³])?`;
const MUL = String.raw`(?:×|✕|\*|\\times|\\cdot|·)`;
const TERM = String.raw`${POW}(?:\s*${MUL}\s*${POW})*`;
const EXPR = String.raw`${TERM}(?:\s*[+\-−]\s*${TERM})*`;
const CHAIN_RE = new RegExp(String.raw`(?<![\w^.,{}/])(${EXPR}(?:\s*=\s*${EXPR})+)(?![\w.,]?\d|[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]|\s*[/(^×*÷:√])`, "g");

const MAX_EXP = 30;
const OP_BEFORE = /(?:(?<!\*)\*|[}×✕/÷·+\-−(^]|\\times|\\cdot|\\div)$/;
const OP_BEFORE_CHAIN = /(?:(?<!\*)\*|[}×✕/÷·+\-−(^=]|\\times|\\cdot|\\div)$/;
const OP_AFTER = /^(?:\*(?!\*)|[×✕/÷·+\-−^(]|\\times|\\cdot|\\div)/;

/** True when the match is one piece of a bigger sum ("5^2 + 12^2 = 169": not "12^2 = 169"). */
function insideLongerExpression(text: string, start: number, re = OP_BEFORE): boolean {
  return re.test(text.slice(0, start).trimEnd());
}

function asInt(s: string): number {
  return Number(s.replace(/,/g, ""));
}

function fixPowers(text: string): string {
  return text.replace(POWER_RE, (whole, ...rest) => {
    const offset = rest[rest.length - 2] as number;
    const [base, sup, expPlain, , , claimed, tail] = rest as string[];
    if (insideLongerExpression(text, offset)) return whole;
    const expTxt = sup ? [...sup].map((c) => SUP[c] ?? c).join("") : expPlain || "";
    if (!/^\d+$/.test(expTxt)) return whole;
    const exp = Number(expTxt);
    if (exp > MAX_EXP) return whole;
    const right = Number(base) ** exp;
    if (!Number.isSafeInteger(right) || asInt(claimed) === right) return whole;
    // The claimed number is followed only by its trailing bold markers.
    const end = whole.length - (tail ?? "").length;
    const startIdx = end - claimed.length;
    return whole.slice(0, startIdx) + String(right) + whole.slice(end);
  });
}

function fixProducts(text: string): string {
  return text.replace(PRODUCT_RE, (whole, factorsTxt: string, _lead: string, claimed: string, tail: string, offset: number) => {
    if (insideLongerExpression(text, offset)) return whole;
    const right = (factorsTxt.match(/\d+/g) ?? []).reduce((p, f) => p * Number(f), 1);
    if (!Number.isSafeInteger(right) || asInt(claimed) === right) return whole;
    const end = whole.length - (tail ?? "").length;
    return whole.slice(0, end - claimed.length) + String(right) + whole.slice(end);
  });
}

function termValue(term: string): number {
  let value = 1;
  for (const factor of term.trim().split(/\s*(?:×|✕|\*|\\times|\\cdot|·)\s*/)) {
    const f = factor.replace(/²/g, "^2").replace(/³/g, "^3").trim();
    const m = /^(\d+)\s*(?:\^\s*\{?\s*(\d)\s*\}?)?$/.exec(f);
    if (!m) throw new Error(term);
    value *= Number(m[1]) ** Number(m[2] ?? 1);
  }
  return value;
}

function terms(expr: string): { terms: string[]; signs: string[] } {
  const parts = expr.trim().split(/\s*([+\-−])\s*/);
  const out = { terms: [parts[0]], signs: ["+"] };
  for (let i = 1; i < parts.length; i += 2) {
    out.signs.push(parts[i]);
    out.terms.push(parts[i + 1]);
  }
  return out;
}

function value(expr: string): number {
  const { terms: ts, signs } = terms(expr);
  return ts.reduce((sum, t, i) => sum + termValue(t) * (signs[i] === "-" || signs[i] === "−" ? -1 : 1), 0);
}

function hasOperation(expr: string): boolean {
  return /[+\-−×✕*^²³·]|\\times|\\cdot/.test(expr);
}

/** Make every step of "a = b = c" agree with the first step, which states the sum. */
function fixChains(text: string): string {
  return text.replace(CHAIN_RE, (whole: string, chain: string, offset: number) => {
    if (insideLongerExpression(text, offset, OP_BEFORE_CHAIN)) return whole;
    if (OP_AFTER.test(text.slice(offset + whole.length).trimStart())) return whole;
    const pieces = chain.split(/(\s*=\s*)/);
    const exprs = pieces.filter((_, i) => i % 2 === 0);
    const seps = pieces.filter((_, i) => i % 2 === 1);
    const first = exprs[0];
    if (!hasOperation(first)) return whole;
    let target: number;
    let firstTerms: ReturnType<typeof terms>;
    let firstValues: number[];
    try {
      target = value(first);
      firstTerms = terms(first);
      firstValues = firstTerms.terms.map(termValue);
    } catch {
      return whole;
    }
    let changed = false;
    const out = [first];
    for (const expr of exprs.slice(1)) {
      let ok: boolean;
      try {
        ok = value(expr) === target;
      } catch {
        return whole;
      }
      if (ok) {
        out.push(expr);
        continue;
      }
      const t = terms(expr);
      const lead = expr.slice(0, expr.length - expr.trimStart().length);
      const trail = expr.slice(expr.trimEnd().length);
      if (t.terms.length === 1 && !hasOperation(expr) && target >= 0) {
        out.push(`${lead}${target}${trail}`);
      } else if (
        t.terms.length > 1 &&
        t.terms.length === firstTerms.terms.length &&
        t.signs.join() === firstTerms.signs.join()
      ) {
        // The step that works out each term: "144 + 144" → "25 + 144".
        let body = String(firstValues[0]);
        t.signs.slice(1).forEach((sg, i) => (body += ` ${sg} ${firstValues[i + 1]}`));
        out.push(`${lead}${body}${trail}`);
      } else {
        return whole;
      }
      changed = true;
    }
    if (!changed) return whole;
    const fixed = out.map((e, i) => e + (seps[i] ?? "")).join("");
    return whole.replace(chain, fixed);
  });
}

/** Return `text` with wrong power / product / sum results replaced by the right value. */
export function fixArithmeticClaims(text: string): string {
  if (!text || !/\d/.test(text)) return text;
  try {
    return fixChains(fixProducts(fixPowers(text)));
  } catch {
    return text; // never break a spoken sentence over a checker bug
  }
}
