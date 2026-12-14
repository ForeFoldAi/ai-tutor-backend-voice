/**
 * Exact grading for answers that aren't a single whole number (Phase 1, item 4).
 *
 * gradeNumeric handled "15" only; "3/4", "0.75", "three fourths", "1 1/2", "x = 4" and
 * "2x + 3" went to the LLM grader, which can call a wrong answer correct. This reads both
 * sides exactly:
 *   numbers     3/4 = 0.75 = "three fourths" = 6/8, "one and a half" = 3/2, "minus 3" = -3
 *   expressions 2x + 3 = 3 + 2x (checked at several random points)
 * null → can't read one side exactly; the caller keeps its other grading.
 */

const ONES: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, lakh: 100000, lakhs: 100000 };
const ORDINAL: Record<string, number> = {
  half: 2, halves: 2, third: 3, thirds: 3, fourth: 4, fourths: 4, quarter: 4, quarters: 4,
  fifth: 5, fifths: 5, sixth: 6, sixths: 6, seventh: 7, sevenths: 7, eighth: 8, eighths: 8,
  ninth: 9, ninths: 9, tenth: 10, tenths: 10,
};

/** "twenty five" -> "25", "three fourths" -> "3/4", "x squared plus 2" -> "x^2 + 2". */
export function wordsToMath(text: string): string {
  let t = (text || "").toLowerCase().replace(/([a-z])-([a-z])/g, "$1 $2");
  const words = [...Object.keys(ONES), ...Object.keys(SCALES)].join("|");
  t = t.replace(new RegExp(`\\b(?:${words})(?:\\s+(?:and\\s+)?(?:${words}))*\\b`, "g"), (run) => {
    let total = 0;
    let cur = 0;
    for (const w of run.split(/\s+/)) {
      if (w === "and") continue;
      if (w in ONES) cur += ONES[w];
      else if (w in SCALES) {
        cur = Math.max(cur, 1) * SCALES[w];
        if (SCALES[w] >= 1000) {
          total += cur;
          cur = 0;
        }
      }
    }
    return String(total + cur);
  });
  t = t.replace(/\b(\d+)\s+and\s+a\s+half\b/g, (_m, n) => `${Number(n) * 2 + 1}/2`);
  t = t.replace(/\b(\d+)\s+and\s+(?:a|one)\s+quarter\b/g, (_m, n) => `${Number(n) * 4 + 1}/4`);
  t = t.replace(/\b(\d+)\s+and\s+3\s+quarters\b/g, (_m, n) => `${Number(n) * 4 + 3}/4`);
  t = t.replace(/\b(?:a|one)\s+half\b/g, "1/2");
  t = t.replace(new RegExp(`\\b(\\d+)\\s+(${Object.keys(ORDINAL).join("|")})\\b`, "g"), (_m, n, d) => `${n}/${ORDINAL[d]}`);
  t = t.replace(/\b(?:minus|negative)\s+(?=\d)/g, "-");
  t = t.replace(/\bpoint\s+(\d+)/g, ".$1").replace(/(\d)\s+\.(\d)/g, "$1.$2");
  t = t.replace(/\bplus\b/g, "+").replace(/\bminus\b/g, "-");
  t = t.replace(/\btimes\b|\bmultiplied by\b|\binto\b/g, "*").replace(/\bover\b|\bdivided by\b/g, "/");
  t = t.replace(/\bsquared\b/g, "^2").replace(/\bcubed\b/g, "^3");
  return t;
}

type Tok = { k: "num"; v: number } | { k: "var"; v: string } | { k: "op"; v: string };

function tokenize(src: string): Tok[] | null {
  const s = src
    .replace(/²/g, "^2")
    .replace(/³/g, "^3")
    .replace(/[×✕·]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[−–]/g, "-")
    .replace(/(\d),(?=\d{2,3}\b)/g, "$1");
  const out: Tok[] = [];
  const re = /\s*(\d+(?:\.\d+)?|[a-z]|[-+*/^()])/gy;
  let m: RegExpExecArray | null;
  let pos = 0;
  while ((m = re.exec(s))) {
    pos = re.lastIndex;
    const t = m[1];
    const prev = out[out.length - 1];
    const tok: Tok = /\d/.test(t) ? { k: "num", v: Number(t) } : /[a-z]/.test(t) ? { k: "var", v: t } : { k: "op", v: t };
    // Implicit multiplication: 2x, 2(x+1), (a)(b), x y
    const startsValue = tok.k !== "op" || tok.v === "(";
    const endsValue = prev && (prev.k !== "op" || prev.v === ")");
    if (startsValue && endsValue) out.push({ k: "op", v: "*" });
    out.push(tok);
  }
  if (s.slice(pos).trim()) return null;
  return out.length ? out : null;
}

const PREC: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, "^": 3, "neg": 4 };

/** Shunting-yard to RPN; null on a malformed expression. */
function toRpn(toks: Tok[]): (Tok | { k: "neg" })[] | null {
  const out: (Tok | { k: "neg" })[] = [];
  const ops: string[] = [];
  let expectValue = true;
  for (const t of toks) {
    if (t.k !== "op") {
      out.push(t);
      expectValue = false;
    } else if (t.v === "(") {
      ops.push("(");
      expectValue = true;
    } else if (t.v === ")") {
      while (ops.length && ops[ops.length - 1] !== "(") out.push(opTok(ops.pop()!));
      if (!ops.length) return null;
      ops.pop();
      expectValue = false;
    } else {
      let op = t.v;
      if (expectValue) {
        if (op === "-") op = "neg";
        else if (op === "+") continue;
        else return null;
      }
      while (ops.length) {
        const top = ops[ops.length - 1];
        if (top === "(") break;
        const right = op === "^" || op === "neg";
        if (PREC[top] > PREC[op] || (PREC[top] === PREC[op] && !right)) out.push(opTok(ops.pop()!));
        else break;
      }
      ops.push(op);
      expectValue = true;
    }
  }
  while (ops.length) {
    const op = ops.pop()!;
    if (op === "(") return null;
    out.push(opTok(op));
  }
  return out;
}

