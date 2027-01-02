// Keep in sync with ai-tutor-frontend/src/lib/topic-lesson.ts
// Run from repo: node ai-tutor-frontend/scripts/sync-topic-lesson.mjs
// Shared with ai-tutor-backend-voice (sync: node ai-tutor-frontend/scripts/sync-topic-lesson.mjs).
/**
 * Topic lesson mode: teach one textbook topic completely, a small step at a time.
 *
 * FastAPI (/auth/topic-lesson) plans the topic from all of its pages: steps, each with an
 * explanation, the textbook's example, figures, notes and a check question, plus an
 * explain-back, a summary and exam questions. This file is the state machine that walks a
 * student through that plan; it is pure, so voice.service only does the I/O.
 *
 *   intro + hook -> step 1 (explain, figure, check) -> graded -> step 2 ... -> explain-back
 *     -> test questions -> summary, topic marked complete, next topic offered
 *
 * A wrong answer gets the simpler re-teach and one more try; a second miss gets the answer
 * and the common confusion, then the lesson moves on. A side question is answered normally
 * and the lesson question is asked again.
 */
import { gradeOpenAsk, isOpenAsk } from "./open-ask";
import { RagRelatedImage } from "./interfaces";

export type LessonCheck = {
  type: "recall" | "understand" | "apply" | "do";
  question: string;
  answer: string;
  /** The plain recall question this check replaced; asked after a wrong first try. */
  easier?: { question: string; answer: string };
};
export type LessonMove =
  | "ask_first"
  | "figure_read"
  | "case_compare"
  | "worked_example"
  | "lab"
  | "visual"
  | "sort"
  | "socratic"
  | "explain";
export type LessonInteractive = {
  kind: "science_experiment" | "math_lesson";
  query: string;
  experimentType?: string;
  topicKey?: string;
};
/** A checked, code-drawn step picture (backend `lesson_scene.py`). Shown instead of a catalog lab. */
export type LessonSceneData = { template: string; title?: string; steps: string[]; [key: string]: unknown };
export type ChecklistItem = {
  id: string;
  kind: "definition" | "case" | "figure" | "activity" | "number" | "formula" | "procedure" | string;
  text: string;
  page?: number;
  required?: boolean;
};
export type LessonGoal = {
  id: string;
  objective: string;
  checklist_ids: string[];
  mastery: "say" | "use" | "catch" | string;
};
/** A named part of the topic: neighbouring steps that teach one sub-topic (backend lesson_parts.py). */
export type LessonPart = { title: string; key: string; first: number; count: number; remember?: string };
/** A part the student has gone through; weak = its questions were missed. */
export type PartResult = { key: string; weak: boolean };
/** A worked problem laid out by the server; every sum in it was checked. */
export type WorkedProblem = { given: string[]; find: string; steps: string[]; answer: string };
export type LessonStep = {
  title: string;
  pages: number[];
  explain: string;
  example: string;
  connect: string;
  figures: string[];
  key_points: string[];
  key_terms: { term: string; meaning: string }[];
  misconception: string;
  check: LessonCheck;
  reteach: string;
  move?: LessonMove;
  interactive?: LessonInteractive;
  scene?: LessonSceneData;
  worked?: WorkedProblem;
  /** The screen version (maths): numbered steps, sums and tables, every sum checked by the server. */
  board?: string;
  /** Rewritten to be understood the first time: "example" is one case worked through to the end. */
  clear?: boolean;
  goal_id?: string;
  checklist_ids?: string[];
};
export type ExamQuestion = {
  marks: number;
  question: string;
  answer_points: string[];
  checklist_ids?: string[];
  /** A weak step asked again at the end: its index in plan.steps. */
  step?: number;
};
/** The idea taught another way after two wrong answers, with a new question (backend /again). */
export type TeachAgain = { explain: string; question: string; answer: string };
export type LessonPlan = {
  hook: string;
  steps: LessonStep[];
  explain_back: { prompt: string; points: string[] };
  summary: string[];
  exam_questions: ExamQuestion[];
  content_checklist?: ChecklistItem[];
  hard_terms?: { term: string; meaning: string; first_step?: number | string }[];
  goals?: LessonGoal[];
  /** In book order, covering every step; absent for a short lesson. */
  parts?: LessonPart[];
  /** The story the opening question is about, told before it is asked. */
  hook_setup?: string;
};
export type TopicLessonPayload = {
  found: boolean;
  topic_index: number;
  topic_title: string;
  total_topics: number;
  next_topic_title: string;
  /** The student named a part of this topic: its first step. */
  start_step?: number;
  pages?: number[];
  plan?: LessonPlan;
  figures?: Record<string, RagRelatedImage>;
};

/** "ready": the step's question is settled; waiting for "next step" or "more examples". */
export type LessonPhase = "hook" | "check" | "ready" | "explain_back" | "exam" | "done";
export type LessonState = {
  topicIndex: number;
  topicTitle: string;
  totalTopics: number;
  nextTopicTitle: string;
  plan: LessonPlan;
  figures: Record<string, RagRelatedImage>;
  step: number;
  phase: LessonPhase;
  attempts: number;
  exam: number;
  correct: number;
  asked: number;
  /** Steps the student missed twice or skipped: asked again at the end; a right answer clears one. */
  weak: number[];
  /** The second way of teaching this step, while its question is open (attempts 2). */
  again?: TeachAgain;
  /** Weak steps asked again in the class practice: fixed when it starts, so its questions do not move. */
  recheck?: number[];
  /** Class practice so far: questions asked, answered right, and the ideas behind the others. */
  practice?: { asked: number; right: number; missed: string[] };
  /** "text" = written chat (headings, notes, bullet points); spoken otherwise. */
  style?: "speech" | "text";
  /**
   * ask_first move: true until the student answers the think-first question.
   * While true, stepSpeech only asks — it does not dump the explanation.
   */
  askFirstPending?: boolean;
  /** "Yes" / "No" already given to the first half of this question; only its "Why?" is still open. */
  said?: { question: string; word: "yes" | "no" };
  /** Steps whose question was settled or skipped. */
  finished?: number[];
};

/** Card for the screen: where the student is in the topic and what to write in notes. */
export type LessonCard = {
  topicIndex: number;
  topicTitle: string;
  totalTopics: number;
  step: number;
  totalSteps: number;
  phase: LessonPhase;
  title: string;
  keyPoints: string[];
  keyTerms: { term: string; meaning: string }[];
  question?: string;
  summary?: string[];
  score?: { correct: number; asked: number };
  /** Idea/goal progress when the plan includes goals. */
  /** Side-question turn: chip should not look like a new teaching step. */
  sideQuestion?: boolean;
  /** The part of the topic this step is in. */
  part?: { n: number; total: number; title: string };
  /** Full teaching-step roadmap (shown on intro). */
  roadmap?: string[];
  hardTerms?: { term: string; meaning: string }[];
  interactive?: LessonInteractive;
};

// ---------------------------------------------------------------------------
// Recognising lesson requests and commands
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// How students text: "nxt stp", "1 more exmple plz", "idk"
// ---------------------------------------------------------------------------

const SHORT_FORMS = new Map<string, string>(
  Object.entries({
    you: "u yu", your: "ur", are: "r", please: "pls plz plzz plss plse pleas", next: "nxt nex nextt nxtt nect", step: "stp setp stpe",
    steps: "stps", example: "eg ex exm exmpl exmple exampl xample examle exaple examp exampel exmaple", examples: "egs exs exmpls exmples xamples examles exmaples exampels",
    explain: "expln explan xplain exlpain explian expain explane", again: "agn agin agian agen", about: "abt", what: "wat wht wt",
    how: "hw", dont: "dnt", know: "knw kno", "i dont know": "idk", "dont know": "dunno", understand: "undrstnd undrstand understnd undestand",
    understood: "undrstood understod undestood", question: "ques qn qstn", answer: "ans answr", topic: "tpc topc topik toipc", topics: "tpcs topcs topiks",
    chapter: "chap chptr chaptr chapt chaper chpter chapterr", summary: "summry sumary summery smry", summarize: "sumarize summerize summrize sumarise summerise sumrize",
    thanks: "thx thnx tnx ty", "give me": "gimme gv", "want to": "wanna", can: "cn", more: "mor mre moar", repeat: "repet repeet rpt",
    continue: "contnue continu contine cntinue", got: "gt", help: "hlp", move: "mov", another: "anthr anothr",
  }).flatMap(([full, shorts]) => shorts.split(" ").map((w): [string, string] => [w, full])),
);

/**
 * The message with texting short forms written out. Only for working out what the student wants:
 * an answer is always graded as typed.
 */
export function studentWords(text: string): string {
  return (text || "").replace(/[A-Za-z]+/g, (w) => {
    if (/^[ivx]+$/i.test(w)) return w; // "World War III"
    const low = w.toLowerCase().replace(/(.)\1{2,}/g, "$1"); // "yesss", "plzzz"
    return SHORT_FORMS.get(low) ?? (low.length < w.length ? low : w);
  });
}

const NUMBER_WORDS =
  "one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last";
