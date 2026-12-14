import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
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
};

const key = (id: string) => `voice:rtc:${id}`;
const WINDOW = 14;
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