function opTok(op: string): Tok | { k: "neg" } {
  return op === "neg" ? { k: "neg" } : { k: "op", v: op };
}

function evalRpn(rpn: (Tok | { k: "neg" })[], vars: Record<string, number>): number | null {
  const st: number[] = [];
  for (const t of rpn) {
    if (t.k === "num") st.push(t.v);
    else if (t.k === "var") {
      if (!(t.v in vars)) return null;
      st.push(vars[t.v]);
    } else if (t.k === "neg") {
      if (!st.length) return null;
      st.push(-st.pop()!);
    } else {
      const b = st.pop();
      const a = st.pop();
      if (a === undefined || b === undefined) return null;
      st.push(t.v === "+" ? a + b : t.v === "-" ? a - b : t.v === "*" ? a * b : t.v === "/" ? a / b : a ** b);
    }
  }
  return st.length === 1 && Number.isFinite(st[0]) ? st[0] : null;
}

interface Parsed {
  rpn: (Tok | { k: "neg" })[];
  vars: string[];
}

function parse(text: string): Parsed | null {
  let t = wordsToMath(text).replace(/\*\*/g, "");
  if (t.includes("=")) t = t.slice(t.lastIndexOf("=") + 1);
  // Mixed number "1 1/2" is 1 + 1/2, not 1 × 1/2.
  t = t.replace(/(^|[^\d/.])(\d+)\s+(\d+)\s*\/\s*(\d+)/g, "$1($2+$3/$4)");
  const toks = tokenize(t.trim());
  if (!toks) return null;
  const rpn = toRpn(toks);
  if (!rpn) return null;
  const vars = [...new Set(toks.filter((x): x is { k: "var"; v: string } => x.k === "var").map((x) => x.v))];
  return { rpn, vars };
}

const FILLER =
  /\b(?:i think|i guess|maybe|the answer is|answer is|it is|it's|its|that is|that's|equals|we get|i got|i get|so|um+|uh+|hmm+|okay|ok|well|correct|right|yes|no|sir|ma'?am|miss)\b/g;

/** Answer candidates in the reply, best first. */
function candidates(student: string): string[] {
  const s = wordsToMath(student);
  const out: string[] = [];
  const lead = s.match(/^\s*(-?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?)\s*(?:$|[.,!;:])/);
  if (lead) out.push(lead[1]);
  const cleaned = s.replace(FILLER, " ").replace(/[?!]|\.(?!\d)|,(?!\d{2,3}\b)/g, " ").replace(/\b(?:[a-z]{3,}|is|it|so|ok|no|an|at|to|of|by|am|oh|hm|me|my|we|be|do|go|if|in|on|or|up|us)\b/g, " ").trim();
  if (cleaned.includes("=")) out.push(cleaned.slice(cleaned.lastIndexOf("=") + 1));
  out.push(cleaned);
  const nums = cleaned.match(/-?\d+(?:,\d{2,3})*(?:\.\d+)?(?:\s*\/\s*\d+)?/g);
  if (nums?.length) out.push(nums[nums.length - 1]);
  return out.filter((c) => c.trim());
}

export type ExactGrade = "CORRECT" | "INCORRECT";

/** Exact verdict for fractions, decimals and algebra, or null when unreadable. */
export function gradeExact(expected: string, student: string): ExactGrade | null {
  // Several answers ("x = -2 or x = 2") or a worded answer: not one exact value.
  const plain = wordsToMath(expected || "").replace(/\*\*/g, "");
  if (/\b(?:or|and)\b|[,;±]/.test(plain) || /[a-z]{3,}/.test(plain)) return null;
  const exp = parse(expected || "");
  if (!exp || !(student || "").trim()) return null;
  const points = [
    { x: 1.7, y: 2.3, z: 0.9, a: 1.3, b: 2.9, n: 3.1, m: 0.7, p: 1.9, q: 2.6, t: 1.1 },
    { x: -2.1, y: 0.6, z: 3.3, a: -0.8, b: 1.4, n: 2.2, m: -1.5, p: 0.4, q: -2.7, t: 2.8 },
    { x: 3.9, y: -1.2, z: -2.4, a: 2.5, b: -3.1, n: -0.6, m: 2.1, p: -1.8, q: 0.3, t: -0.9 },
  ];
  for (const cand of candidates(student)) {
    const got = parse(cand);
    if (!got) continue;
    if (!exp.vars.length && got.vars.length) continue;
    let same = true;
    let readable = true;
    for (const pt of points) {
      const a = evalRpn(exp.rpn, pt);
      const b = evalRpn(got.rpn, pt);
      if (a === null || b === null) {
        readable = false;
        break;
      }
      const decimals = /\.(\d+)/.exec(cand);
      const tol = !exp.vars.length && decimals ? 0.5 * 10 ** -decimals[1].length : 1e-9 * Math.max(1, Math.abs(a));
      if (Math.abs(a - b) > tol) same = false;
      if (!exp.vars.length) break; // a number needs one evaluation
    }
    if (!readable) continue;
    return same ? "CORRECT" : "INCORRECT";
  }
  return null;
}
