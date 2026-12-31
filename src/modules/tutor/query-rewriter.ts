import type { ChatTurn } from "./interfaces";

const FOLLOWUP = /^(why|how|what about|and|who)\b/i;
const DEIXIS = /\b(it|they|them|this|that|those|these)\b/i;
const SIMPLIFY = /\b(simpler|simply|easier|too hard|don'?t understand|explain that)\b/i;
/**
 * Asking FOR an example, not any sentence with the word in it: "Who is the main character in
 * A Concrete Example?" (an English poem) was answered as "give me an example" (live test 2026-12-21).
 */
const EXAMPLE =
  /\b(?:give|show|tell|share|need|want|use|using|with|another|more|some|any)\s+(?:me\s+|us\s+)?(?:an?\s+|some\s+|another\s+|more\s+|one\s+more\s+)?(?:(?:real[\s-]?life|daily[\s-]?life|everyday|simple|easy|good|small|quick|different)\s+)?examples?\b|\b(?:an|one)\s+examples?\s*(?:please)?[?.!]*$|^\s*(?:for\s+)?(?:example|instance)s?\s*(?:please)?[?.!]*$|\bexamples?\s+(?:of|please|for)\b|\bfor\s+instance\b|\bexplain\s+with\s+(?:an?\s+)?examples?\b/i;
const ASK_ME =
  /\b(?:ask me|quiz(?:\s+me)?|test me|take a test|give me a test|tricky questions?|(?:frame|make|create|give|set|ask)\s+(?:me\s+)?(?:some|a few|\d+)?\s*(?:simple|easy|tricky|tough|hard|quick|short\s+)*(?:questions?|puzzles?|riddles?)|(?:frame|make|create)\s+some)\b/i;

export function lastUserQuestion(history: ChatTurn[]): string {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === "user") return history[i].content.trim();
  }
  return "";
}

