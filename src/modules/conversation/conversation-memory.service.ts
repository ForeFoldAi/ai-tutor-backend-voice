import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import type { LessonPlace, LessonState } from "../tutor/topic-lesson";
import type { ReplyMode } from "../tutor/reply-mode";
import { createRedisClient } from "../../common/redis-client";
import { config } from "../../config";
import { ChatTurn, FastApiTutorState, RagRelatedImage, SessionScope, TutorSnapshot, VoiceState } from "../tutor/interfaces";
import { defaultSnapshot } from "../tutor/tutor-state.service";

/** Ask AI Tutor modes — when set, Nest routes turns to student_assistant (not chapter RAG). */
export type AssistantAgentMode = "free" | "ask" | "practice" | "explain";

export type VoiceSession = {
  id: string;
  conversationId: string;
  studentId: string;
  accessToken: string;
  scope: SessionScope;
  /** When set, voice is transport-only for Ask AI Tutor. */
  agentMode?: AssistantAgentMode;
  state: VoiceState;
  tutor: TutorSnapshot;
  recentMessages: ChatTurn[];
  summary: string;
  /**
   * Every student utterance this session, oldest first (the opening ones are never
   * dropped). Lets the tutor answer "what was my first question?" after the turn
   * itself has left recentMessages.
   */
  studentLog?: string[];
  currentTopic: string;
  startedAt: number;
  /** FastAPI voice tutor state machine */
  tutorState: FastApiTutorState;
  explainedPoints: string[];
  affectTrajectory: string[];
  quizAttempts: number;
  lastQuizQuestion: string;
  lastFillerPhrase: string;
  /** Textbook figures shown this session — the only figures a quiz question may point at. */
  figures: RagRelatedImage[];
  /** Student asked for shorter answers; holds for the rest of the session. */
  prefersShort?: boolean;
  /** Unsure transcript read back to the student ("Did you say 15?"), waiting for yes / no. */
  pendingConfirm?: { text: string; kind: "answer" | "question" };
  /** Speaking-rate change in percent the student asked for ("slower" → -15). */
  speechRateOffset?: number;
  /** Topic being taught step by step from its lesson plan (topic-lesson.ts). */
  lesson?: LessonState & { paused?: boolean };
  /** Topic the student picked whose lesson is still being built; picked up again after a reconnect. */
  pendingLesson?: { topicIndex: number; topicTitle: string };
  /** Where the student stopped in this chapter in an earlier call or chat; dropped once used. */
  lessonPlace?: LessonPlace;
  /**
   * The student's Normal reply / Topic lesson toggle. "normal" never teaches a lesson;
   * "lesson" teaches the topic any question is about. Unset = guess from the wording.
   */
  replyMode?: ReplyMode;
  /** Card tutor: the card the child is on and what they have shown they know. Written by FastAPI only. */
  cards?: Record<string, unknown>;
};

const key = (id: string) => `voice:rtc:${id}`;
/** Hard cap only; ConversationSummaryService folds down to 12 well before this. */
const WINDOW = 24;
const LOG_HEAD = 5;
const LOG_MAX = 60;

/** Append a student utterance, keeping the first LOG_HEAD forever and the newest after that. */
export function appendStudentLog(log: string[] | undefined, utterance: string): string[] {
  const text = (utterance || "").trim();
  const out = [...(log || [])];
  if (!text) return out;
  out.push(text.slice(0, 300));
  if (out.length <= LOG_MAX) return out;
  return [...out.slice(0, LOG_HEAD), ...out.slice(-(LOG_MAX - LOG_HEAD))];
}
const MAX_REDIS_FAILURES = 3;

@Injectable()
export class ConversationMemoryService implements OnModuleDestroy {
  private readonly log = new Logger(ConversationMemoryService.name);
  private redis = createRedisClient("ConversationMemory");
  private redisFailures = 0;
  private readonly mem = new Map<string, VoiceSession>();

  async onModuleDestroy(): Promise<void> {
    await this.redis?.client.quit();
  }

  private disableRedis(reason: string): void {
    this.redis?.disable(reason);
    this.redis = null;
  }

  async save(session: VoiceSession): Promise<void> {
    session.recentMessages = session.recentMessages.slice(-WINDOW);
    this.mem.set(session.id, session);
    const r = this.redis;
    if (!r) return;
    void r.client
      .set(key(session.id), JSON.stringify(session), "EX", config.sessionTtlSec)
      .then(() => {
        this.redisFailures = 0;
      })
      .catch((err) => {
        this.redisFailures += 1;
        if (this.redisFailures >= MAX_REDIS_FAILURES) {
          this.disableRedis(String(err));
          return;
        }
        this.log.debug(`redis save skip (${this.redisFailures}/${MAX_REDIS_FAILURES}): ${err}`);
      });
  }

  async get(id: string): Promise<VoiceSession | null> {
    const hit = this.mem.get(id);
    if (hit) return hit;
    const r = this.redis;
    if (!r) return null;
    try {
      const raw = await r.client.get(key(id));
      if (!raw) return null;
      const session = JSON.parse(raw) as VoiceSession;
      session.tutorState = session.tutorState ?? "TEACHING";
      session.explainedPoints = session.explainedPoints ?? [];
      session.affectTrajectory = session.affectTrajectory ?? [];
      session.quizAttempts = session.quizAttempts ?? 0;
      session.lastQuizQuestion = session.lastQuizQuestion ?? "";
      session.lastFillerPhrase = session.lastFillerPhrase ?? "";
      session.figures = session.figures ?? [];
      session.tutor.quiz = session.tutor.quiz ?? [];
      // agentMode may be absent on older Redis snapshots — leave undefined
      this.mem.set(id, session);
      this.redisFailures = 0;
      return session;
    } catch (err) {
      this.redisFailures += 1;
      if (this.redisFailures >= MAX_REDIS_FAILURES) this.disableRedis(String(err));
      return null;
    }
  }

  /** Forget the in-process copy; Redis still has it. Without Redis this is the only copy, so keep it. */
  evict(id: string): void {
    if (this.redis) this.mem.delete(id);
  }

  async drop(id: string): Promise<void> {
    this.mem.delete(id);
    try {
      await this.redis?.client.del(key(id));
    } catch {
      /* ignore */
    }
  }

  create(partial: Omit<VoiceSession, "tutor" | "recentMessages" | "summary" | "state" | "currentTopic" | "startedAt" | "tutorState" | "explainedPoints" | "affectTrajectory" | "quizAttempts" | "lastQuizQuestion" | "lastFillerPhrase" | "figures"> & Partial<VoiceSession>): VoiceSession {
    return {
      tutor: defaultSnapshot(),
      recentMessages: [],
      summary: "",
      state: "IDLE",
      currentTopic: "",
      startedAt: Date.now(),
      tutorState: "TEACHING",
      explainedPoints: [],
      affectTrajectory: [],
      quizAttempts: 0,
      lastQuizQuestion: "",
      lastFillerPhrase: "",
      figures: [],
      ...partial,
    };
  }
}
