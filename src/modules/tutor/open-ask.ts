/**
 * Questions with many right answers ("Write one expression using 1, 2, 3, 4 with a minus sign").
 * The saved answer is only one example, so another right expression must not be compared with its value.
 * Same rules as app/services/open_ask.py in the backend (text lessons). The voice server
 * (tutor/open-ask.ts) and the website (lib/open-ask.ts) hold the same file: change both.
 */
const USING = /\b(?:using|with|from)\s+(?:the\s+)?(?:numbers?\s+|digits?\s+)?(\d+(?:\s*(?:,|and|,\s*and)\s*\d+)+)/i;
const MAKE = /\b(?:write|make|give|form|create|find|say|tell)\b[^.?!]*\b(?:expression|sum|way|combination)s?\b/i;
const ANY = /\b(?:any (?:one|two|three|number|example|pair|expression)|one possible|another example|an example of|one example)\b/i;
const TARGET = /\b(?:equals?|equal to|gives?|value|result|total|answer is|to get|to make|so that|divisible|multiple|even|odd)\b/i;
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

function askedNumbers(question: string): string[] {
  const m = USING.exec(question || "");
  return m && MAKE.test(question) ? m[1].match(/\d+/g) || [] : [];
}

export function isOpenAsk(question: string): boolean {
  return askedNumbers(question).length > 0 || ANY.test(question || "");
}

/** CORRECT / INCORRECT when code can tell, else null (the LLM decides). */
export function gradeOpenAsk(question: string, student: string): "CORRECT" | "INCORRECT" | null {
  const want = askedNumbers(question);
  if (!want.length || TARGET.test(question)) return null;
  const t = (student || "")
    .toLowerCase()
    .replace(/[−–]/g, "-")
    .replace(/^\s*(?:it'?s|it is|my (?:expression|answer) is|i think|the (?:expression|answer) is)\s+/, "")
    .replace(/\b(?:minus|negative|subtract)\b/g, "-")
    .replace(/\bplus\b/g, "+")
    .replace(/\b[a-z]+\b/g, (w) => (WORDS.includes(w) ? String(WORDS.indexOf(w)) : w));
  if (/[^\d\s,.+\-()]/.test(t) || /\d\.\d/.test(t)) return null;
  const said = t.match(/\d+/g) || [];
  if ([...said].sort().join() !== [...want].sort().join()) return null;
  const minus = t.includes("-");
  const plus = t.includes("+");
  const needMinus = /\b(?:minus|subtract\w*|negative)\b/i.test(question);
  const needPlus = /\b(?:plus|add\w*)\b/i.test(question);
  if ((needMinus && !minus) || (needPlus && !plus)) {
    // Signs were given, but not the one asked for. With a sign missing it may be lost speech.
    return (plus || minus) && !/\d[\s,.]+\d/.test(t) ? "INCORRECT" : null;
  }
  return minus || plus ? "CORRECT" : null;
}
