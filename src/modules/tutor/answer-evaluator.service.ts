import { gradeExact } from "./exact-answer";
import { gradeOpenAsk, isOpenAsk } from "./open-ask";
import { diagnoseMistake } from "./mistake-diagnosis";
import { Injectable } from "@nestjs/common";
import { AnswerGrade, QuizItem } from "./interfaces";
import { LlmClient } from "../llm/llm.client";
import { endsWithQuestion } from "./topic-lesson";
import { quizScore, spokenScore } from "./tutor-orchestrator.service";
import type { QuizGrade, QuizOutcome } from "./tutor-orchestrator.service";

const STOP = new Set(["a", "an", "the", "and", "or", "to", "of", "for", "in", "on", "is"]);
const GRADES = /NOT_AN_ANSWER|PARTIALLY_CORRECT|INCORRECT|CORRECT|UNCERTAIN/;

const GRADING_RULES =
  "Grade by meaning, not wording: a paraphrase, synonym or simpler phrasing of the expected idea is CORRECT. " +
  "PARTIALLY_CORRECT when it gets part of the idea (one of several reasons, the right idea said vaguely). " +
  "INCORRECT only when it is a real attempt that is wrong. " +
  "NOT_AN_ANSWER when the student is not attempting this question at all: a statement about a different topic, " +
  "a new question, a complaint, or a request. UNCERTAIN only when the reply is too garbled to judge.";

/** Same rules as _CHECK_SYSTEM in the backend's topic_lesson.py. */
const LESSON_CHECK_RULES = `You check a school student's answer to a question asked right after a short lesson.
Work in this order:
1. says: what the student's words claim, in a few words.
2. conflict: true when that claim goes against the lesson or the expected answer (opens / closes, more / less, all / some, a wrong number, name or reason), else false.
3. grade:
- INCORRECT: a real try that is wrong. Whenever conflict is true, the grade is INCORRECT, even if many words match the expected answer.
- CORRECT: it gives the key idea of the expected answer and is true in the lesson. Simple or broken English, short words and spelling slips are fine. Do not ask for every detail. A true answer to the question that the lesson supports is also CORRECT, even if worded differently from the expected answer.
- PARTIALLY_CORRECT: true, but a needed part of the idea is missing.
- NOT_AN_ANSWER: a new question, a request or a remark, not a try at this question.
The same words as the expected answer do not make it right: judge what the student is claiming.
JSON only: {"says":"...","conflict":true or false,"grade":"..."}`;

export function tokenSet(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
}

/** Overlap heuristic — LLM path is used when an expected answer exists. */
const POINT_STOP = new Set(
  "the and for with from that this they them their there were was are has have had been into than then also its it's which who when where what why how because due very more most such some many other others".split(
    " ",
  ),
);
/** Content words cut to a 5-letter stem: "proximity"/"proximate", "developed"/"develops" match. */
function stems(s: string): Set<string> {
  return new Set(
    (s.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((w) => !POINT_STOP.has(w)).map((w) => w.slice(0, 5)),
  );
}

/**
 * Offline check that a spoken answer contains one point of a model answer: at least 40% of the
 * point's content words (and two or more of them). Used when the LLM grader is unavailable.
 */
export function pointCovered(point: string, student: string): boolean {
  const want = stems(point);
  if (!want.size) return false;
  const have = stems(student);
  let hit = 0;
  for (const w of want) if (have.has(w)) hit += 1;
  return hit >= Math.min(2, want.size) && hit / want.size >= 0.4;
}

export function gradeByOverlap(expected: string, student: string): AnswerGrade {
  if (!student.trim()) return "UNCERTAIN";
  if (!expected.trim()) return "UNCERTAIN";
  const e = tokenSet(expected);
  const s = tokenSet(student);
  if (e.size === 0) return "UNCERTAIN";
  let hit = 0;
  for (const w of s) if (e.has(w)) hit++;
  const recall = hit / e.size;
  const precision = s.size ? hit / s.size : 0;
  if (recall >= 0.75 && precision >= 0.5) return "CORRECT";
  if (recall >= 0.35) return "PARTIALLY_CORRECT";
  if (hit === 0) return "INCORRECT";
  return "PARTIALLY_CORRECT";
}

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** Every number in the text, digits or spoken ("two hundred fifty six"). */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  let cur = 0;
  let total = 0;
  let inWords = false;
  const flush = () => {
    if (inWords) out.push(total + cur);
    cur = total = 0;
    inWords = false;
  };
  for (const tok of (text || "").toLowerCase().replace(/(\d),(\d)/g, "$1$2").match(/-?\d+(?:\.\d+)?|[a-z]+/g) || []) {
    if (/\d/.test(tok)) {
      flush();
      out.push(Number(tok));
    } else if (tok in UNITS) {
      cur += UNITS[tok];
      inWords = true;
    } else if (tok === "hundred" && inWords) {
      cur *= 100;
    } else if (tok === "thousand" && inWords) {
      total += cur * 1000;
      cur = 0;
    } else if (tok !== "and" || !inWords) {
      flush();
    }
  }
  flush();
  return out;
}

