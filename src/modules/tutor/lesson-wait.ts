/**
 * A picked topic whose lesson is still being built: what the screen shows and what the tutor says.
 * The build runs in the background (voice.service.ts), so the student can keep talking meanwhile.
 */
import { studentWords } from "./topic-lesson";

export type LessonBuildStatus = "building" | "waiting" | "failed" | "ready";

/** Voice server lesson_progress event. */
export type LessonBuildCard = {
  topicIndex: number;
  topicTitle: string;
  status: LessonBuildStatus;
  /** Real stage of the build, 0-99. */
  percent: number;
  /** "Writing the lesson steps" */
  stage: string;
  /** waiting: seconds until the next try. */
  retryInSec?: number;
  /** Topics of this chapter that open at once. */
  readyTopics: { topicIndex: number; topicTitle: string }[];
};

/** How long a turn waits for the lesson before saying "I'm preparing it" (a saved one takes ~2 s). */
export const LESSON_GRACE_MS = 6000;

/** "in about 10 minutes", "in less than a minute" */
export function aboutTime(sec: number): string {
  if (sec < 50) return "in less than a minute";
  const min = Math.max(1, Math.round(sec / 60));
  return `in about ${min} minute${min === 1 ? "" : "s"}`;
}

const bare = (title: string): string => title.replace(/[?.!]+$/, "");

function meanwhile(card: LessonBuildCard): string {
  const other = card.readyTopics.find((t) => t.topicIndex !== card.topicIndex);
  return other
    ? `Topic ${other.topicIndex + 1}, ${bare(other.topicTitle)}, is ready now. Just say "start topic ${other.topicIndex + 1}".`
    : "You can ask me any question while you wait.";
}

/** Said once, when the student has picked a topic that is not ready. */
export function lessonWaitSpeech(card: LessonBuildCard): string {
  if (card.status === "failed") {
    return `Sorry, I couldn't get this lesson ready. Please say "start topic ${card.topicIndex + 1}" to try again. ${meanwhile(card)}`;
  }
  if (card.status === "waiting") {
    return `This lesson isn't ready yet, because our AI helper is very busy. I'll try again ${aboutTime(card.retryInSec ?? 60)}, and start it by myself when it's ready. ${meanwhile(card)}`;
  }
  return `I'm preparing this lesson now. You can see the progress on your screen, and I'll start as soon as it's ready. ${meanwhile(card)}`;
}

/** Answer to "okay", "how long?", "why, what is the reason?" while waiting. */
export function lessonStatusSpeech(card: LessonBuildCard): string {
  const topic = `Topic ${card.topicIndex + 1}`;
  if (card.status === "waiting") {
    return `${topic} isn't ready yet, because our AI helper is very busy. I'll try again ${aboutTime(card.retryInSec ?? 60)} and start it by myself. ${meanwhile(card)}`;
  }
  return `${topic} is about ${card.percent} percent ready. I'll start it as soon as it's done.`;
}

const WAIT_REMARK =
  /^(?:(?:ok(?:ay)?|yes|yeah|yep|sure|fine|alright|hello|hi|hey|hmm+|um+|so|and|then|well|please|now)[\s,.!?]*)+$|\bwhat(?:'?s| is)? (?:going on|happening|happened|the (?:reason|status))\b|\b(?:how (?:long|much (?:time|longer|more))|(?:is|are) (?:it|you|topic \w+|(?:the|my) lesson) ready|not ready|(?:the|what) reason|still (?:waiting|loading|preparing)|are you there|what are you doing)\b|^why(?: not)?[\s.!?]*$/i;

/** A remark about the wait itself, not a question about the subject. */
export function isWaitingRemark(utterance: string): boolean {
  const t = (utterance || "").trim();
  return !!t && t.split(/\s+/).length <= 9 && WAIT_REMARK.test(t);
}

/**
 * "list the topics" / "which topics are left": the chat answers with the chapter's topic list.
 * Mirrors TOPICS_LIST_RE in the frontend's lib/text-lesson.ts. Without it, lesson mode matched
 * "Can you list out the topics?" to topic 1 by its words.
 */
const TOPICS_LIST_RE = new RegExp(
  [
    String.raw`\b(?:list|name|give|show|tell|display|mention|enumerate|write)\s+(?:out\s+|down\s+)?(?:me\s+)?(?:out\s+)?(?:all\s+)?(?:of\s+)?(?:the\s+|this\s+chapter'?s?\s+|chapter\s+)?(?:main\s+|important\s+|key\s+)?(?:topics?|sub-?\s?topics?)\b(?!\s*(?:no\.?|number)?\s*(?:\d|one\b|two\b|three\b|four\b|five\b|six\b|seven\b|eight\b|nine\b|ten\b))`,
    String.raw`\bwhat\s+topics?\s+(?:are\s+)?(?:present|covered|there|included|in|left|remaining)\b`,
    String.raw`\btopics?\s+(?:in|of|from|covered\s+in)\s+(?:(?:this|the|current)\s+)?chapter\b`,
    String.raw`\b(?:topics?|sub-?topics?)\s+list\b|\blist\s+of\s+(?:all\s+)?(?:the\s+)?(?:topics?|sub-?topics?)\b`,
    String.raw`^\s*(?:all\s+)?(?:the\s+)?(?:topics?|sub-?topics?)\s*\??\s*$`,
    String.raw`\bwhich\s+topics?\s+(?:are\s+)?(?:there|in|covered|left|remaining)\b`,
    String.raw`\btable\s+of\s+contents\b|\bchapter\s+contents?\b`,
    String.raw`\bwhat\s+(?:is|are)\s+(?:the\s+)?(?:main\s+)?topics?\b(?!\s+of\s+(?:the|this)\s+(?!chapter))`,
    String.raw`\bwhat\s+all\s+(?:the\s+)?topics?\b|\bwhat\s+topics?\s+(?:do|does|will|can)\b`,
    String.raw`\b(?:say|read)\s+(?:out\s+)?(?:me\s+)?(?:all\s+)?(?:the\s+)?topics\b|^\s*(?:all\s+)?(?:the\s+)?topics?\s+please\b`,
    String.raw`\btopics?\s+(?:are\s+)?(?:left|remaining)\b|\bremaining\s+topics?\b|\bhow\s+many\s+topics?\b`,
  ].join("|"),
  "i",
);

export function isTopicsListRequest(utterance: string): boolean {
  return TOPICS_LIST_RE.test(studentWords(utterance).trim());
}