const TOPIC_NUMBER = new RegExp(
  `\\b(?:topics?|section)\\s*(?:no\\.?|number)?\\s*(?:\\d{1,2}|${NUMBER_WORDS})\\b|\\b(?:\\d{1,2}(?:st|nd|rd|th)?|${NUMBER_WORDS})\\s+topic\\b`,
  "i",
);
const NEXT_TOPIC = /\b(?:next|following)\s+(?:topic|section|lesson)\b/i;
/** "Explain What Leads to Urbanisation?" from the topic picker; "teach me ..."; "let's start ...". */
const TEACH_LEAD =
  /^\s*(?:(?:ok(?:ay)?|so|now|please|can you|could you|let'?s|let us|i want to|i'd like to)\s+)*(?:explain|teach(?:\s+me)?|start|begin|learn|study|cover|go (?:through|to)|take me through|(?<=let'?s\s|let us\s)do)\b/i;

/** Utterance that asks to be taught a topic by number, as "next topic", or by a teach verb. */
export function isTopicRequest(utterance: string): boolean {
  const t = studentWords(utterance).trim();
  if (!t || t.length > 160) return false;
  if (NEXT_TOPIC.test(t)) return true;
  if (TOPIC_NUMBER.test(t)) return true;
  return TEACH_LEAD.test(t) && t.split(/\s+/).length >= 3;
}

/** Only number / next-topic requests: certain to be a topic, so worth an announcement. */
export function isExplicitTopicRequest(utterance: string): boolean {
  const t = studentWords(utterance);
  return NEXT_TOPIC.test(t) || TOPIC_NUMBER.test(t);
}

const PICK_WORDS: Record<string, number> = {
  one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4, five: 5, fifth: 5,
  six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, eighth: 8, nine: 9, ninth: 9, ten: 10, tenth: 10,
};
/** The tutor just listed the topics and asked which one ("Which topic would you like to learn first?"). */
const ASKED_WHICH_TOPIC = /\b(?:which|what)\s+(?:topic|one|section)\b[^?]*\?|\b(?:pick|choose|select)\s+(?:a|one|any)\s+(?:topic|section)\b/i;

/**
 * "3", "number 3", "the third one", "3rd", "option three" right after the tutor asked which
 * topic to learn: the student picked topic 3. Returns "start topic 3" for the lesson to open.
 */
export function topicPick(utterance: string, lastTutorText: string): string | null {
  if (!ASKED_WHICH_TOPIC.test(lastTutorText || "")) return null;
  const t = (utterance || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  const m = t.match(
    /^(?:(?:ok|okay|um|uh|let'?s do|lets do|i want|i'?ll take|i choose|i pick|start|please)\s+)*(?:(?:number|no|option|the)\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?:st|nd|rd|th)?(?:\s+(?:one|topic|please))*$/,
  );
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : PICK_WORDS[m[1]];
  return n >= 1 && n <= 20 ? `start topic ${n}` : null;
}

export type LessonCommand =
  | "next"
  | "repeat"
  | "example"
  | "stop"
  | "hint"
  | "summary"
  | "list_steps"
  | "roadmap"
  | "jump";
export function lessonCommand(utterance: string): LessonCommand | null {
  const t = studentWords(utterance).toLowerCase().replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (/^(?:(?:please|ok|okay|can you|could you)\s+)*(?:stop|exit|end|quit|pause|leave)\s+(?:the\s+)?(?:lesson|topic|teaching)\b/.test(t))
    return "stop";
  if (/^(?:(?:ok|okay|thanks|thank you)\s+)*(?:good ?bye|bye(?: bye)?|see you(?: later| tomorrow| soon)?|good night)(?: (?:sir|madam|mam|teacher|tutor))?$/.test(t)) return "stop";
  if (
    /^(?:(?:please|ok|okay|can you|could you)\s+)*(?:list(?:\s+all)?(?:\s+the)?\s+(?:steps|parts|roadmap)|(?:show|what(?:\s+are|\s+is))(?:\s+the)?\s+(?:steps|parts|roadmap)|roadmap)(?:\s+please)?$/.test(
      t,
    ) || /^(?:(?:please|can you|could you)\s+)*list all the (?:\d+\s+)?(?:steps|parts)\b/.test(t)
  )
    return "list_steps";
  if (/^(?:(?:please|ok|okay|can you|could you)\s+)*(?:show(?:\s+me)?\s+)?(?:the\s+)?roadmap(?:\s+please)?$/.test(t)) return "roadmap";
  if (parseJumpStep(utterance) != null) return "jump";
  if (/^(?:(?:please|ok|okay|can you|could you|yes|yeah|(?:i (?:have )?)?(?:understood|understand|got it)|clear|now|lets|let us|go to(?: the)?|teacher|sir|madam)\s+)*(?:skip(?: this| it| the question)?|next(?: part| step| one)?|move on|go on|continue|carry on)(?: please)?$/.test(t))
    return "next";
  if (
    /^(?:(?:please|sorry|can you|could you)\s+)*(?:repeat(?: (?:it|that|this|the question))?|say (?:that|it) again|again|once more|explain again|explain (?:it|that|this) again|one more time)(?: please)?$/.test(
      t,
    ) || THIS_STEP.test(t) || isLost(t)
  )
    return "repeat";
  if (
    /^(?:(?:please|can you|could you|i|we|ok|okay|yes|sir|madam)\s+)*(?:(?:give|show|tell|share|need|want)\s+(?:me\s+|us\s+)?)?(?:(?:an?|one|two|three|some|few|more|another|extra|other|new|different)\s+)*examples?(?: please)?$/.test(t)
  )
    return "example";
  if (/^(?:(?:please|can you|could you)\s+)*(?:give (?:me )?a hint|hint(?: please)?|help me)(?: please)?$/.test(t)) return "hint";
  if (/^(?:(?:please|can you|could you)\s+)*(?:summari[sz]e|give (?:me )?(?:a |the )?summary|recap)(?: please)?/.test(t)) return "summary";
  return null;
}

/** "Can you summarize the topics of this chapter?": about the whole chapter, never one topic's name. */
export function isChapterSummaryRequest(utterance: string): boolean {
  const t = studentWords(utterance).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t || t.length > 160 || TOPIC_NUMBER.test(t)) return false;
  const whole = "(?:chapters?|(?:all|the|these|main|key|chapter|chapters|of) topics)";
  return (
    new RegExp(`\\b(?:summari[sz]e|summary|overview|gist|recap|brief)\\b.*\\b${whole}\\b|\\b${whole}\\b.*\\b(?:summary|overview|gist|recap|in brief|in short)\\b`).test(t) ||
    /\b(?:whole|entire|full|complete) chapter\b/.test(t) ||
    /\bwhat (?:is|s) (?:this|the) chapter (?:all )?about\b/.test(t)
  );
}

const SMALL_TALK = new RegExp(
  "^(?:(?:ok|okay|so|hey|hi+|hello|helo|sir|madam|mam|teacher|tutor|bro|please|good (?:morning|afternoon|evening)) )*(?:" +
    [
      "hey|hi+|hello|helo|good (?:morning|afternoon|evening)|namaste",
      "(?:can|could|do|did|are) you (?:able to )?(?:hear|hearing|listen|listening|see|seeing)(?: to)?(?: me| my voice| us)?",
      "(?:am i|is my voice|is my mic|is my audio) (?:audible|clear|working|ok|okay)|(?:mic|audio|sound) (?:check|test)(?:ing)?|testing",
      "(?:are )?you (?:still )?there|(?:is )?any(?:one|body) there",
      "how (?:are|r) you(?: doing)?|how is it going|hows it going|how do you do|how was your day|what(?: a|')?re you doing|whats up|what is up|wassup|sup",
      "who (?:are|made|created|built) you|what(?: is|s) your name|your name|are you (?:a |an )?(?:robot|human|real|ai|bot|teacher|person|computer)|how old are you|where are you from|what can you do|how can you help(?: me)?",
      "(?:thanks|thank you)(?: so much| a lot| very much)?|(?:nice|glad) to meet you|i (?:like|love) you|you are (?:very |so |really )?(?:good|great|nice|smart|funny|cool|awesome|the best)|sorry",
      "(?:can you )?(?:tell|say)(?: me| us)? (?:a |one |another |some )?(?:joke|jokes|story|riddle)(?: to me)?|sing (?:a |me a )?song",
      "i(?: a)?m (?:very |so |really |feeling |a bit |not )*(?:bored|tired|sleepy|hungry|sad|happy|fine|good|great|sick|ill|well|stressed|scared|nervous|excited|back|here)|(?:its |this is )?(?:very |so )?boring",
    ].join("|") +
    ")(?: (?:sir|madam|mam|teacher|tutor|bro|today|now|properly|clearly|please|ok|okay|thanks|thank you|and you))*$",
);

/** "can you hear me?", "how are you", "tell me a joke": talk, not a topic to teach nor an answer to mark. */
export function isSmallTalk(utterance: string): boolean {
  const t = studentWords(utterance)
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return SMALL_TALK.test(t);
}

/** Small talk in the middle of a lesson; "hello" can be the answer when the question is about greetings. */
export function isLessonSmallTalk(s: LessonState, utterance: string): boolean {
  return isSmallTalk(utterance) && !/\b(?:greet|greeting|hello|thank|polite|say to|feel|feeling)\w*\b/i.test(resumePrompt(s));
}

export type StepChoice = "next" | "more" | "repeat" | "stop" | "unclear";

const CHOICE_WORDS = new Set(
  (
    "a able cant didnt havent all alright also am an and another any are away bit bro but bye can clear cool could did do doing done dont enough every everything " +
    "example examples explain extra fine finish finished first for forward from few five four get give go going good got great had have help here hmm i if im is it its just kindly know last learn let lets like " +
    "little lot ma maam madam mam many maybe me miss more move much my need needed nice no nope not nothing now of off oh ok okay okey on once one option or other our part perfect " +
    "please practice proceed question questions quick ready really right same second see shall should show similar simple sir skip so some start step steps super sure teach teacher tell thank thanks that thats the them then " +
    "these think this three time to too two um understand understanding understood up us very want was way we well were will with without would yeah yep yes yet you your next continue again repeat ahead both " +
    "different easier easy k kk new s ya yea yup ys confused wait doubt carry nah done completed complete over"
  ).split(" "),
);
const FUZZY_WORDS = ["example", "examples", "another", "understood", "understand", "continue", "explain", "proceed", "repeat", "practice", "forward", "again", "ready"];

/** One slip away: a letter missed, added, changed, or two swapped. */
function oneSlip(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const ra = a.slice(i);
  const rb = b.slice(i);
  return (
    ra.slice(1) === rb.slice(1) || ra.slice(1) === rb || ra === rb.slice(1) ||
    (ra.length > 1 && ra[0] === rb[1] && ra[1] === rb[0] && ra.slice(2) === rb.slice(2))
  );
}

/**
 * Reply to "Shall we move to the next step, or would you like more examples?", however it is typed:
 * "k nxt", "1 more plz", "no need", "didnt get it". "unclear" = about the choice, but not which one;
 * null = something else (a question, another topic, "go to step 3").
 */
export function stepChoice(utterance: string): StepChoice | null {
  const raw = (utterance || "").trim();
  if (/^[\s\u{1F44D}\u{1F44C}\u{2705}\u{1F3FB}-\u{1F3FF}\uFE0F]+$/u.test(raw)) return raw ? "next" : null;
  const expanded = studentWords(raw);
  const cmd = lessonCommand(expanded);
  if (cmd === "stop") return "stop";
  if (cmd === "jump" || cmd === "list_steps" || cmd === "roadmap" || cmd === "summary") return null;
  if (isExplicitTopicRequest(expanded) || isChapterSummaryRequest(expanded)) return null;
  const words = expanded
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (CHOICE_WORDS.has(w) || w.length < 5 ? w : FUZZY_WORDS.find((f) => oneSlip(w, f)) ?? w));
  const t = words.join(" ");
  if (!t) return null;
  if (/^(?:please )?(?:stop|pause|bye|break)(?: (?:now|here|it|please|for now|for today|sir|madam))*$/.test(t)) return "stop";
  const example = /\bexamples?\b/.test(t);
  // "what is erosion?" is a question; "what next" and "what about one more example" are choices.
  if (/^(?:(?:but|so|and|ok|okay|yes|no|sir|madam) )*(?:what|whats|why|how|when|where|who|which)\b/.test(t))
    return /^(?:(?:so|and|ok|okay|yes|sir|madam) )*whats? (?:is )?next$/.test(t) ? "next" : /\bwhat about\b.*\b(?:more|another)\b/.test(t) ? "more" : null;
  // Other words mean the message says something of its own, unless it plainly asks for examples.
  const asksExample = /\b(?:more|another|extra|give|show|need|want|other|few|some) (?:me )?(?:\w+ ){0,2}examples?\b/.test(t);
  if (!asksExample && words.some((w) => !CHOICE_WORDS.has(w) && !/^\d$/.test(w))) return null;

  const lost = /\b(?:not|dont|didnt|did not|cant|havent|no) (?:\w+ ){0,2}?(?:understand|understood|understanding|get|got|clear|know)\b|\bconfused\b/.test(t);
  const noMore =
    !lost &&
    /\b(?:no|not|dont|without|skip) (?:\w+ ){0,3}?(?:more|examples?|another)\b|\bexamples? (?:is |are )?(?:not needed|enough)\b|\bno need\b|\bdont need\b|\benough\b/.test(t);
  if (noMore) return "next";
  if (/\b(?:once more|one more time|again|repeat|(?:different|another|easier|easy|simple|other) way)\b/.test(t) && !example) return "repeat";
  if (example || /\b(?:more|another|extra|practice|both)\b/.test(t)) return "more";
  if (lost) return "repeat";
  if (/^(?:the )?second (?:one|option)?$|^option 2$/.test(t.trim())) return "more";
  if (/^(?:the )?first (?:one|option)?$|^option 1$/.test(t.trim())) return "next";
  if (/\b(?:not|dont|wait)\b/.test(t)) return "unclear"; // "not yet", "dont go next"
  if (/\b(?:next|move|proceed|ahead|continue|forward|skip|go|carry on|start|teach|done|completed?|finish(?:ed)?|over|understood|understand|got|clear|ready|yes|ys|yeah|yea|yep|yup|ya|s|ok|okay|okey|k|kk|sure|fine|alright|good|great|nice|cool|super|perfect|right)\b/.test(t))
    return "next";
  if (/\b(?:no|nope|nah) (?:thanks|thank you)\b|\bnothing\b/.test(t)) return "next";
  if (/\b(?:explain|help)\b/.test(t)) return "repeat";
  if (/\bdoubt\b/.test(t)) return null;
  return "unclear";
}

/** "more examples" / "another example": new ones, not the step's own example once again. */
export function wantsNewExamples(utterance: string): boolean {
  const t = studentWords(utterance).toLowerCase();
  return /\bexamples?\b/.test(t) && /\b(?:more|another|extra|other|new|different|[2-9]|two|three|four|five)\b/.test(t);
}

/**
 * What the chat is asked for "more examples": the student's own words ("1 more plz") name neither
 * the step nor what was already shown.
 */
export function moreExamplesAsk(s: LessonState, utterance: string): string {
  const t = studentWords(utterance).toLowerCase();
  const m = t.match(/\b([1-5]|one|two|three|four|five|another|an)\b/)?.[1] ?? "";
  const n = /^\d$/.test(m) ? Number(m) : m === "another" || m === "an" ? 1 : PICK_WORDS[m] ?? 2;
  const step = s.plan.steps[s.step];
  return [
    `Give me ${n} more example${n > 1 ? "s" : ""} of "${bare(step.title)}" (${bare(s.topicTitle)}).`,
    `Use ${n > 1 ? "new situations" : "a new situation"} and new numbers or names, not in our chat so far.`,
    step.example ? `I have already seen this one, so do not use it: ${step.example}` : "",
    "Work each one out briefly. I already know the definition, so do not repeat it.",
    s.phase === "check" ? `Do not give away the answer to this open question: ${activeCheck(s).question}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

const POLITE = "(?:(?:please|sorry|ok|okay|so|sir|madam|can you|could you|will you|would you|i want you to)\\s+)*";
const STEP_VERB =
  "(?:go(?: back)? to|go over|jump to|skip to|start(?: at)?|open|(?:re ?)?explain|repeat|teach|tell|say|read|show)(?:\\s+(?:me|us|about|again))*";
const STEP_NUMBER = `(\\d{1,2}|${NUMBER_WORDS})`;
const ONCE_MORE = "(?:\\s+(?:again|once more|once again|one more time|properly|clearly|please))*";
const STEP_REF = `(?:the\\s+)?(?:(?:step|part|section)\\s+(?:no\\s+|number\\s+)?${STEP_NUMBER}|${STEP_NUMBER}\\s+(?:step|part))`;
/** "go to step 3", "can you explain me the step one", "repeat the first step again" */
const NAMED_STEP = new RegExp(`^${POLITE}${STEP_VERB}\\s+${STEP_REF}${ONCE_MORE}$`);
/** "step one again" */
const NAMED_STEP_AGAIN = new RegExp(`^${POLITE}${STEP_REF}\\s+(?:again|once more|once again)(?:\\s+please)?$`);
/** "repeat the step", "explain this step one more time" */
const THIS_STEP = new RegExp(`^${POLITE}${STEP_VERB}\\s+(?:the\\s+|this\\s+|that\\s+)?(?:same\\s+)?(?:step|part)${ONCE_MORE}$`);

function stepWords(utterance: string): string {
  return studentWords(utterance).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

/** "go to step 3" / "jump to part 2" / "explain me the step one" → 0-based step index. */
export function parseJumpStep(utterance: string): number | null {
  const t = stepWords(utterance);
  const m = t.match(NAMED_STEP) ?? t.match(NAMED_STEP_AGAIN);
  const word = m?.[1] ?? m?.[2];
  if (!word) return null;
  const n = /^\d+$/.test(word) ? Number(word) : PICK_WORDS[word] ?? 0;
  return n >= 1 && n <= 60 ? n - 1 : null;
}

/** "explain part 2" while a lesson runs is that step of it, not topic 2 of the chapter. */
export function isStepRequest(utterance: string): boolean {
  return parseJumpStep(utterance) != null && !/\bsection\b/i.test(utterance);
}

/** "I didn't get what you said" / "pardon?" / "come again": the student did not follow the last turn. */
function isLost(t: string): boolean {
  // Students type fast and loosely: "i didn't understood", "i dont get u", "not understand", "didnt get".
  const verb = "(?:get|got|understand|understood|undrstand|follow|followed|catch|caught|hear|heard)";
  const obj = "(?:it|that|this|you|u|the question|ur question|your question|what you (?:have |had )?(?:just )?(?:said|say|mean|meant|asked|told))";
  const neg = "(?:didn'?t|didnt|did not|don'?t|dont|do not|can'?t|cant|cannot|couldn'?t|couldnt|could not|not|no)";
  return (
    new RegExp(
      `^(?:(?:sorry|um+|uh+|hmm+|but|sir|madam|mam)\\s+)*(?:i\\s+|i'?m\\s+|im\\s+)?(?:still\\s+)?${neg}\\s+${verb}(?:\\s+${obj})?(?:\\s+(?:properly|clearly|at all|anything))?(?:\\s+please)?$`,
    ).test(t) ||
    /^(?:(?:sorry|um+|uh+)\s+)*(?:what did you (?:just )?(?:say|mean|ask)|pardon(?: me)?|come again|sorry what|what was that|what do you mean|what|huh|confused|i'?m confused|im confused|not clear|it'?s not clear|unclear)$/.test(
      t,
    )
  );
}

const CANT = "(?:can'?t|can ?not|could(?:n'?t| not)|(?:am |'m )?(?:unable|not able) to)";
const ABOUT_IT = "(?:\\s+(?:it|that|this|these|anything|the answer|(?:the|this|that|your) question|how|why))?";
/** One clause that only says "I'm stuck": "i cant say that", "this is hard for me", "I give up". */
const STUCK_CLAUSE = new RegExp(
  "^(?:(?:but|so|and|actually|really|sir|madam|teacher|please)\\s+)*(?:" +
    [
      `(?:i\\s*)?(?:really\\s+)?${CANT}\\s+(?:say|answer|explain|tell(?: you)?|guess|solve|do|figure(?: it)? out|think(?: of (?:it|anything|any))?)${ABOUT_IT}`,
      "(?:(?:it|this|that|(?:the|this|that|your) question)(?:'?s| is)\\s+)?(?:too|very|so|really|quite|a bit)?\\s*(?:difficult|tough|confusing|tricky)(?: (?:for me|question|one))?",
      "(?:(?:this|(?:the|this|that|your) question)(?:'?s| is)\\s+)(?:(?:too|very|so|really|quite|a bit)\\s+)?hard(?: (?:for me|question|one))?",
      "(?:it(?:'?s| is)\\s+)?(?:too hard(?: for me)?|(?:(?:very|so|really)\\s+)?hard for me)",
      "i\\s+(?:give up|am stuck|have no (?:answer|clue)|need help)|i'?m stuck|stuck|no clue|help(?: me)?",
    ].join("|") +
    ")(?:\\s+(?:now|yet|at all|sorry|sir|madam|teacher|please))*$",
  "i",
);

/**
 * "I don't know" / "no idea" / "i cant say that": counts as a miss, not as a side question.
 * A reply that also tries an answer ("I can't say, maybe 5") is not stuck: it gets marked.
 */
export function isDontKnow(utterance: string): boolean {
  const t = studentWords(utterance.replace(/[\u2018\u2019]/g, "'")).replace(/^\s*(?:(?:sorry|um+|uh+|hmm+|well)\s*[,.]?\s*)+/i, "");
  if (/^(?:i\s+)?(?:don'?t|do not|dont)\s+know\b|^no\s+idea\b|^(?:i'?m\s+)?not\s+sure\b|^i\s+forgot\b|^i\s+can'?t\s+remember\b/i.test(t))
    return true;
  const clauses = t.split(/[,.!?;\u2026]+/).map((c) => c.replace(/\s+/g, " ").trim()).filter(Boolean);
  return clauses.length > 0 && clauses.every((c) => STUCK_CLAUSE.test(c));
}

/** Opener when the student is stuck on the hook or a think-first question, before the step is taught. */
export function stuckLead(s: LessonState): string {
  const next = s.phase === "hook" ? withAskFirstFlag({ ...s, phase: "check" }) : { ...s, askFirstPending: false };
  const step = next.plan.steps[next.step];
  const said = stepSpeech(next);
  // The example is promised only when this turn shows one.
  const shows =
    !next.askFirstPending &&
    Boolean(step?.board || /let's (?:follow one example|solve it step by step)|\bfor example\b/i.test(said) || (step?.example && said.includes(step.example)));
  return `That's okay! You don't need to know the answer yet. Let's understand it together.${shows ? " I'll show you one example." : ""}`;
}

/**
 * Opener for a reply to the hook or a think-first question, matched to what the student said:
 * "no" must not get "Good thinking", and a real attempt deserves more than "Okay".
 */
export function openLead(reply: string): string {
  const t = (reply || "").trim().replace(/^\s*(?:(?:um+|uh+|hmm+|well|so)\s*[,.]?\s*)+/i, "");
  if (!t) return "Okay, let's find out.";
  if (/^(?:no+|nope|nah|never|not really|not yet|i (?:have not|haven'?t|did not|didn'?t))\b/i.test(t))
    return "No problem, let's imagine it together.";
  if (/^(?:yes+|yeah|yep|yup|ya|sure|of course|i (?:have|did)|many times|once)\b/i.test(t))
    return "Nice, so you've seen it yourself. Let's look closer.";
  const words = t.split(/\s+/).filter(Boolean).length;
  if (words <= 2) return "Okay, let's find out.";
  return "Interesting thought. Let's check it.";
}

// ---------------------------------------------------------------------------
// What the tutor says
// ---------------------------------------------------------------------------

/**
 * Marking notes read like instructions ("Mentions the 'resource curse'", "Explains that …").
 * A student is told facts: "The 'resource curse'", "Lack of industry …".
 */
const RUBRIC_LEAD =
  /^\s*(?:(?:the\s+)?(?:student|answer)\s+(?:should\s+)?)?(?:mentions?|explains?|states?|notes?|says?|describes?|identifies|identify|includes?|discusses?|highlights?|points? out|recognises?|recognizes?|defines?|lists?|names?|gives?|shows?)(?:\s+that)?\s*[:,-]?\s+/i;
export function factPoint(p: string): string {
  const t = (p || "").trim();
  const m = t.match(RUBRIC_LEAD);
  if (!m) return t;
  const rest = t.slice(m[0].length).trim();
  return rest ? rest[0].toUpperCase() + rest.slice(1) : t;
}

/**
 * The "Careful" line is read by the student: "Students often think X" (teacher's notes) -> "Don't think X".
 */
export function toStudent(text: string): string {
  const t = (text || "").trim();
  const m = t.match(
    /^(?:many |some |most )?(?:students|learners|children|pupils|kids)\s+(?:often\s+|may\s+|might\s+|commonly\s+|sometimes\s+|usually\s+|tend to\s+|can\s+)?(think|believe|assume|confuse|mix up|forget|feel|imagine|say)\b(?:\s+that)?\s*/i,
  );
  if (!m) return t;
  const verb = m[1].toLowerCase();
  return `Don't ${verb} ${t.slice(m[0].length)}`.replace(/;\s*(?:but\s+)?(?:in reality|actually|in fact)?,?\s*/i, ". In fact, ").replace(/\s+/g, " ");
}

export function startLesson(payload: TopicLessonPayload, style: "speech" | "text" = "speech"): LessonState | null {
  if (!payload?.found || !payload.plan?.steps?.length) return null;
  const plan: LessonPlan = {
    ...payload.plan,
    steps: payload.plan.steps.map((st) => ({ ...st, misconception: toStudent(st.misconception) })),
    explain_back: {
      prompt: payload.plan.explain_back?.prompt || "",
      points: (payload.plan.explain_back?.points || []).map(factPoint),
    },
    exam_questions: (payload.plan.exam_questions || []).map((q) => ({ ...q, answer_points: q.answer_points.map(factPoint) })),
  };
  const phase: LessonPhase = payload.plan.hook ? "hook" : "check";
  const base: LessonState = {
    topicIndex: payload.topic_index,
    topicTitle: payload.topic_title,
    totalTopics: payload.total_topics,
    nextTopicTitle: payload.next_topic_title || "",
    plan,
    figures: payload.figures || {},
    step: 0,
    phase,
    attempts: 0,
    exam: 0,
    correct: 0,
    asked: 0,
    weak: [],
    style,
  };
  return phase === "check" ? withAskFirstFlag(base) : base;
}

/** Mark ask_first steps so the first beat is question-only. */
function withAskFirstFlag(s: LessonState): LessonState {
  const move = s.plan.steps[s.step]?.move || "explain";
  return { ...s, askFirstPending: move === "ask_first" };
}

/** What this step has told the student: the answer is checked against it, not only the saved answer. */
export function taughtText(s: LessonState): string {
  const st = s.plan.steps[s.step];
  return st ? [st.explain, st.example, ...st.key_points].filter(Boolean).join(" ") : "";
}

/**
 * For lab/visual steps, turn "draw with a compass" style checks into on-screen lab actions.
 * Other moves keep the planner's check as-is.
 */
/** The check the student is answering now: after a wrong first try, the easier one when there is one. */
export function activeCheck(s: LessonState): { question: string; answer: string } {
  const step = s.plan.steps[s.step];
  const easy = step?.check.easier;
  if (step && s.attempts > 1 && s.again) return s.again;
  if (step && s.attempts > 0 && easy?.question && easy?.answer) return easy;
  return { question: step ? checkQuestion(step) : "", answer: step?.check.answer || "" };
}

/** "tricks of maps" -> quoted back when it is short enough to read as the student's own words. */
function echo(answer?: string): string {
  const t = (answer || "").trim().replace(/[.!?\s]+$/, "");
  if (!t || t.split(/\s+/).length > 10) return "";
  return t;
}

/**
 * "Look at a 2 cm cube. It has two layers. … Now look at a 3 cm cube. …" on screen: one heading line
 * for each case with its facts as points, and sums in signs. Short or number-free text stays as it is.
 */
export function spread(text: string): string {
  const n = String.raw`\d+(?:\.\d+)?`;
  const signs = text
    .replace(new RegExp(`(${n}) times (?=${n})`, "gi"), "$1 × ")
    .replace(new RegExp(`(${n}) plus (?=${n})`, "gi"), "$1 + ")
    .replace(new RegExp(`(${n}) minus (?=${n})`, "gi"), "$1 − ")
    .replace(new RegExp(`((?:${n} [×+−] )+${n}) (?:is|equals|makes|gives|is equal to) (?=${n})`, "gi"), "$1 = ");
  const all = signs.split(/(?<=[.?!])\s+(?=[A-Z0-9"])/);
  if (all.length < 5 || !/\d/.test(text) || text.includes("\n")) return text;
  const words = (t: string) => t.split(/\s+/).length;
  const out: string[] = [];
  let points: string[] = [];
  const flush = () => {
    if (points.length) out.push(points.map((p) => `- ${p}`).join("\n"));
    points = [];
  };
  all.forEach((line, i) => {
    if ((i === 0 || /^(?:Now|Next|Take|Look at|For a|For the)\b/.test(line)) && words(line) <= 14) {
      flush();
      out.push(`**${line}**`);
    } else if (points.length && words(points[points.length - 1]) + words(line) <= 16) points[points.length - 1] += ` ${line}`;
    else points.push(line);
  });
  flush();
  return out.join("\n").replace(/(^|\n)(- [^\n]*)\n(?=\*\*)/g, "$1$2\n\n");
}

const numbersOf = (t: string): string[] => t.match(/\d+(?:\.\d+)?/g) ?? [];

/** An easier question is open, and the student comes back with the answer to the first one. */
export function mainAnswered(s: LessonState, answer: string): boolean {
  const step = s.plan.steps[s.step];
  if (!step || !s.attempts || s.phase !== "check" || /\b(?:not|no|isn'?t)\b|\?\s*$/i.test(answer)) return false;
  const now = activeCheck(s);
  const seen = new Set([...numbersOf(checkQuestion(step)), ...numbersOf(now.question), ...numbersOf(now.answer)]);
  const key = numbersOf(step.check.answer).find((x) => !seen.has(x));
  return Boolean(key && Number(key) > 9 && numbersOf(answer).includes(key));
}

/** The taught sentence closest to the open question that does not hold its answer. */
function hintLine(s: LessonState, step: LessonStep): string {
  const { question, answer } = activeCheck(s);
  const bag = (t: string) => new Set((t.toLowerCase().match(/[a-z]{3,}|\d+/g) ?? []).map((w) => w.replace(/s$/, "")).filter((w) => !/^(?:the|how|many|what|and|are|there|for|you|does|why|which|can|because|this|that|with)$/.test(w)));
  const ask = bag(question);
  const secret = [...bag(answer)].filter((w) => !ask.has(w));
  let best = "";
  let top = 1;
  const taught = [step.reteach, step.explain, ...step.key_points].join(" ").split(/(?<=[.?!])\s+(?=[A-Z0-9])/);
  for (const line of taught) {
    const has = bag(line);
    const told = secret.filter((w) => has.has(w));
    if (/^(?:It|That|This|So|But|They|These|There|Then|No|Yes)\b|\?$/.test(line) || told.some((w) => /\d/.test(w)) || told.length > secret.length / 2) continue;
    const score = [...ask].filter((w) => has.has(w)).length;
    if (score > top) [best, top] = [line, score];
  }
  return best || step.key_points[0] || step.reteach;
}

export function checkQuestion(step: LessonStep): string {
  // "How many cubes, and why is the number 64?" hands over the answer.
  const q = (step.check?.question || "").trim().replace(/,?\s+and why is (?:the (?:number|answer|total|result)|it) -?\d[\d.,]*\s*\?$/i, "? How do you know?");
  if (!q) return q;
  if (step.move !== "lab" && step.move !== "visual") return q;
  if (!/\b(draw|compass|ruler|construct|sketch|trace)\b/i.test(q)) return q;
  const blob = `${step.title} ${q}`;
  if (/\brhombus(?:es)?|rhombi\b/i.test(blob)) {
    return "On the math visual, tap Rhombus. Then say in one sentence what is true about all four sides.";
  }
  if (/\bsquares?\b/i.test(blob)) {
    return "On the math visual, tap Square. Then say what is special about its angles.";
  }
  if (/\brectangles?\b/i.test(blob)) {
    return "On the math visual, tap Rectangle. Then say what is true about opposite sides.";
  }
  if (/\bparallelograms?\b/i.test(blob)) {
    return "On the math visual, tap Parallelogram. Then say what is true about opposite sides.";
  }
  if (/\bkites?\b/i.test(blob)) {
    return "On the math visual, tap Kite. Then say which sides are equal.";
  }
  if (/\btrapezi(?:um|a)|trapezoids?\b/i.test(blob)) {
    return "On the math visual, tap Trapezium. Then say how many pairs of sides are parallel.";
  }
  return "Use the interactive on your screen for this step, then say what you notice in one short sentence.";
}

/** Hard terms the student has reached (first_step <= current step index). */
export function hardTermsForStep(s: LessonState): { term: string; meaning: string }[] {
  const terms = s.plan.hard_terms || [];
  return terms
    .filter((t) => {
      const raw = t.first_step;
      const idx = typeof raw === "number" ? raw : raw != null && raw !== "" ? Number(raw) : 0;
      const first = Number.isFinite(idx) ? idx : 0;
      return first <= s.step;
    })
    .map((t) => ({ term: t.term, meaning: t.meaning }));
}

// Spoken replies are one paragraph; written ones get paragraphs, bold labels and bullet lists.
const isText = (s: LessonState) => s.style === "text";
const shown = (s: LessonState, body: string) => (isText(s) ? spread(body) : body);
function join(s: LessonState, parts: string[]): string {
  return parts.filter((p) => p && p.trim()).join(isText(s) ? "\n\n" : " ");
}
function label(s: LessonState, spoken: string, written: string, body: string): string {
  return isText(s) ? `**${written}** ${body}` : `${spoken} ${body}`;
}
function points(s: LessonState, items: string[]): string {
  return isText(s) ? "\n" + items.map((p) => `- ${p}`).join("\n") : items.map((p) => `${bare(p)}.`).join(" ");
}

const PRAISE = ["Correct!", "Yes, exactly right.", "Well done, that's right.", "Perfect.", "Great, you got it."];
const praise = (n: number) => PRAISE[n % PRAISE.length];

function words(s: string): Set<string> {
  return new Set((s.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !STOP.has(w)));
}
/** Word stems ("heals" / "healing" -> "heal"), so the same idea in other forms still matches. */
function stems(s: string): Set<string> {
  return new Set([...words(s)].map((w) => w.slice(0, 4)));
}
const STOP = new Set("this that with from they them their there were have been when what which also into than then because".split(" "));

/** The example is spoken only when the explanation does not already tell it. */
function exampleIsNew(step: LessonStep): boolean {
  if (!step.example) return false;
  const ex = stems(step.example);
  if (!ex.size) return false;
  const exp = stems(step.explain);
  let shared = 0;
  for (const w of ex) if (exp.has(w)) shared += 1;
  return shared / ex.size < 0.6;
}

/** Numbers in a text: "1/2 × 7 × 4 = 14" -> 1/2, 7, 4, 14 (thousands commas dropped). */
function numbersIn(text: string): Set<string> {
  return new Set((text.replace(/(\d),(?=\d{3}\b)/g, "$1").match(/\d+(?:\.\d+)?(?:\/\d+)?/g) || []).map((n) => n.replace(/\.0+$/, "")));
}

/**
 * The step's picture was drawn from the example's numbers ("base 7 cm, height 4 cm"), but this move
 * does not show the example: show it anyway, so the student reads the numbers the picture uses.
 */
function pictureNeedsExample(step: LessonStep, move: LessonMove): boolean {
  if (!step.scene || !step.example || move === "case_compare" || move === "worked_example") return false;
  const params = (step.scene as { params?: Record<string, unknown> }).params || {};
  const own = numbersIn(step.explain);
  const ex = numbersIn(step.example);
  return Object.values(params).some((v) => {
    const n = typeof v === "number" ? String(v) : typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v) ? v : "";
    return n !== "" && n !== "0" && ex.has(n) && !own.has(n);
  });
}

/** Spoken first, before the plan is ready: "Sure! Let's learn topic 4, What Leads to Urbanisation?" */
export function lessonOpening(topicIndex: number, topicTitle: string): string {
  return `Sure! Let's learn topic ${topicIndex + 1}, ${topicTitle.replace(/[?.!]+$/, "")}.`;
}

export function lessonIntro(s: LessonState): string {
  const n = s.plan.steps.length;
  const parts = s.plan.parts?.length || 0;
  const intro = parts
    ? `It has ${parts} parts and ${n} short steps. I'll ask you a quick question after each step, so nothing is missed.`
    : `I'll teach it in ${n} teaching step${n === 1 ? "" : "s"} and ask you a quick question after each, so nothing is missed.`;
  // A call leaves the step names to the card on screen: read aloud, nine of them took half a minute.
  const map = isText(s) || s.plan.parts?.length ? roadmapSpeech(s) : "";
  return s.phase === "hook" && s.plan.hook
    ? join(s, [intro, map, s.plan.hook_setup || "", label(s, "First, think about this:", "First, think about this:", s.plan.hook)])
    : join(s, [intro, map, stepSpeech(s)]);
}

/** Numbered teaching-step titles from the live plan (not textbook headings). */
export function roadmapSpeech(s: LessonState, all = false): string {
  const parts = s.plan.parts || [];
  if (parts.length && !isText(s)) return `The parts are: ${parts.map((p, i) => `${i + 1}. ${bare(p.title).replace(/[?.!]+$/, "")}.`).join(" ")}`;
  if (parts.length) {
    // Every part, with the steps of the one the student is in; "list steps" opens them all.
    const here = partAt(s)?.n ?? 1;
    const begun = s.phase !== "hook";
    return parts
      .map((p, i) => {
        const done = partFinished(s, p);
        const head = `**Part ${i + 1}: ${partName(p)}**${done ? " (done)" : ""}`;
        if (!all && i + 1 !== here) return `${head} · ${p.count} step${p.count === 1 ? "" : "s"}`;
        const steps = partSteps(p).map((j) => {
          const t = partName(s.plan.steps[j]);
          return begun && j === s.step ? `- **${j + 1}. ${t}** (you are here)` : `- ${j + 1}. ${t}${!done && (s.finished || []).includes(j) ? " (done)" : ""}`;
        });
        return `${head}\n${steps.join("\n")}`;
      })
      .concat(all ? [] : [`Say **list steps** to see every step.`])
      .join("\n\n");
  }
  const lines = s.plan.steps.map((st, i) => `${i + 1}. ${st.title}`);
  if (isText(s)) return `**Teaching steps (say "list steps" anytime):**\n${lines.map((l) => `- ${l}`).join("\n")}`;
  // "What is a Square Number?" must not read "Number?." on screen.
  return `Here are the teaching steps: ${lines.map((l) => (/[.?!]$/.test(l) ? l : `${l}.`)).join(" ")}`;
}

export function listStepsOutcome(s: LessonState): LessonOutcome {
  const map = roadmapSpeech(s, true);
  const back = resumePrompt(s);
  return {
    state: s,
    say: join(s, [map, back ? `**Still on this lesson.** ${back}` : ""]),
    showFigures: false,
  };
}

export function jumpToStep(s: LessonState, stepIndex: number, lead = "Okay, jumping ahead.", keepLead = false): LessonOutcome {
  if (stepIndex < 0 || stepIndex >= s.plan.steps.length) {
    return {
      state: s,
      say: join(s, [`That step isn't in this topic. We have ${s.plan.steps.length} teaching steps.`, resumePrompt(s)]),
      showFigures: false,
    };
  }
  if (stepIndex === s.step && s.phase === "ready") return repeatStep(s);
  if (stepIndex === s.step && s.phase === "check") {
    // The step being taught, asked for again: teach it again, keep the score and tries.
    const same: LessonState = { ...s, askFirstPending: false };
    return { state: same, say: join(same, [`Sure, let's go over step ${stepIndex + 1} again.`, stepSpeech(same)]), showFigures: true };
  }
  if (!keepLead && stepIndex < s.step && s.phase !== "hook") lead = `Sure, let's go back to step ${stepIndex + 1}.`;
  const next = withAskFirstFlag({ ...s, step: stepIndex, phase: "check", attempts: 0, askFirstPending: false });
  return { state: next, say: join(next, [lead, stepSpeech(next)]), showFigures: true };
}

// ---------------------------------------------------------------------------
// Parts of the topic
// ---------------------------------------------------------------------------

/** A part's name as written, its "?" kept; `bare` would drop it. */
const partName = (p: { title: string }) => p.title.replace(/[*_#`]+/g, "").trim();

/** The part a step belongs to (number from 1); null when the lesson is not divided. */
export function partAt(s: LessonState, step = s.step): { part: LessonPart; n: number; total: number } | null {
  const parts = s.plan.parts || [];
  const i = parts.findIndex((p) => step >= p.first && step < p.first + p.count);
  return i < 0 ? null : { part: parts[i], n: i + 1, total: parts.length };
}

const partSteps = (p: LessonPart): number[] => Array.from({ length: p.count }, (_, i) => p.first + i);

/** This step's question is settled (or skipped). */
function markFinished(s: LessonState): LessonState {
  return (s.finished || []).includes(s.step) ? s : { ...s, finished: [...(s.finished || []), s.step] };
}

const partFinished = (s: LessonState, p: LessonPart): boolean => partSteps(p).every((i) => (s.finished || []).includes(i));

/** Every part gone through so far, and which of them need practice. */
export function partResults(s: LessonState): PartResult[] {
  return (s.plan.parts || []).filter((p) => partFinished(s, p)).map((p) => ({ key: p.key, weak: partSteps(p).some((i) => s.weak.includes(i)) }));
}

/** The part that this step has just completed; null when it goes on, or was already complete. */
function partJustFinished(before: LessonState, after: LessonState): { part: LessonPart; n: number } | null {
  const at = partAt(after);
  return at && !partFinished(before, at.part) && partFinished(after, at.part) ? at : null;
}

/** "**Part 1 is done.** Remember: ..." A missed part is not called done well: it comes back at the end. */
function partDoneLine(s: LessonState, done: { part: LessonPart; n: number }): string {
  const weak = partSteps(done.part).some((i) => s.weak.includes(i));
  const head = isText(s) ? `**Part ${done.n} is done: ${bare(done.part.title)}.**` : `That's part ${done.n} done, ${bare(done.part.title).replace(/[?.!]+$/, "")}.`;
  const note = done.part.remember ? ` Remember: ${done.part.remember.trim().replace(/[.\s]*$/, ".")}` : "";
  return `${head}${note}${weak ? " We'll practise this part once more at the end." : ""}`;
}

const plainWords = (t: string) => studentWords(t).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\b(?:the|a|an)\b/g, " ").replace(/\s+/g, " ").trim();
const PART_ASK =
  /^(?:(?:please|ok|okay|now|can you|could you|i want to|i want|let'?s|lets|let us|sir|madam|teacher)\s+)*(?:start|teach|explain|learn|open|study|do|begin|go(?: back)? to|jump to|skip to|take me to|revise|repeat)(?:\s+(?:me|us|about|with|on))*\s+(.+?)(?:\s+(?:again|please|now|part))*$/;

/** "go to part 3" / "teach me square roots" while the lesson runs: the first step of that part. */
export function partAsked(s: LessonState, utterance: string): number | null {
  const parts = s.plan.parts || [];
  if (!parts.length) return null;
  const t = plainWords(utterance);
  const want = t.match(PART_ASK)?.[1] ?? "";
  const num = want.match(/^part (?:no |number )?(\w+)$/)?.[1] ?? t.match(/^part (?:no |number )?(\w+)(?: please)?$/)?.[1];
  if (num) {
    const n = /^\d+$/.test(num) ? Number(num) : num === "last" ? parts.length : PICK_WORDS[num] ?? 0;
    return parts[n - 1]?.first ?? null;
  }
  if (!want) return null;
  const whole = parts.find((p) => plainWords(p.title) === want);
  // "square roots" names "Understanding square roots"; one word alone is too little to go by.
  const words = want.split(" ");
  const has = (p: LessonPart) => words.every((w) => plainWords(p.title).split(" ").includes(w));
  return (whole ?? (words.length >= 2 ? parts.find(has) : undefined))?.first ?? null;
}

/** Go to the start of a part the student named. */
export function goToPart(s: LessonState, step: number): LessonOutcome {
  const at = partAt(s, step);
  return jumpToStep(s.step === step && s.phase !== "hook" ? { ...s, step: step + 1, phase: "check" } : s, step, `Okay, let's go to part ${at?.n ?? 1}.`, true);
}

/** Practice test so far, for a side question about it. The open question's answer is not given away. */
function testContext(s: LessonState): string {
  if (s.phase !== "exam") return "";
  const qs = examQuestions(s);
  const done = qs.slice(0, s.exam).map((q, i) => `Question ${i + 1}: ${q.question} Model answer: ${q.answer_points.join(" ")}`);
  return [
    "PRACTICE TEST IN PROGRESS.",
    ...done,
    qs[s.exam] ? `Now open, question ${s.exam + 1}: ${qs[s.exam].question} (do not reveal its answer)` : "",
    "If the student asks how to word or write an answer (for example using he/she instead of repeating a name), answer that directly in one or two sentences as a writing tip.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Context string for side-question chat so RAG stays on this topic's plan. */
/** Questions of the steps already taught: the student may come back to one ("my answer for the expression…"). */
function earlierChecks(s: LessonState): string {
  const done = s.plan.steps.slice(0, s.phase === "ready" ? s.step + 1 : s.step).filter((st) => st.check?.question);
  if (!done.length) return "";
  return [
    "EARLIER QUESTIONS (with one right answer each; other right answers are possible):",
    ...done.map((st, i) => `Step ${i + 1}: ${st.check.question} Answer: ${st.check.answer}`),
    "If the student gives an answer to one of these, say first whether it is right, and why, in one or two sentences.",
  ].join("\n");
}

export function lessonContextForChat(s: LessonState): string {
  const steps = s.plan.steps.map((st, i) => `${i + 1}. ${st.title}`).join("\n");
  const cur = s.plan.steps[s.step]?.title || "";
  const terms = (s.plan.hard_terms || [])
    .slice(0, 8)
    .map((t) => `${t.term}: ${t.meaning}`)
    .join("; ");
  const goals = (s.plan.goals || []).map((g) => g.objective).join("; ");
  return [
    `TOPIC: ${s.topicTitle} (topic ${s.topicIndex + 1} of ${s.totalTopics})`,
    goals ? `GOALS: ${goals}` : "",
    `TEACHING STEPS:\n${steps}`,
    cur ? `CURRENT STEP: ${s.step + 1}. ${cur}` : "",
    terms ? `HARD TERMS: ${terms}` : "",
    earlierChecks(s),
    testContext(s),
    "These teaching steps are the lesson plan (not separate textbook chapter sections). Do not say the chapter has no steps.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The checked step picture for the step being taught, if the plan has one. */
export function currentScene(s: LessonState): LessonSceneData | undefined {
  if (s.phase !== "check") return undefined;
  const scene = s.plan.steps[s.step]?.scene;
  return scene && typeof scene === "object" && scene.template && Array.isArray(scene.steps) ? scene : undefined;
}

/** Wrap a step picture as a math panel, so the same lab dock shows it in text and voice. */
export function sceneMathLesson(scene: LessonSceneData, classLevel = "", stepTitle = ""): Record<string, unknown> {
  // Named after the step the student is on ("The Locker Puzzle"), not the template ("Step by step"),
  // with a plain how-to line instead of "Explore this idea hands-on." (live test 2026-12-21).
  const generic = !scene.title || /^(step by step|lesson visual|picture)$/i.test(scene.title.trim());
  return {
    conceptName: (generic && stepTitle.trim()) || scene.title || stepTitle.trim() || "Lesson visual",
    learningObjective: "Press Play to watch it step by step, or tap Next to go at your own pace.",
    classLevel,
    visualization: {
      visualizationType: "lesson-scene",
      title: scene.title || "",
      renderMode: "2d",
      lessonScene: scene,
    },
  };
}

export function currentInteractive(s: LessonState): LessonInteractive | undefined {
  // Only while teaching a step — not on the chapter hook / explain-back / exam.
  if (s.phase !== "check") return undefined;
  const step = s.plan.steps[s.step];
  const base = step?.interactive;
  if (!base) return undefined;
  // Include step/topic titles so the lab can seed the right shape (e.g. Rhombus
  // for "Building a Rhombus") even when the planner query is generic.
  const parts = [base.query, step?.title, s.topicTitle]
    .map((p) => (p || "").trim())
    .filter(Boolean);
  const query = [...new Set(parts)].join(" — ");
  return { ...base, query };
}

/** Teach the current step: explanation, example, everyday link, then the check question. */
/**
 * Formal textbook words a Class 6-10 student may not know. The word stays (it's in the
 * book and the exam), with a plain meaning the first time it appears in a part.
 */
const PLAIN_MEANINGS: [RegExp, string][] = [
  [/\babundant\b/i, "plenty of"],
  [/\bexhibits?\b/i, "shows"],
  [/\breplenish(?:es|ed|ing)?\b/i, "fills up again"],
  [/\bdeplet(?:e|es|ed|ing|ion)\b/i, "uses up"],
  [/\bsustainabl[ey]\b/i, "in a way that lasts"],
  [/\binherent\b/i, "natural, built-in"],
  [/\bjudicious(?:ly)?\b/i, "carefully and wisely"],
  [/\bthriv(?:e|es|ing)\b/i, "growing well"],
  [/\bregenerative\b/i, "able to grow back"],
  [/\brestorative\b/i, "able to heal"],
  [/\benrich(?:es|ed|ing)?\b/i, "makes richer"],
  [/\becosystems?\b/i, "living things and their surroundings, working together"],
  [/\bexploit(?:s|ed|ing|ation)?\b/i, "using too much"],
  [/\bdegrad(?:e|es|ed|ing|ation)\b/i, "damaged"],
  [/\bfinite\b/i, "limited"],
  [/\binfinite\b/i, "never-ending"],
  [/\butili[sz](?:e|es|ed|ing|ation)\b/i, "use"],
  [/\bimplications?\b/i, "effects"],
  [/\bprosperity\b/i, "wealth and well-being"],
];

/** "abundant sunshine" -> "abundant (plenty of) sunshine" once per part, unless a key term already explains it. */
export function glossHard(text: string, s: LessonState, explained: string[] = []): string {
  if (!text) return text;
  const known = explained.join(" ").toLowerCase();
  let out = text;
  for (const [re, plain] of PLAIN_MEANINGS) {
    const m = out.match(re);
    if (!m || m.index === undefined) continue;
    if (known && re.test(known)) continue;
    const end = m.index + m[0].length;
    // Already explained right after ("ecosystem, meaning …", "ecosystem (…)").
    if (/^\s*(?:\(|,?\s*(?:meaning|which means|that is|i\.e\.))/i.test(out.slice(end))) continue;
    // Or defined later in the same part ("… deplete them. Deplete means use up completely.").
    const stem = m[0].toLowerCase().slice(0, 5);
    if (new RegExp(`\\b${stem}\\w*\\s+(?:means|is|are)\\b`, "i").test(out.slice(end, end + 200))) continue;
    const note = isText(s) ? ` (${plain})` : `, meaning ${plain},`;
    out = out.slice(0, end) + note + out.slice(end);
  }
  return out.replace(/,\s*([.!?;:])/g, "$1").replace(/,,/g, ",");
}

/** Which extras a move shows — breaks the same notes/link/terms stack on every step. */
type MoveFrame = {
  figureAside: boolean;
  interactive: boolean;
  exampleAside: boolean;
  /** Append connect as a plain sentence — never the "Everyday link:" label. */
  weaveConnect: boolean;
  notes: "full" | "short" | "none";
  terms: boolean;
  careful: boolean;
  turn: "your_turn" | "try" | "now" | "do";
};

function frameFor(move: LessonMove): MoveFrame {
  switch (move) {
    case "figure_read":
      return {
        figureAside: false,
        interactive: false,
        exampleAside: false,
        weaveConnect: false,
        notes: "short",
        terms: true,
        careful: true,
        turn: "try",
      };
    case "case_compare":
      return {
        figureAside: true,
        interactive: false,
        exampleAside: false,
        weaveConnect: true,
        notes: "full",
        terms: true,
        careful: true,
        turn: "your_turn",
      };
    case "worked_example":
      return {
        figureAside: false,
        interactive: false,
        exampleAside: false,
        weaveConnect: false,
        notes: "none",
        terms: true,
        careful: true,
        turn: "try",
      };
    case "lab":
    case "visual":
      return {
        figureAside: false,
        interactive: true,
        exampleAside: false,
        weaveConnect: true,
        notes: "short",
        terms: false,
        careful: true,
        turn: "do",
      };
    case "sort":
      return {
        figureAside: false,
        interactive: false,
        exampleAside: false,
        weaveConnect: false,
        notes: "none",
        terms: false,
        careful: false,
        turn: "do",
      };
    case "socratic":
      return {
        figureAside: false,
        interactive: false,
        exampleAside: false,
        weaveConnect: false,
        notes: "none",
        terms: true,
        careful: false,
        turn: "now",
      };
    case "ask_first":
      return {
        figureAside: true,
        interactive: true,
        exampleAside: false,
        weaveConnect: true,
        notes: "full",
        terms: true,
        careful: true,
        turn: "your_turn",
      };
    default:
      return {
        figureAside: true,
        interactive: true,
        exampleAside: true,
        weaveConnect: true,
        notes: "full",
        terms: true,
        careful: true,
        turn: "your_turn",
      };
  }
}

function turnLine(s: LessonState, kind: MoveFrame["turn"], q: string): string {
  if (isText(s)) {
    if (kind === "try") return `**Try this:** ${q}`;
    if (kind === "now") return `**Now:** ${q}`;
    if (kind === "do") return q;
    return `**Your turn:** ${q}`;
  }
  if (kind === "try") return `Try this: ${q}`;
  if (kind === "now") return `Now: ${q}`;
  if (kind === "do") return q;
  return `Now tell me: ${q}`;
}

function notesLine(s: LessonState, kind: MoveFrame["notes"], keyPoints: string[]): string {
  if (kind === "none" || !keyPoints.length) return "";
  if (kind === "short") {
    return isText(s) ? `**Hold onto this:**${points(s, keyPoints.slice(0, 2))}` : `Hold onto this: ${keyPoints.slice(0, 2).map(bare).join(". ")}.`;
  }
  return isText(s)
    ? `**Write in your notes:**${points(s, keyPoints)}`
    : `Write in your notes: ${keyPoints.map(bare).join(". ")}.`;
}

export function stepSpeech(s: LessonState): string {
  const raw = s.plan.steps[s.step];
  if (!raw) return "";
  const termWords = raw.key_terms.map((t) => t.term);
  const explainedBefore = s.plan.steps
    .slice(0, s.step)
    .flatMap((st) => st.key_terms.map((t) => t.term));
  const step: LessonStep = {
    ...raw,
    explain: glossHard(raw.explain, s, [...termWords, ...explainedBefore]),
    misconception: glossHard(raw.misconception, s, [...termWords, ...explainedBefore]),
  };
  const n = s.plan.steps.length;
  // "1.2" and its second panel "1.2(2)" are one figure to the student: name it once.
  const figs = [...new Set(step.figures.filter((f) => s.figures[f]).map((f) => f.replace(/\(\d+\)$/, "")))];
  const move = step.move || "explain";
  const frame = frameFor(move);
  // Not all bold: the chat drops a heading that stands alone on its line.
  const here = partAt(s);
  const opensPart = here && here.part.first === s.step ? `Part ${here.n}: ${bare(here.part.title).replace(/[?.!]+$/, "")}. ` : "";
  const head = isText(s)
    ? `${here ? `Part ${here.n}: **${partName(here.part)}**\n\n` : ""}### Step ${s.step + 1} of ${n}: ${step.title}`
    : `${opensPart}Step ${s.step + 1} of ${n}: ${step.title}${/[.?!]$/.test(step.title) ? "" : "."}`;
  const turnQ = checkQuestion(step);

  // ask_first think-first beat: question only — no explain, notes, or key terms.
  if (s.askFirstPending && move === "ask_first") {
    if (isText(s)) {
      return join(s, [
        head,
        `Before I explain, think about this: ${turnQ}`,
        "(After you answer, we'll lock the idea.)",
      ]);
    }
    return `${head} Before I explain, ${lowerFirst(turnQ)} There's no wrong answer yet — just tell me what you think.`;
  }

  const hasPanel = Boolean(step.interactive) && frame.interactive;
  const interactiveLine = step.scene
    ? isText(s)
      ? "*Press Play on the picture to watch it step by step.*"
      : "Press Play on the picture to watch it step by step."
    : hasPanel
      ? isText(s)
        ? `*${step.interactive!.kind === "math_lesson" ? "Use the math visual" : "Use the lab"} on your screen while you read this.*`
        : `Use the ${step.interactive!.kind === "math_lesson" ? "math visual" : "lab"} on your screen.`
      : "";

  const terms = frame.terms
    ? firstUseTerms(step, explainedBefore).map((t) => `**${t.term}**${t.meaning ? `: ${bare(t.meaning)}` : ""}`)
    : [];
  const body = isText(s) ? moveSpeechText(step, move, figs) : moveSpeechVoice(step, move, figs);

  if (isText(s) && step.board) {
    const named = firstUseTerms(step, explainedBefore).filter((t) => t.meaning);
    return join(s, [
      `${head}\n${step.board}`,
      named.length ? `**${named.length === 1 ? "New word" : "New words"}:**${points(s, named.map((t) => `**${t.term}**: ${bare(t.meaning)}`))}` : "",
      figs.length ? `*Look at ${figs.length === 1 ? `Figure ${figs[0]}` : `Figures ${figs.join(", ")}`} as you go.*` : "",
      interactiveLine,
      step.misconception && s.step > 0 ? `**Watch out:** ${step.misconception}` : "",
      `**Your turn:** ${turnQ}`,
    ]);
  }

  if (step.clear) return clearSpeech(s, step, head, figs, firstUseTerms(step, explainedBefore), interactiveLine, turnQ);

  if (isText(s)) {
    return join(s, [
      `${head}\n${body}`,
      interactiveLine,
      frame.figureAside && figs.length
        ? `*See ${figs.length === 1 ? `Figure ${figs[0]}` : `Figures ${figs.join(", ")}`} below.*`
        : "",
      (frame.exampleAside && exampleIsNew(step)) || pictureNeedsExample(step, move)
        ? `From your textbook: ${step.example}`
        : "",
      frame.weaveConnect && step.connect ? step.connect : "",
      notesLine(s, frame.notes, step.key_points),
      terms.length ? `**${terms.length === 1 ? "Word to know" : "Words to know"}:** ${terms.join("; ")}` : "",
      frame.careful && step.misconception ? step.misconception : "",
      turnLine(s, frame.turn, turnQ),
    ]);
  }

  const parts = [head, body];
  if (interactiveLine) parts.push(interactiveLine);
  if (frame.figureAside && figs.length) {
    parts.push(figs.length === 1 ? `Look at Figure ${figs[0]} on your screen.` : `Look at the pictures on your screen.`);
  }
  if ((frame.exampleAside && exampleIsNew(step)) || pictureNeedsExample(step, move)) {
    parts.push(
      /\bfor (?:example|instance)\b/i.test(step.explain)
        ? `Another example from your textbook: ${step.example}`
        : `For example, ${lowerFirst(step.example)}`,
    );
  }
  if (frame.weaveConnect && step.connect && step.explain.split(/\s+/).length < 70) parts.push(step.connect);
  const notes = notesLine(s, frame.notes, step.key_points);
  if (notes) parts.push(notes);
  if (frame.terms) {
    const spokenTerms = firstUseTerms(step, explainedBefore);
    if (spokenTerms.length) {
      parts.push(
        spokenTerms.length === 1
          ? `Word to know: ${spokenTerms[0].term}${spokenTerms[0].meaning ? ` means ${bare(spokenTerms[0].meaning)}` : ""}.`
          : `Words to know: ${spokenTerms.map((t) => (t.meaning ? `${t.term} means ${bare(t.meaning)}` : t.term)).join("; ")}.`,
      );
    }
  }
  // Spoken label, so the warning is heard as one and the transcript can show it as its own section.
  if (frame.careful && step.misconception) {
    parts.push(/^(careful|be careful|watch out)\b/i.test(step.misconception) ? step.misconception : `Careful: ${step.misconception}`);
  }
  parts.push(turnLine(s, frame.turn, turnQ));
  return parts.join(" ");
}

/**
 * What the screen shows while `say` is spoken: the step's board in place of the spoken sentences.
 * Undefined when this reply does not teach the step, or the step has no board.
 */
export function screenText(s: LessonState, say: string): string | undefined {
  const step = s.plan.steps[s.step];
  for (const body of [s.again?.explain, step?.reteach])
    if (body && say.includes(body) && spread(body) !== body) {
      const at = say.indexOf(body);
      return [say.slice(0, at), spread(body), say.slice(at + body.length)].map((p) => p.trim()).filter(Boolean).join("\n\n");
    }
  if (!step?.board || s.phase !== "check" || s.askFirstPending) return undefined;
  const spoken = stepSpeech(s);
  const at = say.indexOf(spoken);
  if (at >= 0)
    return [say.slice(0, at), stepSpeech({ ...s, style: "text" }), say.slice(at + spoken.length)].map((p) => p.trim()).filter(Boolean).join("\n\n");
  if (step.explain && say.includes(step.explain)) return [say.slice(0, say.indexOf(step.explain)).trim(), step.board, `**Your turn:** ${activeCheck(s).question}`].filter(Boolean).join("\n\n");
  return undefined;
}

/**
 * A step in its clear wording is told in one order, whatever its move: the new word, the idea, one
 * case followed to the end, the mistake to avoid, the question. Voice leaves the notes to the card.
 */
function clearSpeech(
  s: LessonState,
  step: LessonStep,
  head: string,
  figs: string[],
  terms: { term: string; meaning: string }[],
  panel: string,
  question: string,
): string {
  const text = isText(s);
  const named = terms.filter((t) => t.meaning);
  const look = figs.length
    ? `Look at ${figs.length === 1 ? `Figure ${figs[0]}` : text ? `Figures ${figs.join(", ")}` : "the figures"} ${text ? "below" : "on your screen"} as you go.`
    : "";
  const worked = text ? workedText(step) : workedSpeech(step);
  if (text) {
    return join(s, [
      `${head}\n${named.length ? `**${named.length === 1 ? "New word" : "New words"}:** ${named.map((t) => `**${t.term}** means ${bare(t.meaning)}`).join("; ")}.` : shown(s, step.explain)}`,
      named.length ? shown(s, step.explain) : "",
      look ? `*${look}*` : "",
      worked || (step.example ? `**Let's follow one example:** ${step.example}` : ""),
      panel,
      step.misconception && s.step > 0 ? `**Watch out:** ${step.misconception}` : "",
      step.key_points.length ? `**Write in your notes:**${points(s, step.key_points)}` : "",
      `**Your turn:** ${question}`,
    ]);
  }
  // Said once: a word the explanation itself explains, or the case it already followed, is not told twice,
  // and the mistake to avoid waits until it is made (one step took 97 s to listen to, 2027-01-01).
  const explains = (t: string) => new RegExp(`\\b${t.replace(/[^\w ]/g, ".")}s?\\b[^.?!]{0,12}\\b(?:is|are|means?)\\b`, "i").test(step.explain);
  return [
    head,
    ...named.filter((t) => !explains(t.term)).map((t) => `First, a new word: ${t.term}. It means ${bare(t.meaning)}.`),
    look,
    step.explain,
    // The board on screen shows the worked case: a good explanation is not followed by the same case in words.
    step.board && step.explain.split(/\s+/).length >= 50 ? "" : worked || (exampleIsNew(step) ? `Let's follow one example. ${step.example}` : ""),
    panel,
    `Now your turn. ${question}`,
  ]
    .filter((p) => p && p.trim())
    .join(" ");
}

function firstUseTerms(step: LessonStep, already: string[]): { term: string; meaning: string }[] {
  const seen = new Set(already.map((t) => t.toLowerCase()));
  return step.key_terms.filter((t) => {
    const k = t.term.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function workedOf(step: LessonStep): WorkedProblem | null {
  const w = step.worked;
  return w && Array.isArray(w.steps) && w.steps.length > 1 ? w : null;
}

/** "Let's solve it step by step. Given: m = 4, q = -9. Find: … Step 1: … Answer: …" */
function workedSpeech(step: LessonStep): string {
  const w = workedOf(step);
  if (!w) return "";
  return [
    "Let's solve it step by step.",
    w.given?.length ? `Given: ${w.given.map(bare).join(", ")}.` : "",
    w.find ? `Find: ${bare(w.find)}.` : "",
    ...w.steps.map((x, i) => `Step ${i + 1}: ${bare(x)}.`),
    w.answer ? `Answer: ${bare(w.answer)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function workedText(step: LessonStep): string {
  const w = workedOf(step);
  if (!w) return "";
  const lines = [
    w.given?.length ? `**Given:** ${w.given.map(bare).join(", ")}` : "",
    w.find ? `**Find:** ${bare(w.find)}` : "",
    ...w.steps.map((x, i) => `**Step ${i + 1}:** ${bare(x)}`),
    w.answer ? `**Answer:** ${bare(w.answer)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  // Heading on top of its first line: the chat renderer drops one that stands alone.
  return `**Let's solve it step by step**\n${lines}`;
}

function moveSpeechText(step: LessonStep, move: LessonMove, figs: string[]): string {
  switch (move) {
    case "ask_first":
      return step.explain;
    case "figure_read":
      return figs.length
        ? `Look at ${figs.length === 1 ? `Figure ${figs[0]}` : `Figures ${figs.join(", ")}`} — use what you see.\n\n${step.explain}`
        : step.explain;
    case "case_compare": {
      if (!step.example) return step.explain;
      return `${step.explain}\n\n**Side by side:** ${step.example}`;
    }
    case "worked_example":
      return step.example ? `${step.explain}\n\n${workedText(step) || `**Work through this:** ${step.example}`}` : step.explain;
    case "lab":
    case "visual":
      // Panel cue is separate; don't stack another "we'll use the lab" line.
      return step.explain;
    case "sort":
      // No sort/match widget exists; the check question is the activity.
      return step.explain;
    case "socratic":
      return step.explain;
    default:
      return step.explain;
  }
}

function moveSpeechVoice(step: LessonStep, move: LessonMove, figs: string[]): string {
  switch (move) {
    case "ask_first":
      return step.explain;
    case "figure_read":
      return figs.length
        ? `Look at ${figs.length === 1 ? `Figure ${figs[0]}` : "the figures"} on your screen. ${step.explain}`
        : step.explain;
    case "lab":
    case "visual":
      return step.explain;
    case "worked_example":
      return step.example ? `${step.explain} ${workedSpeech(step) || `Work through this: ${step.example}`}` : step.explain;
    case "case_compare":
      return step.example ? `${step.explain} Side by side: ${step.example}` : step.explain;
    case "sort":
      return step.explain;
    default:
      return step.explain;
  }
}

/** "1875." -> "1875" so templates can add their own full stop. */
export function bare(s: string): string {
  return (s || "").trim().replace(/[.!?\s]+$/, "");
}

function lowerFirst(s: string): string {
  // "A cut on your skin" -> "a cut…"; any other capital is likely a name ("Kanchipuram", "India") and stays.
  if (/^(?:A|An|The|This|That|These|Those|It|In|On|At|When|If|Some|Many|Most|People|We|You|How|Why|What|Which|Who|Where|Is|Are|Can|Do|Does|Write|Find|Give|Name|Explain|Take|Look|Guess|Try|Think|Pick|List|Calculate|Solve|Compare|Describe|Tell|Say|Use|Draw|Count)\b/.test(s))
    return s[0].toLowerCase() + s.slice(1);
  return s;
}

export function stepFigures(s: LessonState): RagRelatedImage[] {
  const step = s.plan.steps[s.step];
  if (!step) return [];
  return step.figures.map((f) => s.figures[f]).filter((f): f is RagRelatedImage => !!f?.url);
}

export function lessonCard(s: LessonState, opts?: { sideQuestion?: boolean }): LessonCard {
  const step = s.plan.steps[Math.min(s.step, s.plan.steps.length - 1)];
  const base: LessonCard = {
    topicIndex: s.topicIndex,
    topicTitle: s.topicTitle,
    totalTopics: s.totalTopics,
    step: Math.min(s.step + 1, s.plan.steps.length),
    totalSteps: s.plan.steps.length,
    phase: s.phase,
    title: "",
    keyPoints: [],
    keyTerms: [],
    score: { correct: s.correct, asked: s.asked },
    hardTerms: hardTermsForStep(s),
    sideQuestion: opts?.sideQuestion,
  };
  if (s.phase === "hook")
    return {
      ...base,
      title: "Getting started",
      question: s.plan.hook,
      roadmap: s.plan.steps.map((st) => st.title),
    };
  if (s.phase === "explain_back")
    return { ...base, title: "Explain it in your own words", question: s.plan.explain_back.prompt };
  if (s.phase === "exam") {
    const q = examQuestions(s)[s.exam];
    return {
      ...base,
      title: `Test question ${s.exam + 1}${q ? ` (${q.marks} mark${q.marks > 1 ? "s" : ""})` : ""}`,
      question: q?.question,
    };
  }
  if (s.phase === "done") return { ...base, title: "Topic complete", summary: s.plan.summary };
  return {
    ...base,
    ...(partAt(s) ? { part: { n: partAt(s)!.n, total: partAt(s)!.total, title: partAt(s)!.part.title } } : {}),
    title: step.title,
    keyPoints: step.key_points,
    keyTerms: firstUseTerms(
      step,
      s.plan.steps.slice(0, s.step).flatMap((st) => st.key_terms.map((t) => t.term)),
    ),
    question: s.phase === "check" ? activeCheck(s).question : undefined,
    interactive: step.interactive,
  };
}

/** Voice asks at most three test questions, shortest first. */
export function examQuestions(s: LessonState): ExamQuestion[] {
  const again: ExamQuestion[] = (s.recheck || []).flatMap((i) => {
    const st = s.plan.steps[i];
    return st ? [{ marks: 1, question: checkQuestion(st), answer_points: [bare(st.check.answer)], step: i }] : [];
  });
  const test = [...s.plan.exam_questions].sort((a, b) => a.marks - b.marks).slice(0, CLASS_QUESTIONS - again.length);
  return [...again, ...test];
}

/** Class practice: at most this many questions, up to three of them weak steps asked again. */
const CLASS_QUESTIONS = 5;
const RECHECKS = 3;

/** This step was skipped or missed: it is asked again before the topic ends. */
export function markWeak(s: LessonState): LessonState {
  return s.weak.includes(s.step) ? s : { ...s, weak: [...s.weak, s.step] };
}
// ---------------------------------------------------------------------------
// Moving through the lesson
// ---------------------------------------------------------------------------

export type LessonOutcome = {
  state: LessonState | null;
  say: string;
  /** Show the current step's figures with this reply. */
  showFigures: boolean;
  /** Topic finished: record it as covered. */
  completed?: boolean;
  /** Parts gone through: saved when one ends and when the topic ends. */
  parts?: PartResult[];
};

/** "Shall we move on to step 2, X, or would you like more examples of this step?" */
export function readyQuestion(s: LessonState): string {
  const next = s.plan.steps[s.step + 1];
  const to2 = partAt(s, s.step + 1);
  const opens = next && to2 && to2.part.first === s.step + 1 && to2.n > 1 ? to2 : null;
  if (opens) return `Shall we start part ${opens.n}, ${bare(opens.part.title).replace(/[?.!]+$/, "")}, or would you like more examples of this step?`;
  const to = next ? `move on to step ${s.step + 2}, ${bare(next.title)}` : "move on and have you explain the topic in your own words";
  return `Shall we ${to}, or would you like more examples of this step?`;
}

/** The step's question is settled: the student decides whether to go on or see more examples. */
export function stepDone(s: LessonState, lead: string): LessonOutcome {
  const next: LessonState = { ...markFinished(s), phase: "ready", attempts: 0, askFirstPending: false, said: undefined };
  const done = partJustFinished(s, next);
  return {
    state: next,
    say: join(next, [lead, done ? partDoneLine(next, done) : "", readyQuestion(next)]),
    showFigures: false,
    ...(done ? { parts: partResults(next) } : {}),
  };
}

/** The reply named neither choice: ask again, more plainly. */
export function readyAgain(s: LessonState): LessonOutcome {
  const say = isText(s)
    ? `No hurry. Type **next** to ${s.plan.steps[s.step + 1] ? `go to step ${s.step + 2}` : "go on"}, **more examples** to see more of this step, or **explain again** if something is not clear.`
    : `No hurry. Say "next" to go on, "more examples" for more of this step, or "explain again" if something is not clear.`;
  return { state: s, say, showFigures: false };
}

/** Move past the current step (the student is ready, or skips it). */
export function advance(s: LessonState, lead: string): LessonOutcome {
  const settled = markFinished(s);
  const done = partJustFinished(s, settled);
  if (done) lead = join(s, [lead, partDoneLine(settled, done)]);
  const saved = done ? { parts: partResults(settled) } : {};
  let next: LessonState = { ...settled, step: s.step + 1, attempts: 0, askFirstPending: false };
  if (next.step < s.plan.steps.length) {
    next = withAskFirstFlag({ ...next, phase: "check" });
    return { state: next, say: join(next, [lead, stepSpeech(next)]), showFigures: true, ...saved };
  }
  next = { ...next, phase: "explain_back", step: s.plan.steps.length - 1, askFirstPending: false };
  return {
    state: next,
    say: join(next, [
      lead,
      "That was the last teaching step. You've now been through the whole topic!",
      label(next, "", "Explain it back:", s.plan.explain_back.prompt).trim(),
    ]),
    showFigures: false,
    ...saved,
  };
}

export function afterHook(s: LessonState, lead = "Okay, let's find out."): LessonOutcome {
  const next = withAskFirstFlag({ ...s, phase: "check" as LessonPhase, askFirstPending: false });
  return { state: next, say: join(next, [lead, stepSpeech(next)]), showFigures: true };
}

/** Student answered the ask_first think-first question: now teach, then the real check. */
export function afterAskFirst(s: LessonState, lead = "Okay, let's find out."): LessonOutcome {
  const next: LessonState = { ...s, askFirstPending: false };
  return { state: next, say: join(next, [lead, stepSpeech(next)]), showFigures: true };
}

/**
 * The think-first answer was already right: credit it, keep the step's notes, and move on.
 * Teaching the step and then asking the identical question again told a student who said
 * "Leaves." to "foliage?" they had not answered (live voice test 2026-12-21).
 */
export function afterAskFirstCorrect(s: LessonState): LessonOutcome {
  const step = s.plan.steps[s.step];
  const expected = bare(activeCheck(s).answer);
  const credited: LessonState = { ...s, askFirstPending: false, asked: s.asked + 1, correct: s.correct + 1 };
  const notes = step ? notesLine(s, "full", step.key_points || []) : "";
  const lead = [`Yes, that's right${expected ? `: ${expected}` : ""}.`, notes].filter(Boolean).join(" ");
  return stepDone(credited, lead);
}

/** The student did not follow the opening question: ask it again, and say a guess is fine. */
export function hookAgain(s: LessonState): LessonOutcome {
  const skip = isText(s) ? "type **skip**" : 'say "skip"';
  return {
    state: s,
    say: join(s, [
      `No problem, let me ask again. ${s.plan.hook}`,
      `There's no wrong answer here, just tell me what you think. Or ${skip} and we'll start step 1.`,
    ]),
    showFigures: false,
  };
}

/** Graded answer to the current step's check question. */
export function afterCheck(
  s: LessonState,
  grade: "CORRECT" | "PARTIALLY_CORRECT" | "INCORRECT" | "UNCERTAIN",
  answer?: string,
  /** why: what exactly was wrong in the student's thinking. again: another way in, for a second miss. */
  help: { why?: string; again?: TeachAgain | null } = {},
): LessonOutcome {
  const step = s.plan.steps[s.step];
  if (answer && grade !== "CORRECT" && mainAnswered(s, answer)) grade = "CORRECT";
  // No answer given = the student said they don't know: nothing to call wrong.
  const wrong = answer === undefined ? "No problem." : `Not quite. ${help.why || (echo(answer) ? `You said "${echo(answer)}", but that's not it.` : "")}`.trim();
  // Could not be checked (AI busy, reply garbled): give the answer, call nothing right or wrong, no marks.
  if (grade === "UNCERTAIN") return stepDone(s, `Let's check it together. The answer is: ${bare(activeCheck(s).answer)}.`);
  const counted = s.attempts === 0;
  const base: LessonState = { ...s, asked: s.asked + (counted ? 1 : 0) };
  if (grade === "CORRECT") {
    return stepDone({ ...base, correct: base.correct + (counted ? 1 : 0) }, praise(base.asked));
  }
  const expected = activeCheck(s).answer;
  if (grade === "PARTIALLY_CORRECT") {
    const said = echo(answer);
    return stepDone(
      { ...base, correct: base.correct + (counted ? 0.5 : 0) },
      said
        ? `You're on the right track with "${said}". To make it complete: ${bare(expected)}.`
        : `Good, you have the main idea. The full answer is: ${bare(expected)}.`,
    );
  }
  if (s.attempts === 0) {
    const reteach = shown(s, step.reteach || step.explain);
    const next: LessonState = { ...base, attempts: 1 };
    const easier = Boolean(step.check.easier?.question);
    return {
      state: next,
      say: join(s, [
        `${wrong} Let me explain it another way.`,
        reteach,
        easier
          ? label(s, "Let's try an easier one:", "Let's try an easier one:", activeCheck(next).question)
          : label(s, "Now try again:", "Try again:", checkQuestion(step)),
      ]),
      showFigures: false,
    };
  }
  const { weak } = markWeak(s);
  if (s.attempts === 1 && help.again) {
    const next: LessonState = { ...base, weak, attempts: 2, again: help.again, said: undefined };
    return {
      state: next,
      say: join(s, [
        `${wrong} Let's try a smaller example together.`,
        shown(s, help.again.explain),
        label(s, "Now this one:", "Now this one:", help.again.question),
      ]),
      showFigures: false,
    };
  }
  const fix = step.misconception ? (isText(s) ? ` **Watch out:** ${step.misconception}` : ` Remember: ${step.misconception}`) : "";
  return stepDone({ ...base, weak }, `That's okay, this one takes practice.${help.why && answer !== undefined ? ` ${help.why}` : ""} The answer is: ${bare(expected)}.${fix} We'll come back to this at the end.`);
}

/** "Explain again" asks for another way; "say that again" for the same words. */
export function repeatStep(s: LessonState, utterance = ""): LessonOutcome {
  if (s.phase === "explain_back") return { state: s, say: s.plan.explain_back.prompt, showFigures: false };
  if (s.phase === "exam") return { state: s, say: examQuestions(s)[s.exam]?.question || "", showFigures: false };
  if (s.phase === "ready") {
    const st = s.plan.steps[s.step];
    return { state: s, say: join(s, ["Sure, let me explain it another way.", shown(s, st.reteach || st.explain), readyQuestion(s)]), showFigures: true };
  }
  if (s.askFirstPending) return afterAskFirst(s, "Okay, here is the idea.");
  const step = s.plan.steps[s.step];
  const body = s.attempts > 1 && s.again ? s.again.explain : step.reteach && (s.attempts > 0 || !/\b(?:say|repeat|hear)\b/i.test(utterance)) ? step.reteach : step.explain;
  const q = activeCheck(s).question;
  if (isText(s)) return { state: s, say: join(s, [body === step.explain && step.board ? step.board : shown(s, body), `**Your turn:** ${q}`]), showFigures: true };
  return { state: s, say: `Sure. ${body} So, ${lowerFirst(q)}`, showFigures: true };
}

export function exampleFor(s: LessonState): LessonOutcome {
  if (s.askFirstPending) return afterAskFirst(s, "Okay, let's look at it together.");
  const step = s.plan.steps[s.step];
  const parts = [step.example ? `${step.clear ? "Let's go through it slowly." : "Here's the example from your textbook:"} ${step.example}` : "", step.connect]
    .filter(Boolean)
    .join(" ");
  const q = activeCheck(s).question;
  if (isText(s))
    return { state: s, say: join(s, [step.example && step.clear && !step.connect ? shown(s, step.example) : parts || shown(s, step.reteach || step.explain), `**Your turn:** ${q}`]), showFigures: true };
  return {
    state: s,
    say: `${parts || step.reteach || step.explain} Now, ${lowerFirst(q)}`,
    showFigures: true,
  };
}

export function hintFor(s: LessonState): LessonOutcome {
  if (s.askFirstPending) return afterAskFirst(s, "Here's a way in.");
  const step = s.plan.steps[s.step];
  const hint = hintLine(s, step);
  const q = activeCheck(s).question;
  if (isText(s)) return { state: s, say: join(s, [`**Hint:** ${hint}`, `**Your turn:** ${q}`]), showFigures: false };
  return { state: s, say: `Here's a hint: ${hint} So, ${lowerFirst(q)}`, showFigures: false };
}

/** Graded explain-back: say what was covered and fill the gaps, then the test. */
export function afterExplainBack(s: LessonState, missed: string[], coveredCount: number): LessonOutcome {
  const total = s.plan.explain_back.points.length;
  let lead: string;
  if (!total || missed.length === 0) lead = "Excellent explanation! You covered all the main ideas.";
  else if (coveredCount === 0) lead = `Let me help you put it together. The main ideas are: ${points(s, missed)}`;
  else lead = `Good, you got ${coveredCount} of the ${total} main ideas. You also need: ${points(s, missed)}`;
  const practice = { asked: 0, right: 0, missed: total && !coveredCount ? ["explaining the topic in your own words"] : [] };
  return startExam({ ...s, phase: "exam", exam: 0, attempts: 0, recheck: s.weak.slice(0, RECHECKS), practice }, lead);
}

function startExam(s: LessonState, lead: string): LessonOutcome {
  const qs = examQuestions(s);
  if (!qs.length) return finish(s, lead);
  const q = qs[0];
  return {
    state: s,
    say: join(s, [
      lead,
      s.recheck?.length
        ? "Now I'll ask you questions like your teacher does in class. First, the ideas that were tricky. Answer in full sentences."
        : "Now I'll ask you questions like your teacher does in class. Answer in full sentences.",
      label(s, `Question 1, for ${q.marks} mark${q.marks > 1 ? "s" : ""}:`, `Question 1 (${q.marks} mark${q.marks > 1 ? "s" : ""}):`, q.question),
    ]),
    showFigures: false,
  };
}

/**
 * Graded test answer. Nothing right: "Not quite" and one more try. After that (or on a skip /
 * "I don't know") the model answer, then the next question or the end. Every test question
 * counts in the score; at least half the points counts as right.
 */
export function afterExam(
  s: LessonState,
  missed: string[],
  coveredCount: number,
  /** unchecked: the AI could not mark it, so it counts neither way. */
  opts: { reveal?: boolean; why?: string; unchecked?: boolean } = {},
): LessonOutcome {
  const qs = examQuestions(s);
  const q = qs[s.exam];
  const total = q?.answer_points.length || 0;
  if (q && total && !coveredCount && !opts.reveal && s.attempts === 0) {
    const retry = label(s, "Try once more:", "Try once more:", q.question);
    return {
      state: { ...s, attempts: 1 },
      say: join(s, [`Not quite. ${opts.why || "That's not the answer."}`, `Think about what you learnt in this topic. ${retry}`]),
      showFigures: false,
    };
  }
  let lead: string;
  if (!total || !missed.length) lead = q?.step !== undefined ? "Yes! You've got this one now." : "Full marks! That's how to say it in class.";
  else if (!coveredCount)
    lead = `${opts.unchecked ? "Let's check it together." : opts.reveal ? "Okay." : "That's still not it."} A full answer says: ${points(s, missed)}`;
  else lead = `Good, you have ${coveredCount} of ${total} points. To make your answer complete, add: ${points(s, missed)}`;
  const right = !total || !missed.length || coveredCount * 2 >= total;
  const before = s.practice || { asked: 0, right: 0, missed: [] };
  const next: LessonState = {
    ...s,
    exam: s.exam + 1,
    attempts: 0,
    asked: s.asked + (opts.unchecked ? 0 : 1),
    correct: s.correct + (right ? 1 : 0),
    weak: right && q?.step !== undefined ? s.weak.filter((i) => i !== q.step) : s.weak,
    practice: opts.unchecked ? before : {
      asked: before.asked + 1,
      right: before.right + (right ? 1 : 0),
      missed: right || !q || q.step !== undefined ? before.missed : [...before.missed, q.question],
    },
  };
  if (next.exam < qs.length) {
    const nq = qs[next.exam];
    return {
      state: next,
      say: join(s, [
        lead,
        label(
          s,
          `Question ${next.exam + 1}, for ${nq.marks} mark${nq.marks > 1 ? "s" : ""}:`,
          `Question ${next.exam + 1} (${nq.marks} mark${nq.marks > 1 ? "s" : ""}):`,
          nq.question,
        ),
      ]),
      showFigures: false,
    };
  }
  return finish(next, lead);
}

// ---------------------------------------------------------------------------
// After the topic: the test questions and answers stay available
// ---------------------------------------------------------------------------

const ORDINAL: Record<string, number> = {
  first: 0, "1st": 0, one: 0, "1": 0,
  second: 1, "2nd": 1, two: 1, "2": 1,
  third: 2, "3rd": 2, three: 2, "3": 2,
  fourth: 3, "4th": 3, four: 3, "4": 3,
  fifth: 4, "5th": 4, five: 4, "5": 4,
};

/**
 * After a topic ends, "answers of the 3 questions", "first question", "repeat the test",
 * "I need a question and an answer" are about the practice test just done. Returns the
 * question index, "all", or null when the message is about something else.
 */
export function testRecallRequest(utterance: string): number | "all" | null {
  const t = (utterance || "").toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t || t.split(" ").length > 12) return null;
  if (!/\b(?:questions?|answers?|test)\b/.test(t)) return null;
  if (/\bquiz me\b/.test(t)) return null; // a new quiz: the chat handles it
  const one =
    t.match(/\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last)\s+(?:question|one)\b/) || t.match(/\bquestion\s+(?:no\s+|number\s+)?(one|two|three|four|five|1|2|3|4|5)\b/);
  if (one) return one[1] === "last" ? -1 : ORDINAL[one[1]];
  // A content question ("what is the answer to why cities grow") goes to the chat.
  if (/^(?:what|why|how|when|where|who)\b/.test(t) && !/\b(?:test|those|these|the questions)\b/.test(t)) return null;
  return "all";
}

/** The practice test again: each question with the points to write, then the next-topic offer. */
export function testAnswers(s: LessonState, which: number | "all"): LessonOutcome {
  const qs = examQuestions(s);
  if (which === -1) which = qs.length - 1;
  const picked = which === "all" ? qs.map((q, i) => [q, i] as const) : qs[which] ? [[qs[which], which] as const] : [];
  const next = s.nextTopicTitle
    ? isText(s)
      ? `When you're ready, type **next topic** to start *${s.nextTopicTitle}*.`
      : `When you're ready, say "next topic" to start ${s.nextTopicTitle}.`
    : "";
  if (!picked.length)
    return { state: s, say: join(s, [`That test had ${qs.length} questions.`, next]), showFigures: false };
  const intro =
    which === "all" ? "Sure, here are the test questions with the answers to write." : `Sure, here is question ${which + 1} with its answer.`;
  const items = picked.map(([q, i]) =>
    isText(s)
      ? `**Question ${i + 1} (${q.marks} mark${q.marks > 1 ? "s" : ""}):** ${q.question}\n**Answer:**${points(s, q.answer_points)}`
      : `Question ${i + 1}, for ${q.marks} mark${q.marks > 1 ? "s" : ""}: ${/[.?!]$/.test(q.question.trim()) ? q.question.trim() : `${q.question.trim()}.`} Answer: ${points(s, q.answer_points)}`,
  );
  return { state: s, say: join(s, [intro, ...items, next]), showFigures: false };
}

/**
 * Can the student answer on this topic in class? Ready = no weak step left and at least four in
 * five practice questions right. Null when nothing was asked (nothing is known about them).
 */
export function classReady(s: LessonState): { ready: boolean; asked: number; right: number; practise: string[] } | null {
  const p = s.practice;
  if (!p?.asked) return null;
  const practise = [...new Set([...s.weak.flatMap((i) => (s.plan.steps[i] ? [bare(s.plan.steps[i].title)] : [])), ...p.missed])];
  return { ready: !s.weak.length && p.right * 5 >= p.asked * 4 && !(p.missed.length > 1), asked: p.asked, right: p.right, practise };
}

function resultLine(s: LessonState): string {
  const r = classReady(s);
  if (!r) return "";
  const score = `You answered ${r.right} of ${r.asked} class question${r.asked > 1 ? "s" : ""} well.`;
  if (r.ready) return isText(s) ? `### Class-ready\n${score} If your teacher asks about this topic, you can answer.` : `${score} You are class-ready: if your teacher asks about this topic, you can answer.`;
  const list = r.practise.slice(0, 3);
  const head = `Practise ${list.length === 1 ? "this idea" : `these ${list.length} ideas`} before class`;
  return isText(s) ? `### ${head}\n${score}${points(s, list)}` : `${score} ${head}: ${list.map((x) => (/[.?!]$/.test(x) ? x : `${x}.`)).join(" ")}`;
}

export function finish(s: LessonState, lead = ""): LessonOutcome {
  const done: LessonState = { ...s, phase: "done" };
  const weak = s.weak.map((i) => s.plan.steps[i]).filter(Boolean);
  const notesExport = notesExportSpeech(s);
  if (isText(s)) {
    const nextLine = s.nextTopicTitle
      ? `Topic ${s.topicIndex + 1} done. Next in this chapter: Topic ${s.topicIndex + 2} — *${s.nextTopicTitle}*. Type **next topic**, ask for **exam practice**, or **pause**.`
      : `Topic ${s.topicIndex + 1} done — last topic of this chapter. Type **quiz me** any time to revise.`;
    return {
      state: done,
      say: join(s, [
        lead,
        resultLine(s),
        weak.length ? `**Revise what was tricky:**${points(s, weak.map((w) => w.key_points[0] || w.check.answer))}` : "",
        s.plan.summary.length ? `### Topic summary${points(s, s.plan.summary)}` : "",
        notesExport,
        nextLine,
      ]),
      showFigures: false,
      completed: true,
      parts: partResults(s),
    };
  }
  const revise = weak.length
    ? ` Let's quickly revise what was tricky: ${weak.map((w) => w.key_points[0] || w.check.answer).join(" ")}`
    : "";
  const summary = s.plan.summary.length ? ` Here is the whole topic in short: ${s.plan.summary.join(" ")}` : "";
  const notes = notesExportSpeech(s);
  const next = s.nextTopicTitle
    ? ` Topic ${s.topicIndex + 1} done. Next in this chapter: topic ${s.topicIndex + 2}, ${s.nextTopicTitle}. Say "next topic" when ready.`
    : ` Topic ${s.topicIndex + 1} done, last topic of this chapter. Say "quiz me" any time to revise.`;
  const result = resultLine(s);
  return { state: done, say: `${lead}${result ? ` ${result}` : ""}${revise}${summary} ${notes}${next}`.trim(), showFigures: false, completed: true, parts: partResults(s) };
}

/** A textbook exercise listed as a checklist item ("Arrange 10 events ..."): not a fact to revise. */
const EXERCISE = /^(?:arrange|match|fill in|complete the|tick|underline|rewrite|discuss|meanings? of)\b/i;
const noStop = (t: string) => t.trim().replace(/[.\s]+$/, "");

/** Revision card: hard terms + checklist facts for topper notes. */
export function notesExportSpeech(s: LessonState): string {
  const terms = (s.plan.hard_terms || []).slice(0, 8);
  const facts = (s.plan.content_checklist || [])
    .filter((c) => c.required !== false && !EXERCISE.test(c.text))
    .slice(0, 8)
    .map((c) => c.text);
  if (!terms.length && !facts.length) return "";
  if (isText(s)) {
    return join(s, [
      terms.length ? `### Notes export — hard words${points(s, terms.map((t) => `**${t.term}**: ${t.meaning}`))}` : "",
      facts.length ? `### Notes export — must-know facts${points(s, facts)}` : "",
    ]);
  }
  const t = terms.length ? ` Hard words: ${terms.map((x) => `${x.term} means ${noStop(x.meaning)}`).join(". ")}.` : "";
  const f = facts.length ? ` Must-know facts: ${facts.map(noStop).join(". ")}.` : "";
  return `${t}${f}`.trim();
}

/** "Just guess!" after a question belongs to that question. */
const NUDGE = /^(?:just (?:guess|try)|(?:take|have) a guess|give it a (?:try|go)|try it|go on|go ahead)[.!\s]*$/i;

/**
 * Splits off a question the chat asks at the end of a side answer ("... Ready to try one word?"):
 * the lesson question follows it, and a student cannot answer two. "Did you mean ...?" stays,
 * and so does an answer that is only a question.
 */
export function splitClosingQuestion(text: string): { body: string; closing: string } {
  const whole = (text || "").trimEnd();
  let body = whole;
  for (;;) {
    let end = body;
    const last = lastSentenceStart(end);
    if (last > 0 && NUDGE.test(end.slice(last).trim())) end = end.slice(0, last).trimEnd();
    // A question mark inside closing quotes is quoted text, not the chat asking.
    if (!/\?[*_)\s\p{Extended_Pictographic}\uFE0F]*$/u.test(end)) break;
    const start = lastSentenceStart(end.replace(/\?[^?]*$/, ""));
    if (/\b(?:did|do) you mean\b/i.test(end.slice(start))) break;
    if (start <= 0) return { body: "", closing: whole };
    body = end.slice(0, start).trimEnd();
  }
  return { body, closing: whole.slice(body.length).trim() };
}

function lastSentenceStart(text: string): number {
  let start = 0;
  for (const m of text.matchAll(/[.!?]["'”’)*_]*\s+(?=["'“‘(*_]*[A-Z0-9])|\n+/g)) start = m.index! + m[0].length;
  return start;
}

/** A side answer without its own closing question; unchanged when it is nothing but a question. */
export function dropClosingQuestion(text: string): string {
  return splitClosingQuestion(text).body || text;
}

/** "Yes" / "okay" is no answer to "What does 'thou' mean?", but it is to "Is thou old?". */
export function isEmptyReply(utterance: string, question: string): boolean {
  if (!/^(?:yes+|yeah|yep|yup|ya|sure|okay|ok|alright|fine|no+|nope|nah|hmm+|um+)[\s.,!?]*(?:(?:go on|continue|please|sure)[\s.,!?]*)?$/i.test((utterance || "").trim()))
    return false;
  const asked = (question || "").trim();
  const last = asked.slice(lastSentenceStart(asked)).replace(/^["'“‘(*_\s]+/, "");
  return !/^(?:is|are|was|were|am|do|does|did|can|could|will|would|should|has|have|had)\b|\b(?:yes or no|true or false|agree)\b|,\s*(?:is|are|do|does|did|can|will)\s+(?:it|he|she|they|we|you)\b/i.test(last);
}

/** "Is 6x + 4 always even? Why?" -> its yes/no half and what it asks next; null for other questions. */
function yesNoParts(question: string): { ask: string; next: string } | null {
  const parts = (question || "").trim().split(/(?<=[.!?])\s+/);
  const i = parts.findIndex((p) => /^(?:is|are|was|were|do|does|did|can|could|will|would|should|has|have|had)\b.*\?$/i.test(p));
  if (i < 0 || /\bor\b/i.test(parts[i])) return null; // "open or closed?": yes says nothing
  const joined = /^(.*?),?\s+and\s+((?:why|how)\b.*\?)$/i.exec(parts[i]);
  const next = [joined?.[2] || "", ...parts.slice(i + 1)].filter(Boolean).join(" ");
  return next ? { ask: joined ? `${joined[1]}?` : parts[i], next: next[0].toUpperCase() + next.slice(1) } : null;
}

function saidYesNo(utterance: string): "yes" | "no" | null {
  const m = /^(?:(yes+|yeah|yep|yup|ya)|(no+|nope|nah))[\s.,!]*(?:(?:it (?:is|does|can|will)(?: not|n't)?|sir|madam|ma'?am|teacher)[\s.,!]*)?$/i.exec((utterance || "").trim());
  return m ? (m[1] ? "yes" : "no") : null;
}

/** The yes/no the saved answer states ("Yes, because…", "…not divisible by 9, so No."), or null. */
function expectedYesNo(expected: string): "yes" | "no" | null {
  const m = /^\W*(yes|no)\b/i.exec(expected || "") || /\b(?:so|therefore),?\s+([Yy]es|[Nn]o)\b|[.?!]\s+(Yes|No)\b/.exec(expected || "");
  return m ? ((m[1] || m[2]).toLowerCase() as "yes" | "no") : null;
}

/**
 * A bare "Yes" to a question with two halves ("Is 6x + 4 always even? Why?"): the first half is
 * taken and only "Why?" is asked. "WRONG" when the saved answer says the opposite; null when this
 * is not such a reply. Nothing is graded and no try is used until the rest is answered.
 */
export function yesNoFirst(s: LessonState, utterance: string, question: string, expected: string): LessonOutcome | "WRONG" | null {
  const word = saidYesNo(utterance);
  const parts = word && yesNoParts(question);
  if (!word || !parts) return null;
  const right = expectedYesNo(expected);
  if (right && right !== word) return "WRONG";
  const again = s.said?.question === question;
  const lead = again ? "Now tell me the rest:" : right ? "That's right." : "Okay.";
  const next = parts.next.replace(/\b(why) or why not\b/i, word === "yes" ? "$1" : "$1 not");
  return { state: { ...s, said: { question, word } }, say: isText(s) ? `${lead} **${next}**` : `${lead} ${next}`, showFigures: false };
}

/** The answer to grade: the "Yes" already given together with the reason given now. */
export function withSaid(s: LessonState, utterance: string, question: string): string {
  if (s.said?.question !== question || /^\W*(?:yes|yeah|yep|no|nope)\b/i.test(utterance)) return utterance;
  return `${s.said.word === "yes" ? "Yes" : "No"}. ${utterance}`;
}

/** Topic and step (from 0) where the student stopped in an earlier call or chat. */
export type LessonPlace = { topicIndex: number; topicTitle: string; step: number };

/** The place sent by the browser at session start; undefined unless it is well formed. */
export function parseLessonPlace(raw: unknown): LessonPlace | undefined {
  const p = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const ok = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 100;
  return ok(p.topicIndex) && ok(p.step) && typeof p.topicTitle === "string" && p.topicTitle
    ? { topicIndex: p.topicIndex, step: p.step, topicTitle: p.topicTitle.slice(0, 300) }
    : undefined;
}

/** "start topic 1 from the beginning" / "teach me topic 1 again": the kept place is not used. */
export function startsOver(utterance: string): boolean {
  return /\b(?:beginning|start(?:ing)? over|over again|again|restart|(?:from|at) (?:the )?(?:start|scratch|step (?:1|one)|first step))\b/i.test(utterance || "");
}

/** "continue" / "let's carry on" / "where did we stop?" with no lesson open. */
export function wantsToContinue(utterance: string): boolean {
  return /^\s*(?:(?:ok(?:ay)?|yes|yeah|please|so|hi|hello|let'?s|let us|can we|can you|i want to|we can)[\s,.!]+)*(?:continue|resume|carry on|keep going|go on)(?:\s+(?:please|now|the lesson|my lesson|our lesson|the class|from (?:there|where .{3,30})))?[\s.!?]*$|\bwhere (?:did )?(?:we|i) (?:left off|leave off|left|stop(?:ped)?)\b/i.test(utterance || "");
}

/**
 * The student gives an answer with no lesson open ("I want to give the answer for 1,2,3,4:
 * 1+2-3-4"). It must be checked, not taken as the name of a topic to teach.
 */
export function offersAnswer(utterance: string): boolean {
  const t = (utterance || "").trim();
  if (/\b(?:want|wanna|like|let me|can i|shall i|may i|will)\b.{0,20}\b(?:give|tell|say|change|correct|submit|share)\b.{0,25}\bans(?:wer)?s?\b/i.test(t)) return true;
  if (/^(?:so |ok(?:ay)? |the |here is |here'?s )*my ans(?:wer)?\b|^(?:the )?ans(?:wer)? (?:is|for|to)\b/i.test(t)) return true;
  // Only a sum: "1+2-3-4", "= -4". With a "?" it is a sum the student asks about.
  return !/[a-z?]/i.test(t) && /\d\s*[+\-−–*×÷/]\s*\d/.test(t);
}

/**
 * An answer to a question of a step already taught ("my answer for the expression 1,2,3,4:
 * 1+2-3-4" while step 7 is open): marked by code against that question, then back to the open one.
 * Null when it is no such expression.
 */
export function answeredEarlier(s: LessonState, utterance: string): LessonOutcome | null {
  if (s.phase !== "check") return null;
  const t = (utterance || "").replace(/[−–]/g, "-").replace(/\bplus\b/gi, "+").replace(/\b(?:minus|negative)\b/gi, "-");
  const expr = t.match(/-?\s*\d+(?:\s*[+-]\s*\d+)+/g)?.pop()?.replace(/\s+/g, "");
  if (!expr) return null;
  const open = activeCheck(s).question;
  if (isOpenAsk(open) || expr.match(/\d+/g)!.every((n) => open.includes(n))) return null; // it answers the open question
  for (let i = s.step - 1; i >= 0; i -= 1) {
    const check = s.plan.steps[i].check;
    const grade = check?.question ? gradeOpenAsk(check.question, expr) : null;
    if (!grade) continue;
    const value = (expr.match(/[+-]?\d+/g) || []).reduce((sum, n) => sum + Number(n), 0);
    const shown = expr.replace(/(?<=\d)([+-])/g, " $1 ");
    const say =
      grade === "CORRECT"
        ? `Yes, ${shown} is a right answer to the question in step ${i + 1}. It equals ${value}.`
        : `Not quite. Step ${i + 1} asked: ${check.question} One right answer is ${bare(check.answer)}.`;
    return { state: s, say: join(s, [say, resumePrompt(s)]), showFigures: false };
  }
  return null;
}

/** Carry on at the kept step of this topic; null when it does not fit this lesson. */
export function resumeAtPlace(s: LessonState, place: LessonPlace | null | undefined): LessonState | null {
  if (!place || place.topicIndex !== s.topicIndex || place.topicTitle !== s.topicTitle) return null;
  if (place.step < 1 || place.step >= s.plan.steps.length) return null;
  // The steps before it were done last time.
  return withAskFirstFlag({ ...s, step: place.step, phase: "check", attempts: 0, finished: Array.from({ length: place.step }, (_, i) => i) });
}

/** First words of a lesson: from the start, or from where the student stopped. */
export function openingOutcome(s: LessonState, place: LessonPlace | null | undefined, startStep?: number): LessonOutcome {
  if (startStep && startStep < s.plan.steps.length) return goToPart(s, startStep);
  const at = resumeAtPlace(s, place);
  if (!at) return { state: s, say: lessonIntro(s), showFigures: true };
  const lead = `Welcome back! You had reached step ${at.step + 1} of ${s.plan.steps.length}, so let's carry on from there. To start over, say "start topic ${s.topicIndex + 1} from the beginning".`;
  return { state: at, say: join(at, [lead, stepSpeech(at)]), showFigures: true };
}

/** The open lesson question once more; nothing is graded and no try is used. */
export function askAgain(s: LessonState): LessonOutcome {
  const q =
    s.phase === "exam" ? examQuestions(s)[s.exam]?.question || "" : s.phase === "explain_back" ? s.plan.explain_back.prompt : activeCheck(s).question;
  return { state: s, say: label(s, "Okay, here is the question:", "Your turn:", q), showFigures: false };
}

/** "I came back. Continue.": the question once more; the chapter tutor answered it itself and went on. */
export function isBack(utterance: string): boolean {
  return /^(?:(?:ok|okay|teacher|sir|madam|hi|hello|yes)[\s,.!]+)*i(?:'m| am| came| have come)?\s+back\b(?:\s+(?:now|again|teacher|sir|madam))?(?:[\s,.!]+(?:please|let'?s|we can|can we)?\s*(?:continue|start|go on|carry on|next))?[\s.!]*$/i.test(utterance.trim());
}

/** Lesson question to come back to after a side question. */
export function resumePrompt(s: LessonState): string {
  if (s.phase === "hook") return `Now, back to our topic. ${s.plan.hook}`;
  if (s.phase === "explain_back") return `Now, back to our lesson. ${s.plan.explain_back.prompt}`;
  if (s.phase === "exam") return `Now, back to the test question: ${examQuestions(s)[s.exam]?.question || ""}`;
  if (s.phase === "ready") return readyQuestion(s);
  if (s.phase === "check") {
    return `Now, back to our lesson question: ${activeCheck(s).question}`;
  }
  return "";
}

/** Answer key the grader uses for the current check question. */
export function currentCheck(s: LessonState): { question: string; expected: string } | null {
  if (s.phase !== "check" || s.askFirstPending) return null;
  const step = s.plan.steps[s.step];
  if (!step) return null;
  const c = activeCheck(s);
  return { question: c.question, expected: c.answer };
}

const OPENERS =
  /^(?:(?:hello|hi|hey|wait|hold on|one (?:second|sec|minute)|excuse me|sorry|but|and|so|ok(?:ay)?|yeah|yes|no|well|actually|um+|uh+|hmm+|sir|madam|ma'?am|teacher|before (?:that|this)|(?:i\s+)?(?:still\s+)?(?:i\s+)?(?:don'?t|do not|didn'?t|did not|can'?t|cannot)\s+(?:understand|understood|get|follow)(?:\s+(?:it|this|that))?(?=\s*[.,!?;]|\s+(?:can|could|will|would|please|what|why|how)\b))\b[\s,.:;!-]*)+/i;

/**
 * The message ends by asking something ("I said Rakesh only. Can we refer to Rakesh as he?").
 * Used after grading: a reply with no right point that ends in a question was not an attempt.
 */
export function endsWithQuestion(utterance: string): boolean {
  const last = (utterance || "").trim().match(/[^.!?]+\?\s*$/)?.[0];
  return !!last && looksLikeSideQuestion(last);
}

/** Names the lesson uses ("Rakesh", "Mussoorie"): capitalised in the middle of a sentence. */
function lessonNames(s: LessonState): string[] {
  const text = lessonText(s);
  return [...new Set([...text.matchAll(/[a-z,] ([A-Z][a-z]{5,})\b/g)].map((m) => m[1]))];
}

function lessonText(s: LessonState): string {
  const p = s.plan;
  return [
    ...p.steps.flatMap((st) => [st.explain, st.example, ...(st.key_points || [])]),
    ...(p.summary || []),
    ...(p.exam_questions || []).flatMap((q) => [q.question, ...q.answer_points]),
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Speech-to-text writes a story name as a sound-alike ("rakish" for Rakesh). A word the lesson
 * never uses, one vowel away from a lesson name, is that name.
 */
export function fixMisheardNames(utterance: string, s: LessonState): string {
  const names = lessonNames(s);
  if (!names.length) return utterance;
  const known = new Set(lessonText(s).toLowerCase().match(/[a-z]+/g) || []);
  return utterance.replace(/[A-Za-z]{6,}/g, (w) => {
    const l = w.toLowerCase();
    if (known.has(l)) return w;
    return names.find((n) => oneVowelApart(l, n.toLowerCase())) ?? w;
  });
}

function oneVowelApart(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const diff = [...a].flatMap((c, i) => (c === b[i] ? [] : [i]));
  return diff.length === 1 && /[aeiou]/.test(a[diff[0]]) && /[aeiou]/.test(b[diff[0]]);
}

/** A question rather than an answer ("why is Mumbai called ...?"): answered, then the lesson resumes. */
export function looksLikeSideQuestion(utterance: string): boolean {
  const raw = (utterance || "").trim();
  // "But before that, can we say ...?" / "Hello, hold on. Can we ...?": the question starts after the opener.
  const t = raw.replace(OPENERS, "") || raw;
  if (!t) return false;
  // "Is it good to say Rakesh every time?" asks how to answer; it is not a guess like "Is it 1875?".
  if (/^is\s+it\s+(?:good|okay|ok|fine|right|correct|wrong|allowed|necessary|compulsory|better|enough|possible)\s+(?:to|if|for)\b/i.test(t))
    return true;
  // "I don't understand what is cm": asks about one thing in the step.
  if (/^(?:but\s+|still\s+)?i\s+(?:still\s+)?(?:don'?t|do not|didn'?t|did not|can'?t|cannot)\s+(?:understand|get)\s+(?:what|why|how|where|which)\b/i.test(raw)) return true;
  // Lesson meta ("list all the 10 parts") is handled as a command, not a side question.
  if (lessonCommand(t) === "list_steps" || lessonCommand(t) === "roadmap" || lessonCommand(t) === "jump") return false;
  // "Is it 1875?" / "Was it iron ore?" is a guess at the answer, not a new question.
  if (/^\s*(?:is|was|are|were)\s+(?:it|that|they|the answer)\b/i.test(t)) return false;
  // "1+2+3+4+5=?" / "1 + 2 + 3 = ?" — student asking their own sum, not answering the check.
  if (/=\s*\?\s*$/.test(t) || /^\s*-?\d+(?:\.\d+)?(?:\s*[+\-−–*/×÷x]\s*-?\d+(?:\.\d+)?)+\s*\?\s*$/i.test(t))
    return true;
  if (/\?\s*$/.test(t) && /^\s*(?:what|why|how|when|where|who|which|can|could|is|are|does|do|did|will|would|should|tell me|explain|find|calculate|compute|solve)\b/i.test(t))
    return true;
  if (/^\s*(?:list(?:\s+all)?(?:\s+the)?\s+(?:steps|parts)|(?:show|what are)(?:\s+the)?\s+(?:steps|parts))\b/i.test(t))
    return false;
  return /^\s*(?:what does|what is the meaning of|what do you mean|what's the meaning|(?:can|could|will|would) you (?:please |kindly )?(?:explain|tell|say|describe)|please (?:explain|tell me)|explain (?:me |to me )?(?:in simple words )?(?:what|why|how|where)|i have a (?:doubt|question)|my doubt)\b/i.test(t);
}