/**
 * Exact grade when the expected answer is a single number and the student said one.
 * null → not a numeric question; let the LLM judge.
 */
export function gradeNumeric(expected: string, student: string, question = ""): AnswerGrade | null {
  // "Write one expression using 1, 2, 3, 4": the saved answer is one of many, so its value proves nothing.
  if (isOpenAsk(question)) return gradeOpenAsk(question, student);
  // Fractions, decimals, "x = 4", algebra: compared exactly, never left to the LLM.
  if (!/^\s*\d+\s*$/.test(expected.replace(/\*\*/g, ""))) {
    const exact = gradeExact(expected, student);
    if (exact) return exact;
  }
  const e = numbersIn(expected);
  const said = numbersIn(student);
  if (e.length !== 1 || !said.length) return null;
  // "Toggles every 2nd locker" is a sentence, not a number: "Person 2 opens all lockers" has the same
  // 2 and was told "exactly right" (live chat 2026-12-29). What the words say has to be judged.
  if (isSentence(expected)) return null;
  // "14. We get 14 when we add 4 + 5 + 6" — the 4, 5, 6 are the question read back, not the answer.
  const operands = numbersIn(question);
  const left = [...said];
  for (const n of operands) {
    const i = left.indexOf(n);
    if (i >= 0 && left.length > 1) left.splice(i, 1);
  }
  const claims = left.length ? left : said;
  // "15, not 14" states the answer first; "hmm, no wait, 15" states it last.
  // Only a number said on its own up front ("15, …", "14. We get…") is the claim; "2 to the 4
  // is 16" or "4 plus 5 is 9, plus 6 is 15" lead with working.
  const words = student.trim().split(/\s+/);
  const lead = numbersIn(words[0] || "");
  const leadsWithNumber = lead.length > 0 && (words.length === 1 || /[,.!;:]$/.test(words[0]));
  const claim = leadsWithNumber ? claims[0] : claims[claims.length - 1];
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(b));
  if (same(claim, e[0])) return "CORRECT";
  // "10 to the power 2" for 100: every number in it is a question operand, so the
  // claim above is the bare exponent. The value it names is the answer.
  const ending = endingPowerValue(student);
  if (ending !== null && same(ending, e[0])) return "CORRECT";
  // Exponent-law question ("10^4 ÷ 10^2"): "4 minus 2, so 2" is the right method and the
  // right exponent, one step short of the value. Half credit, not "not quite".
  if (powerCount(question) >= 2 && Number.isInteger(claim) && claim >= 1) {
    for (const b of new Set(operands.filter((n) => n >= 2 && Number.isInteger(n)))) {
      if (same(b ** claim, e[0])) return "PARTIALLY_CORRECT";
    }
  }
  // "Why does locker 6 end up closed?" → "Because 6 has an even number of factors": every number
  // said is the question read back, so there is no numeric claim to mark wrong. Let the LLM judge
  // the words (live voice test 2026-12-21 marked this INCORRECT against "It has 4 factors").
  // A bare-number answer ("3 + 3?" → "3") is still plainly wrong.
  const proseExpected = !/^\s*-?[\d.,/]+\s*$/.test(expected.replace(/\*\*/g, ""));
  if (proseExpected && said.every((n) => operands.some((o) => same(n, o)))) return null;
  return "INCORRECT";
}

