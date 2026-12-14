import { chemistrySpeech } from "./chemistry-speech";
import { fixArithmeticClaims } from "./arithmetic-check";

/**
 * Incremental sentence splitter for streaming TTS.
 *
 * The buffered path (splitSentences in voice.service) can only run once the
 * whole answer exists. This one is fed LLM tokens as they arrive and hands back
 * chunks the moment one is worth synthesizing, so the first audio goes out
 * while the model is still writing.
 *
 * The first chunk flushes at a lower threshold on purpose: time-to-first-audio
 * is what the student perceives, and later chunks have the earlier ones playing
 * to hide their synthesis time.
 */

export const FIRST_CHUNK_MIN_CHARS = 40;
/** No sentence end yet: the first chunk may stop at a comma/semicolon/colon/dash past this. */
export const FIRST_CLAUSE_MIN_CHARS = 60;
export const CHUNK_MIN_CHARS = 80;
/** Force a break in run-on text so an unpunctuated list can't stall the stream. */
export const CHUNK_MAX_CHARS = 320;

/**
 * Strip anything Edge TTS would read out literally.
 *
 * The system prompt forbids markdown, LaTeX and figure numbers, but a prompt
 * is not an enforcement mechanism — a single stray `**` makes the tutor say
 * "asterisk asterisk" to a child. Runs on whole chunks, never on raw tokens,
 * so multi-token markup is already complete by the time it gets here.
 */
