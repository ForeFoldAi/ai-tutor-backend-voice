import { Injectable, Logger } from "@nestjs/common";
import { LlmClient } from "../llm/llm.client";
import { ChatTurn } from "./interfaces";

/**
 * Answers questions about the conversation itself from the session transcript,
 * instead of retrieving from the textbook. The history is already kept in
 * ConversationMemoryService — nothing was reading it back to the student.
 */
@Injectable()
export class RecallService {
  private readonly log = new Logger(RecallService.name);

  constructor(private readonly llm: LlmClient) {}

  async answer(question: string, history: ChatTurn[], summary = "", studentLog: string[] = []): Promise<string> {
    const recent = history.slice(-14);
    if (recent.length === 0 && studentLog.length === 0) {
      return "We just started, so we haven't covered anything yet. What would you like to learn?";
    }
    const transcript = recent
      .map((t) => `${t.role === "user" ? "Student" : "Tutor"}: ${t.content}`)
      .join("\n");
    try {
      const out = await this.llm.complete(
        [
          {
            role: "system",
            content:
              "You are a tutor being asked about the conversation you are having, not about the textbook. " +
              "Answer only from the transcript. Be brief and spoken-friendly (one or two sentences). " +
              "When quoting what the student asked, quote it back closely. " +
              "'First question' means the earliest real question in the numbered list, not a greeting. " +
              "Never say you cannot remember or have no record of this conversation. " +
              "If the transcript does not contain the answer, say so plainly. " +
              // Read out to a student, "The student asked… not in the transcript" sounded like a report.
              "You are talking to the student: say 'you' and 'I', never 'the student', and never mention a transcript.",
          },
          {
            role: "user",
            content:
              (summary ? `Earlier summary: ${summary}\n\n` : "") +
              (studentLog.length
                ? `Everything the student has said this session, oldest first:\n${studentLog
                    .map((q, i) => `${i + 1}. ${q}`)
                    .join("\n")}\n\n`
                : "") +
              `Transcript:\n${transcript}\n\nStudent now asks: ${question}`,
          },
        ],
        120,
      );
      if (out) return out;
    } catch (err) {
      this.log.warn(`recall llm failed: ${err}`);
    }
    // Deterministic fallback covers the common case without the LLM.
    return recallFallback(question, recent, studentLog);
  }
}

const GREETING = /^(hi|hello|hey|good (morning|afternoon|evening)|ok(ay)?|yes|no|yeah|sure)\b[\s.!?]*$/i;

/** No-LLM answer for the common recall asks: first question, last question. */
export function recallFallback(question: string, recent: ChatTurn[], studentLog: string[] = []): string {
  const said = studentLog.length
    ? studentLog
    : recent.filter((t) => t.role === "user").map((t) => t.content);
  if (/\b(first|earliest|beginning|start(ed)?)\b/i.test(question)) {
    const first = said.find((q) => !GREETING.test(q.trim())) || said[0];
    if (first) return `Your first question was: "${first}"`;
  }
  const last = said[said.length - 1];
  return last ? `You asked: "${last}"` : "We just started, so you haven't asked anything yet.";
}