/** Two or more real words besides the number and its unit: "It has 4 factors, so it closes". */
function isSentence(expected: string): boolean {
  const words = (expected || "").toLowerCase().match(/[a-z]{3,}/g) || [];
  return words.filter((w) => !(w in UNITS) && !NUMBER_ANSWER_WORDS.has(w)).length >= 2;
}
const NUMBER_ANSWER_WORDS = new Set(
  ("the and are was answer result total sum value equals equal about hundred thousand lakh crore million power squared cubed square cubic " +
    "metre metres meter meters centimetre centimetres kilometre kilometres gram grams kilogram kilograms litre litres second seconds minute " +
    "minutes hour hours rupee rupees degree degrees percent per units unit times because").split(" "),
);

const POWER_OP = /\^|\*\*|\bto the power\b|\braised to\b|\bsquared\b|\bcubed\b/gi;

/** How many power operations a question has; two or more makes it an exponent-law question. */
export function powerCount(question: string): number {
  return (question || "").match(POWER_OP)?.length ?? 0;
}

/**
 * Value of a power expression the reply ends on ("…so it's 10 to the power 2",
 * "10^2", "10 squared"); null when it ends on anything else, so "2 to the 4 is 15"
 * is still judged by its 15.
 */
export function endingPowerValue(student: string): number | null {
  const t = (student || "").toLowerCase().replace(/[.!?,\s]+$/, "");
  const m =
    t.match(/(-?\d+(?:\.\d+)?)\s*(?:\^|\*\*|to the power(?: of)?|raised to(?: the power(?: of)?)?|to the)\s*(-?\d+)$/) ||
    null;
  if (m) return Number(m[1]) ** Number(m[2]);
  const sq = t.match(/(-?\d+(?:\.\d+)?)\s*(squared|cubed)$/);
  if (sq) return Number(sq[1]) ** (sq[2] === "squared" ? 2 : 3);
  return null;
}

@Injectable()
export class AnswerEvaluatorService {
  constructor(private readonly llm: LlmClient) {}

  async grade(
    expected: string,
    student: string,
    question: string,
    opts: { spokenCheck?: boolean; lesson?: string } = {},
  ): Promise<AnswerGrade> {
    const exact = gradeNumeric(expected, student, question);
    if (exact) return exact;
    if (opts.spokenCheck) return this.gradeLessonCheck(expected, student, question, opts.lesson || "");
    const fallback = gradeByOverlap(expected, student);
    try {
      const raw = await this.llm.complete(
        [
          {
            role: "system",
            content:
              "Classify the student reply to the question as CORRECT, PARTIALLY_CORRECT, INCORRECT, NOT_AN_ANSWER or UNCERTAIN. " +
              GRADING_RULES +
              (isOpenAsk(question) ? " The expected answer is only one example: any reply that fits the question is CORRECT." : "") +
              ' If no expected answer is given, judge from the question itself. JSON only: {"grade":"..."}',
          },
          {
            role: "user",
            content: `Question: ${question}\nExpected: ${expected || "(not given)"}\nStudent: ${student}`,
          },
        ],
        40,
      );
      return (raw.match(GRADES)?.[0] as AnswerGrade) || fallback;
    } catch {
      return fallback;
    }
  }

