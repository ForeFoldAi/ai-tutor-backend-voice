import { Injectable } from "@nestjs/common";
import { ChatTurn } from "../tutor/interfaces";
import { LlmClient } from "../llm/llm.client";

/** Turns kept verbatim after a fold. */
export const RECENT_WINDOW = 12;
/** Fold only once the window has grown this far: one LLM call every ~4 turns, not every turn. */
export const FOLD_AT = 18;
const SUMMARY_MAX_CHARS = 1200;

export type FoldResult = { summary: string; recent: ChatTurn[] };

/** Deterministic fold when the LLM is unavailable — never silently drop turns. */
export function plainFold(existing: string, evicted: ChatTurn[]): string {
  const lines = evicted
    .filter((t) => t.role === "user")
    .map((t) => `Student said: ${t.content.slice(0, 120)}`);
  const merged = [existing.trim(), ...lines].filter(Boolean).join(" ");
  // Keep the head (session start) and the tail (most recent) when trimming.
  if (merged.length <= SUMMARY_MAX_CHARS) return merged;
  const head = merged.slice(0, 400);
  const tail = merged.slice(-(SUMMARY_MAX_CHARS - 405));
  return `${head} ... ${tail}`;
}

@Injectable()
export class ConversationSummaryService {
  constructor(private readonly llm: LlmClient) {}

  /**
   * Moves turns that are leaving the verbatim window into the running summary.
   *
   * Only the evicted turns are summarized, and the old summary is extended rather
   * than re-compressed into two sentences every turn — that re-compression is what
   * lost "what was my first question?" after a few exchanges.
   */
  async fold(messages: ChatTurn[], existing: string): Promise<FoldResult> {
    if (messages.length <= FOLD_AT) return { summary: existing, recent: messages };
    const evicted = messages.slice(0, -RECENT_WINDOW);
    const recent = messages.slice(-RECENT_WINDOW);
    try {
      const out = await this.llm.complete(
        [
          {
            role: "system",
            content:
              "You keep the running notes of a live tutoring session. Update the notes with the new turns. " +
              "Keep everything already in the notes (especially how the session started and the student's " +
              "first question), then add: what the student asked or answered, whether each answer was right, " +
              "and what was taught. Facts only, in order, at most 6 short sentences.",
          },
          {
            role: "user",
            content:
              `Notes so far:\n${existing || "(none)"}\n\nNew turns:\n` +
              evicted.map((m) => `${m.role === "user" ? "Student" : "Tutor"}: ${m.content}`).join("\n"),
          },
        ],
        220,
      );
      const summary = (out || "").trim();
      return { summary: summary ? summary.slice(0, SUMMARY_MAX_CHARS) : plainFold(existing, evicted), recent };
    } catch {
      return { summary: plainFold(existing, evicted), recent };
    }
  }
}