export function topicFromQuestion(q: string): string {
  const m = q.match(/\b(?:what is|what's|whats|explain|define)\s+(.+?)\??$/i);
  if (m) return m[1].replace(/^(a|an|the)\s+/i, "").trim();
  return q.replace(/\?+$/, "").trim();
}

/** Deterministic rewrite. LLM fallback is optional in QueryRewriterService. */
export function rewriteRetrievalQuery(current: string, history: ChatTurn[]): string {
  const q = current.trim();
  if (!q) return q;
  const prev = lastUserQuestion(history.filter((t) => t.content !== q));
  if (!prev) return q;
  const topic = topicFromQuestion(prev);
  if (!topic || topic.toLowerCase() === q.toLowerCase()) return q;
  if (DEIXIS.test(q) || FOLLOWUP.test(q)) {
    return q
      .replace(/\bit\b/gi, topic)
      .replace(/\bthis\b/gi, topic)
      .replace(/\bthat\b/gi, topic)
      .replace(/\bthey\b/gi, topic)
      .replace(/\bthem\b/gi, topic);
  }
  return q;
}

const CHAPTER_DEIXIS = /\b(?:this|the|that)\s+(?:chapter|unit|lesson|topic)\b/i;
/** Words that carry no retrievable topic — what's left after these is the real subject. */
const REQUEST_FILLER =
  /\b(?:can|could|would|you|please|me|my|about|explain|explaining|tell|telling|describe|discuss|summari\w*|give|teach|start|begin|go|through|want|need|know|learn|understand|whole|entire|full|briefly|brief|short|quick|little|bit|some|thing|things|what|which|who|is|are|was|were|it|its|this|that|the|a|an|of|on|in|for|to|and|or|i|we|us|chapter|unit|lesson|topic|do|does|did|have|has|had|will|shall|let|s|t)\b/gi;

/**
 * Strip the invisible control characters that PDF extraction leaves in chapter
 * titles (Class 8 English Unit 1 is stored as "Unit 1 - Wit and Wisdom\b"), plus
 * the leading unit/chapter numbering, which is pure ordinal noise in a search
 * query. Mirrors clean_display_label() on the FastAPI side.
 */
export function cleanChapterName(name: string): string {
  return (name || "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F\u00AD\u200B-\u200F\uFEFF]/g, "")
    .replace(/^\s*(?:unit|chapter|ch\.?|lesson)\s*\d+\s*[-–—:.]?\s*/i, "")
    .trim();
}

/**
 * Is the student asking for the chapter as a whole, with no topic of their own?
 * ("Can you explain me about this chapter?", "Summarise the unit.")
 */
export function isChapterOverviewRequest(q: string): boolean {
  if (!CHAPTER_DEIXIS.test(q)) return false;
  const rest = q
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(REQUEST_FILLER, " ")
    .trim();
  return rest.split(/\s+/).filter(Boolean).length === 0;
}

/**
 * Anchor a chapter-level question to the chapter's actual title.
 *
 * "Can you explain me about this chapter?" contains no topical terms at all, so
 * the vector search has nothing to match on and returns whatever is nearest to
 * generic instructional phrasing — which in a textbook is the exercises
 * ("Answer the following questions", "Fill in the blanks"). The tutor then has
 * no real content to ground on and fills the gap from the model's own
 * knowledge, inventing details that are not in the book.
 *
 * The chapter title is already in the session scope; this puts it into the query.
 */
export function groundChapterQuery(current: string, chapterName: string): string {
  const q = current.trim();
  const name = cleanChapterName(chapterName);
  if (!name || !q) return q;
  if (isChapterOverviewRequest(q)) {
    return `${name}: overview, main themes and key ideas`;
  }
  if (CHAPTER_DEIXIS.test(q)) return q.replace(CHAPTER_DEIXIS, name);
  return q;
}

const COUNT_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  a: 1, an: 1, single: 1, couple: 2, few: 3, some: 2,
};
const QUIZ_COUNT =
  /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|a|an|single|couple|few|some)\s+(?:of\s+)?(?:(?:quick|short|simple|small|more|tricky|tough|hard|mcq|multiple[\s-]choice)\s+)*(?:questions?|qs|mcqs?|puzzles?|riddles?)\b/i;

/** How many questions the student asked for ("ask me 5 questions"), clamped to 1-10; null when unstated. */
export function quizCount(q: string): number | null {
  const m = (q || "").match(QUIZ_COUNT);
  if (!m) return null;
  const tok = m[1].toLowerCase();
  const n = /^\d+$/.test(tok) ? Number(tok) : COUNT_WORDS[tok];
  if (!n) return null;
  return Math.min(10, Math.max(1, n));
}

export function followupIntent(q: string): "simplify" | "example" | "quiz" | "normal" {
  if (SIMPLIFY.test(q)) return "simplify";
  if (EXAMPLE.test(q)) return "example";
  if (ASK_ME.test(q)) return "quiz";
  return "normal";
}

const RECALL_VERB =
  /\b(ask(?:ed)?|say|said|tell|told|talk(?:ed|ing)?|discuss(?:ed|ing)?|mention(?:ed)?|cover(?:ed)?)\b/i;
const RECALL_REF = /\b(before|earlier|previous(?:ly)?|last|just now|so far|again)\b/i;
/**
 * "first / at the start" only count with a past-tense conversation verb: "what was the
 * first question I asked" is recall, "can you tell me the first step" is a lesson ask.
 */
const RECALL_FIRST =
  /\b(first|earliest|beginning|start(?:ed)?|initially|originally)\b.*\b(i|we|you)\s+(?:just\s+)?(asked|said|told|mentioned|discussed|talked)\b|\b(i|we|you)\s+(asked|said|told|mentioned|discussed|talked)\b.*\b(first|earliest|beginning|start(?:ed)?|initially|originally)\b/i;
const RECALL_WHO = /\b(i|we|you|my|our)\b/i;
/** Explicit meta forms that omit a classic recall verb ("ask/said/…"). */
const RECALL_META =
  /\b(?:(?:what|which)\s+(?:was|is|were|are)\s+(?:my|the)\s+last\s+question\b|(?:my|the)\s+last\s+question\b|what\s+did\s+i\s+(?:just\s+)?ask\b|repeat\s+(?:my\s+)?(?:last\s+)?question\b|can\s+you\s+repeat\s+my\b)/i;

/**
 * Is the student asking about the conversation itself rather than the chapter?
 * ("What question did I ask before?", "What were we discussing?", "Repeat that.")
 *
 * These must not reach the retrieval path: the rewriter's job is to turn any
 * utterance into a standalone textbook query, so it happily rewrites "what did
 * I ask you before" into a search for chapter content and the student gets a
 * lesson instead of an answer.
 *
 * Conservative: verb+ref+who, or an explicit meta phrase. A miss falls through
 * to retrieval; a false positive would hijack a textbook question like
 * "What did Tenali Rama say?".
 */
/**
 * The student probing the tutor's memory of this chat ("do you remember what I asked?",
 * "you don't have access to our previous conversation"). Must name the conversation
 * or something said in it, so "Do you remember the formula?" stays a chapter question.
 */
const RECALL_MEMORY =
  /\b(remember|recall|forg[eo]t|memory|access to|record of)\b.*\b(conversation|chat|discussion|session|what (?:i|we|you) (?:asked|said|told|discussed|talked)|my (?:first |last |previous )?questions?|(?:i|we) (?:asked|said|discussed|talked))\b/i;

/** "Before that, can we say Rakesh every time?" asks how to word an answer, not what was said. */
const WORDING_ASK = /\b(?:can|could|should|may|shall|must)\s+(?:i|we)\s+(?:also\s+|just\s+|always\s+)?(?:say|mention|tell|talk)\b/i;

export function isRecallQuestion(q: string): boolean {
  const s = q.trim();
  if (!s) return false;
  // "Repeat the chapter concept" wants it taught again, not a report on what was said.
  if (/^repeat\b.*\b(?:concepts?|chapters?|topics?|lessons?)\b/i.test(s)) return false;
  if (/^(repeat|say that again)\b/i.test(s)) return true;
  if (RECALL_META.test(s)) return true;
  if (RECALL_MEMORY.test(s)) return true;
  if (RECALL_FIRST.test(s)) return true;
  if (WORDING_ASK.test(s)) return false;
  return RECALL_VERB.test(s) && RECALL_REF.test(s) && RECALL_WHO.test(s);
}