  /**
   * A lesson question, when the backend's checker cannot be reached. Shared words cannot tell
   * "opens" from "closes", so without a model reply the answer is UNCERTAIN, never praised.
   */
  private async gradeLessonCheck(expected: string, student: string, question: string, lesson: string): Promise<AnswerGrade> {
    try {
      const raw = await this.llm.complete(
        [
          { role: "system", content: LESSON_CHECK_RULES },
          {
            role: "user",
            content:
              (lesson ? `Lesson: ${lesson}\n` : "") +
              `Question: ${question}\nExpected: ${expected || "(not given)"}\nStudent: ${student}` +
              (isOpenAsk(question) ? "\nThe expected answer is only one example: any answer that fits the question is CORRECT." : ""),
          },
        ],
        200,
        { timeoutMs: 6000 },
      );
      const grade = (raw.match(/"grade"\s*:\s*"?([A-Z_]+)/)?.[1]?.match(GRADES)?.[0] as AnswerGrade) || "UNCERTAIN";
      return /"conflict"\s*:\s*true/i.test(raw) && /^(?:PARTIALLY_)?CORRECT$/.test(grade) ? "INCORRECT" : grade;
    } catch {
      return "UNCERTAIN";
    }
  }

  /**
   * Which of the expected points a spoken explanation or test answer covers (any wording).
   * Used for the topic explain-back and exam questions, where one answer has several points.
   */
  async gradePoints(question: string, points: string[], student: string): Promise<{ covered: number[]; missed: string[]; notAnswer: boolean }> {
    if (!points.length) return { covered: [], missed: [], notAnswer: false };
    let attempt = true;
    const byOverlap = (): number[] => points.flatMap((p, i) => (pointCovered(p, student) ? [i] : []));
    let covered: number[];
    try {
      const raw = await this.llm.complete(
        [
          {
            role: "system",
            content:
              "A school student answered aloud (speech-to-text, so ignore spelling and grammar). For each numbered point, " +
              "decide if the student's answer states that idea, in any words. Be fair but do not give credit for a point the answer does not contain. " +
              "Set attempt to false only when the student is not trying to answer: they ask something, talk about the conversation, clarify " +
              "their own words, complain or make a request. Any try at answering, however wrong or short, is attempt true. " +
              'JSON only: {"attempt":true or false,"covered":[numbers of the points the answer contains]}',
          },
          {
            role: "user",
            content: `Question: ${question}\nPoints:\n${points.map((p, i) => `${i + 1}. ${p}`).join("\n")}\nStudent: ${student}`,
          },
        ],
        // Room for a fallback model that wraps the JSON or thinks first: 60 tokens cut it off.
        200,
      );
      const m = raw.replace(/<think>[\s\S]*?<\/think>/g, "").match(/\{[^{}]*"covered"[^{}]*\}/);
      const parsed = m ? (JSON.parse(m[0]) as { attempt?: unknown; covered?: unknown }) : null;
      attempt = parsed?.attempt !== false;
      const list = parsed?.covered;
      covered = Array.isArray(list)
        ? [...new Set(list.map((n) => Number(n) - 1).filter((n) => Number.isInteger(n) && n >= 0 && n < points.length))]
        : byOverlap();
    } catch {
      covered = byOverlap();
    }
    return {
      covered,
      missed: points.filter((_, i) => !covered.includes(i)),
      // A right point always counts; otherwise a question or remark must not cost a try or marks.
      notAnswer: !covered.length && (!attempt || endsWithQuestion(student)),
    };
  }

  /** Grade one utterance against every open item — the student may answer one, some, or all. */
  async gradeQuiz(quiz: QuizItem[], open: number[], student: string): Promise<QuizGrade[]> {
    if (!open.length) return [];
    const first = async (): Promise<QuizGrade[]> => [
      { index: open[0], grade: await this.grade(quiz[open[0]].expected, student, quiz[open[0]].question) },
    ];
    if (open.length === 1) return first();
    try {
      const list = open
        .map((i) => `Q${i + 1}: ${quiz[i].question}\nExpected: ${quiz[i].expected || "(judge from the question)"}`)
        .join("\n");
      const raw = await this.llm.complete(
        [
          {
            role: "system",
            content:
              "A student is answering a spoken quiz. Decide which of the listed questions their reply answers (one, several, or all) and grade only those as CORRECT, PARTIALLY_CORRECT, INCORRECT or UNCERTAIN. " +
              GRADING_RULES +
              ' Skip questions they did not address. If the reply attempts none of them, return [{"q":0,"grade":"NOT_AN_ANSWER"}]. JSON only: [{"q":1,"grade":"..."}]',
          },
          { role: "user", content: `${list}\n\nStudent: ${student}` },
        ],
        120,
      );
      const rows = JSON.parse(raw.replace(/```json|```/g, "").trim()) as { q?: number; grade?: string }[];
      if (rows.length && rows.every((r) => /NOT_AN_ANSWER/.test(String(r.grade || "")))) {
        return [{ index: open[0], grade: "NOT_AN_ANSWER" }];
      }
      const grades = rows.flatMap((r) => {
        const index = Number(r.q) - 1;
        const grade = String(r.grade || "").match(GRADES)?.[0] as AnswerGrade | undefined;
        return open.includes(index) && grade ? [{ index, grade }] : [];
      });
      return grades.length ? grades : first();
    } catch {
      return first();
    }
  }

  /** Spoken reaction to this turn's grades; the verdicts are fixed — the LLM only words them. */
  async quizFeedback(opts: {
    quiz: QuizItem[];
    outcomes: QuizOutcome[];
    next: number;
    student: string;
    classLevel: string;
    /** The tutor's last explanation — the only source a hint or an unstored answer may use. */
    lesson?: string;
  }): Promise<string> {
    const { quiz, outcomes, next } = opts;
    const many = quiz.length > 1;
    const label = (i: number) => (many ? `Question ${i + 1}` : "The question");
    const lines = outcomes.map((o) => {
      const q = quiz[o.index];
      const fig = q.figure ? ` Point them to ${q.figure.figure_number ? `Figure ${q.figure.figure_number}` : "the figure"} shown on screen.` : "";
      if (o.grade === "CORRECT") return `${label(o.index)} ("${q.question}"): CORRECT. Praise briefly.`;
      if (o.grade === "PARTIALLY_CORRECT") {
        return `${label(o.index)} ("${q.question}"): PARTLY CORRECT, counts as half. Say what they got right, then add the missing part${q.expected ? ` (full answer: ${q.expected})` : ""} in one line.`;
      }
      if (o.grade === "UNCERTAIN") {
        return `${label(o.index)} ("${q.question}"): could not make out the answer. Ask them kindly to say it again; do not count it as wrong.`;
      }
      if (o.revealed) {
        return q.expected
          ? `${label(o.index)} ("${q.question}"): wrong again. Show the working step by step in two or three short sentences, ending with the correct answer (${q.expected}).`
          : `${label(o.index)} ("${q.question}"): wrong again. Give the answer in one line ONLY if the tutor's last explanation states it; otherwise do not name any answer, just say you'll go over it together.`;
      }
      const slip = q.expected ? diagnoseMistake(q.question, q.expected, opts.student) : null;
      if (q.attempts >= 2) {
        return `${label(o.index)} ("${q.question}"): not right yet, second try${q.expected ? ` (answer: ${q.expected} — do NOT say it)` : ""}. Work the FIRST step together with real numbers, stop before the final answer, and ask them to finish it.${slip ? ` The likely slip: ${slip}` : ""}${fig}`;
      }
      if (slip) {
        return `${label(o.index)} ("${q.question}"): not right yet, first try${q.expected ? ` (answer: ${q.expected} — do NOT say it)` : ""}. Say kindly what went wrong, in these words or close to them: "${slip}" Then invite another try.${fig}`;
      }
      return `${label(o.index)} ("${q.question}"): not right yet, first try${q.expected ? ` (answer: ${q.expected} — do NOT say it)` : ""}. Give ONE short hint taken from the tutor's last explanation and invite another try.${fig}`;
    });
    const lesson = (opts.lesson || "").trim().slice(-1200);
    const score = spokenScore(quizScore(quiz));
    // A hint already ends on "try again" — don't stack a second question on it.
    const hinted = outcomes.some((o) => !quiz[o.index].done);
    const close =
      next >= 0
        ? hinted
          ? ""
          : `Then ask ${label(next)}: "${quiz[next].question}"`
        : many
          ? `Quiz finished: they scored ${score} out of ${quiz.length}. Say the score warmly${quiz.some((q) => q.revealed) ? " and suggest revising the ones they missed" : ""}. Do not ask a new question.`
          : "";
    const messages = [
      {
        role: "system" as const,
        content:
          `You are a warm teacher speaking aloud to a ${opts.classLevel || "school"} student during a quiz. ` +
          "Plain spoken sentences only, no markdown, lists or quotation marks, under 60 words. Use exactly the verdicts and answers given — never re-grade, never change a number, never add new facts. " +
          "Never invent an answer or bring in a topic or subject that is not in the tutor's last explanation.",
      },
      {
        role: "user" as const,
        content:
          `${lesson ? `Tutor's last explanation: "${lesson}"\n` : ""}` +
          `Student said: "${opts.student}"\n${lines.join("\n")}\n${close}`,
      },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const reply = await this.llm.complete(messages, 160);
        if (reply.trim()) return cleanSpoken(reply);
      } catch (err) {
        console.warn("[quiz_feedback] llm failed", { attempt, error: (err as Error)?.message });
      }
    }
    return cleanSpoken(fallbackFeedback(quiz, outcomes, next, score));
  }
}

/** Speakable text: no quotation marks, no doubled punctuation ("idea.." → "idea."). */
export function cleanSpoken(text: string): string {
  return (text || "")
    .replace(/["“”]/g, "")
    .replace(/(^|\s)'([^']+)'(?=[\s.,!?]|$)/g, "$1$2")
    .replace(/\.{2,}/g, ".")
    .replace(/([.!?])\s*\./g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** First content word of the expected answer — a hint that doesn't give the answer away. */
function hintWord(expected: string): string {
  const words = [...tokenSet(expected)].filter((w) => w.length > 3 && !/^\d+$/.test(w));
  return words[0] || "";
}

/** Spoken without the LLM. "The question: exactly right!" sounds like a form, so only number them in a multi-question quiz. */
export function fallbackFeedback(quiz: QuizItem[], outcomes: QuizOutcome[], next: number, score: string): string {
  const many = quiz.length > 1;
  const label = (i: number) => (many ? `Question ${i + 1}` : "The question");
  const lead = (i: number) => (many ? `${label(i)}: ` : "");
  const strip = (s: string) => s.replace(/[.!?\s]+$/, "");
  const said = outcomes.map((o) => {
    const q = quiz[o.index];
    if (o.grade === "CORRECT") return `${lead(o.index)}Exactly right!`;
    if (o.grade === "PARTIALLY_CORRECT") {
      return q.expected ? `${lead(o.index)}Almost! The full answer is ${strip(q.expected)}.` : `${lead(o.index)}Almost, that's partly right!`;
    }
    if (o.grade === "UNCERTAIN") return `${lead(o.index)}Sorry, I didn't catch that. Can you say your answer again?`;
    if (o.revealed) {
      return q.expected
        ? `${lead(o.index)}Not quite. The answer is ${strip(q.expected)}.`
        : `${lead(o.index)}Not quite. Let's go over it together.`;
    }
    const hint = hintWord(q.expected);
    return hint
      ? `${lead(o.index)}Not quite yet. Here's a hint: think about ${hint}. ${q.question}`
      : `${lead(o.index)}Not quite yet. Think again about what we just learned. ${q.question}`;
  });
  const hinted = outcomes.some((o) => !quiz[o.index].done);
  if (next >= 0 && !hinted) said.push(`Now, ${label(next).toLowerCase()}: ${quiz[next].question}`);
  if (next < 0 && many) said.push(`You got ${score} out of ${quiz.length}.`);
  return said.join(" ");
}