export function speakable(text: string): string {
  return (
    chemistrySpeech(text)
      // Source labels the student should never hear ("Beyond your textbook: …").
      .replace(/\b(?:beyond (?:your|the) textbook|beyond this chapter|additional context)\s*(?:\.\.\.|…|[:,—–-])\s*/gi, "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\$\$?([^$]*?)\$\$?/g, "$1")
      // Fractions are read the Indian classroom way: "p by q", "1 by 2". Edge skips a bare
      // "/" ("p q"), and stripping \frac below would leave "p q" too.
      .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, " $1 by $2 ")
      .replace(/\b(km|m|cm)[ \t]*\/[ \t]*(h|hr|s|sec)\b/gi, (_m, d: string, t: string) =>
        `${d} per ${/^h/i.test(t) ? "hour" : "second"}`)
      .replace(/(\)|(?<![/\w.])(?:\d+(?:\.\d+)?|[a-zA-Z]))[ \t]*\/[ \t]*(?=\d|\b[a-zA-Z]\b|\()/g, "$1 by ")
      .replace(/\\[a-zA-Z]+\s?/g, " ")
      // Phase 3 #16 — read maths the way an Indian classroom says it.
      // "(a + b)²" is "a plus b, whole squared", not "b squared".
      .replace(/\(([^()]{1,40})\)[ \t]*(?:\^\{?2\}?(?![0-9])|²)/g, "($1) whole squared")
      .replace(/\(([^()]{1,40})\)[ \t]*(?:\^\{?3\}?(?![0-9])|³)/g, "($1) whole cubed")
      // "1,50,000" is "1 lakh 50 thousand" (Edge reads it as "one hundred fifty thousand").
      .replace(/\b(\d{1,2}),(\d{2}),(\d{2}),(\d{3})\b/g, (_m, cr: string, l: string, t: string, r: string) =>
        indianWords(Number(cr), Number(l), Number(t), Number(r)))
      .replace(/\b(\d{1,2}),(\d{2}),(\d{3})\b/g, (_m, l: string, t: string, r: string) =>
        indianWords(0, Number(l), Number(t), Number(r)))
      // A negative number on its own: "-3 + 5" → "minus 3 plus 5".
      .replace(/(^|[\s(=,:])[-−](?=\d)/g, "$1minus ")
      .replace(/(\d)[ \t]*%/g, "$1 percent")
      .replace(/\^2\b/g, " squared")
      .replace(/\^3\b/g, " cubed")
      .replace(/\^(-?\d+)/g, " to the power $1")
      .replace(/_\{?(\d+)\}?/g, " sub $1")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, "")
      // Maths symbols Edge misreads: "(a – b)²" came out as "a b superscript 2", "550 – 1" as "550 to 1".
      // After bullet stripping (a leading "- " is a list, not minus); superscripts last so "a² – 2ab" still
      // sees the ² as a maths term. Minus only between maths terms, so a prose dash stays a pause.
      .replace(/(\b\w*\d\w*|[²³¹)]|\b[a-zA-Z]\b)[ \t]*[–−][ \t]*(?=\d|\b[a-zA-Z]\b|\()/g, "$1 minus ")
      .replace(/(\b\w*\d\w*|[²³¹)]|\b[a-zA-Z]\b)[ \t]+-[ \t]+(?=\d|\b[a-zA-Z]\b|\()/g, "$1 minus ")
      .replace(/(?<=[\w²³¹)])[ \t]*\+[ \t]*(?=[\w(])/g, " plus ")
      .replace(/[ \t]*[×✕][ \t]*/g, " times ")
      // `*` between maths terms is multiplication; the markup strip below would make `2*3*4` "234".
      .replace(/(\d|[)²³]|\b[a-zA-Z]\b)[ \t]*\*(?!\*)[ \t]*(?=\d|\(|\b[a-zA-Z]\b)/g, "$1 times ")
      .replace(/[ \t]*÷[ \t]*/g, " divided by ")
      .replace(/[ \t]*≠[ \t]*/g, " is not equal to ")
      .replace(/[ \t]*≤[ \t]*/g, " is less than or equal to ")
      .replace(/[ \t]*≥[ \t]*/g, " is greater than or equal to ")
      .replace(/[ \t]*=[ \t]*/g, " equals ")
      .replace(/√[ \t]*/g, " square root of ")
      .replace(/∛[ \t]*/g, " cube root of ")
      .replace(/²/g, " squared")
      .replace(/³/g, " cubed")
      .replace(/¹/g, "")
      // Drop HR / table-rule lines before whitespace collapse — otherwise
      // `---` becomes an inline "dash dash dash" for Edge TTS.
      .replace(/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/gm, " ")
      .replace(/^\s*[-*_]{3,}\s*$/gm, " ")
      .replace(/\(\s*(?:see\s+)?(?:Fig|Figure|Table|Page|p)\.?\s*[\d.]+\s*\)/gi, " ")
      // Left over after the structural passes above: emphasis, blockquote and
      // table markers that only ever appear as markup, never as speech.
      .replace(/[*_~>|#{}\\]/g, "")
      // Safety net for HR fragments that survived mid-line (e.g. after | strip).
      .replace(/(?:^|\s)-{3,}(?=\s|$)/g, " ")
      // Each list line / step is its own thought — end it so TTS pauses instead
      // of running "… 3² × 5" straight into "50 = …".
      .replace(/([^\s.!?,;:])[ \t]*(?:\r?\n)+/g, "$1.\n")
      .replace(/\s+([,.;:!?])/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );
}

export class SentenceStream {
  private buf = "";
  private emitted = 0;

  constructor(
    private readonly firstMin: number = FIRST_CHUNK_MIN_CHARS,
    private readonly min: number = CHUNK_MIN_CHARS,
    private readonly max: number = CHUNK_MAX_CHARS,
  ) {}

  /** Feed a token; returns whichever chunks are now complete. */
  push(text: string): string[] {
    this.buf += text;
    const out: string[] = [];
    for (;;) {
      const first = this.emitted === 0;
      const cut = this.cutPoint(first ? this.firstMin : this.min, first);
      if (cut < 0) break;
      const chunk = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut);
      if (!chunk) continue;
      // Spoken as soon as it is cut, so fix any wrong sum now (the chat fixes it at the end).
      out.push(fixArithmeticClaims(chunk));
      this.emitted += 1;
    }
    return out;
  }

  /** Whatever is left once the stream closes. */
  flush(): string {
    const rest = this.buf.trim();
    this.buf = "";
    if (rest) this.emitted += 1;
    return fixArithmeticClaims(rest);
  }

  get chunkCount(): number {
    return this.emitted;
  }

  /**
   * Index to cut at: the first sentence end past `min`, or a word break once
   * the buffer runs past `max` without any punctuation.
   */
  private cutPoint(min: number, first = false): number {
    // A terminator only counts as a boundary when whitespace follows it —
    // otherwise "3." mid-number, or a sentence still being typed, splits early.
    const re = /[.!?]\s/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(this.buf)) !== null) {
      const end = m.index + 1;
      // "2." opening a list line is a step number, not a sentence end.
      if (/(?:^|\n)[ \t]*\d+$/.test(this.buf.slice(0, m.index))) continue;
      if (end >= min) return end;
    }
    // A long opening sentence would hold back the first audio; a clause break is a natural pause.
    // "3,5" or "1:2" has no space after the mark, so numbers never split.
    if (first) {
      const clause = /[,;:—–]\s/g;
      while ((m = clause.exec(this.buf)) !== null) {
        if (m.index + 1 >= FIRST_CLAUSE_MIN_CHARS) return m.index + 1;
      }
    }
    if (this.buf.length >= this.max) {
      const space = this.buf.lastIndexOf(" ", this.max);
      return space > min ? space : this.max;
    }
    return -1;
  }
}


/** 1,50,000 → "1 lakh 50 thousand"; 2,05,00,000 → "2 crore 5 lakh". */
function indianWords(crore: number, lakh: number, thousand: number, rest: number): string {
  const parts: string[] = [];
  if (crore) parts.push(`${crore} crore`);
  if (lakh) parts.push(`${lakh} lakh`);
  if (thousand) parts.push(`${thousand} thousand`);
  if (rest) parts.push(String(rest));
  return parts.join(" ") || "0";
}
