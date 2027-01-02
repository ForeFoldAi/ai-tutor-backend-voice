import { Injectable, Logger } from "@nestjs/common";
import { config } from "../../config";
import { SentenceStream } from "../../audio/sentences";
import { ChatTurn, NestFollowupIntent, RagRelatedImage, RagVoiceMeta, SessionScope } from "../tutor/interfaces";
import type { TeachAgain, TopicLessonPayload } from "../tutor/topic-lesson";

export type RagResult = {
  answer: string;
  retrievedIds: string[];
  pages: number[];
  images: RagRelatedImage[];
  ms: number;
  voiceMeta?: RagVoiceMeta;
  /** Grounded interactive math panel from FastAPI finalize (voice_live_teaching). */
  mathLesson?: Record<string, unknown>;
  /** Grounded interactive science lab from FastAPI finalize. */
  scienceExperiment?: Record<string, unknown>;
  /** Prose without fences, paired with the latest panel event. */
  panelCleanAnswer?: string;
};

/** say: small talk, answered here. wait: not finished. look: the full tutor answers. */
/** say / wait: speak `say`. look: the textbook tutor answers, then `resume` is asked. off: no cards here. */
export type CardTurn = {
  kind: "say" | "wait" | "look" | "off"; say: string; resume: string; move: string;
  show: Record<string, unknown> | null; state: Record<string, unknown> | null;
};
export type FrontTurn = { kind: "say" | "wait" | "look"; say: string };

export type RagAskOptions = {
  token: string;
  query: string;
  scope: SessionScope;
  history: ChatTurn[];
  /** Older-turn notes + the student's questions (FastAPI ConversationMemory dict). */
  conversationMemory?: { conversation_summary: string; student_questions: string[]; turn_count: number };
  signal?: AbortSignal;
  tutorState?: string;
  explainedPoints?: string[];
  quizPending?: boolean;
  quizQuestion?: string;
  quizAttempts?: number;
  nestIntent?: NestFollowupIntent;
  /** closing | ack | intro — FastAPI skips chapter RAG; LLM still replies. */
  dialogueAct?: string;
  fillerPhrasePlayed?: string;
  affectTrajectory?: string[];
  /** Ephemeral student upload ids from POST /auth/tutor/images */
  imageIds?: string[];
  /** Student asked for shorter answers earlier in the session. */
  prefersShort?: boolean;
  /** Adaptive level for the next check question (Phase 4 #20). */
  difficulty?: number;
  correctStreak?: number;
  wrongStreak?: number;
  /** Active topic-lesson plan so a side question stays on this topic. */
  lessonContext?: string;
};

export type AssistantAskOptions = {
  token: string;
  query: string;
  agentMode: string;
  history: ChatTurn[];
  signal?: AbortSignal;
  imageIds?: string[];
};

/** FastAPI refused: 401 the login ran out, 403 the chapter is not one of this student's. */
export class RagAuthError extends Error {
  constructor(readonly status = 401) {
    super("rag auth");
    this.name = "RagAuthError";
  }
}

export type RagStreamHandlers = {
  /** Fired per speakable chunk while the model is still generating. */
  onSentence?: (sentence: string) => void;
  /**
   * Fired when FastAPI post-processes and replaces the answer it already
   * streamed. Anything emitted through onSentence before this is stale.
   */
  onReplace?: (clean: string) => void;
  /** Cumulative textbook figures for this turn (fires again only when new ones arrive). */
  onRelatedImages?: (images: RagRelatedImage[]) => void;
  /** Interactive math exploration panel (catalog / pass-2 finalize). */
  onMathLesson?: (lesson: Record<string, unknown>, cleanAnswer: string) => void;
  /** Interactive science lab panel (catalog / pass-2 finalize). */
  onScienceExperiment?: (experiment: Record<string, unknown>, cleanAnswer: string) => void;
};

/** Same collection key FastAPI builds in POST /auth/chat */
export function collectionName(board: string, classLevel: string, subject: string): string {
  return `${board}_${classLevel}_${subject}`.replace(/ /g, "_");
}

type LessonReply = TopicLessonPayload & {
  progress?: { status?: string; retry_in?: number };
  ready_topics?: { topic_index: number; topic_title: string }[];
};

export type LessonBuildResult = {
  lesson: TopicLessonPayload | null;
  /** The AI is busy: seconds until a new try can work. Unset = the build failed. */
  retryInSec?: number;
  readyTopics: { topicIndex: number; topicTitle: string }[];
};

type NdjsonEvent = {
  type?: string;
  content?: string;
  images?: RagRelatedImage[];
  lesson?: Record<string, unknown>;
  experiment?: Record<string, unknown>;
  clean_answer?: string;
  tutor_state?: string;
  explained_points?: string[];
  affect_summary?: string;
  affect_hint?: string;
  affect_primary?: string;
  affect_trajectory?: string[];
  quiz_expected?: string;
  timing?: Record<string, number>;
};

function asPanelObject(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  return raw as Record<string, unknown>;
}

function normalizeRelatedImages(raw: unknown): RagRelatedImage[] {
  if (!Array.isArray(raw)) return [];
  const out: RagRelatedImage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const url = String(row.url || "").trim();
    if (!url) continue;
    out.push({
      url,
      caption: row.caption != null ? String(row.caption) : null,
      page: typeof row.page === "number" ? row.page : row.page != null ? Number(row.page) : null,
      textbook_upload_id: row.textbook_upload_id != null ? String(row.textbook_upload_id) : undefined,
      relevance: typeof row.relevance === "number" ? row.relevance : undefined,
      subtopic: row.subtopic != null ? String(row.subtopic) : null,
      title: row.title != null ? String(row.title) : null,
      figure_number: row.figure_number != null ? String(row.figure_number) : null,
      file_name: row.file_name != null ? String(row.file_name) : null,
      content_kind: row.content_kind != null ? String(row.content_kind) : null,
    });
  }
  return out;
}

/** Later batches add figures; they never drop ones already shown. De-duplicated by URL. */
export function mergeImages(prev: RagRelatedImage[], batch: RagRelatedImage[]): RagRelatedImage[] {
  const seen = new Set(prev.map((i) => i.url));
  return [...prev, ...batch.filter((i) => !seen.has(i.url) && seen.add(i.url))];
}

@Injectable()
export class RagClient {
  private readonly log = new Logger(RagClient.name);

  /** The front tutor's decision; every failure is "look", so the full tutor answers. */
  async front(opts: { token: string; query: string; scope: SessionScope; history: ChatTurn[]; signal?: AbortSignal }): Promise<FrontTurn> {
    const timeout = AbortSignal.timeout(config.frontTimeoutMs);
    try {
      const res = await fetch(`${config.tutorApiUrl}/auth/voice-front`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(config.voiceInternalToken ? { "X-Voice-Token": config.voiceInternalToken } : { Authorization: `Bearer ${opts.token}` }),
        },
        body: JSON.stringify({
          query: opts.query,
          history: opts.history.slice(-4).map(({ role, content }) => ({ role, content })),
          class_level: opts.scope.classLevel,
          subject: opts.scope.subject,
          chapter: opts.scope.chapter || opts.scope.chapterNames[0] || "",
        }),
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`http ${res.status}`);
      }
      const out = (await res.json()) as FrontTurn;
      if (out.kind === "wait" || (out.kind === "say" && out.say)) return out;
    } catch (err) {
      if (!opts.signal?.aborted) this.log.warn(`front tutor: ${err}`);
    }
    return { kind: "look", say: "" };
  }

  /** One turn of the card tutor; on a failure the textbook tutor answers and the child keeps their place. */
  async cards(opts: {
    token: string; query: string; scope: SessionScope; history: ChatTurn[]; state?: Record<string, unknown>; signal?: AbortSignal;
  }): Promise<CardTurn> {
    const timeout = AbortSignal.timeout(config.cardTimeoutMs);
    try {
      const res = await fetch(`${config.tutorApiUrl}/auth/card-tutor`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(config.voiceInternalToken ? { "X-Voice-Token": config.voiceInternalToken } : { Authorization: `Bearer ${opts.token}` }),
        },
        body: JSON.stringify({
          query: opts.query,
          history: opts.history.slice(-6).map(({ role, content }) => ({ role, content })),
          class_level: opts.scope.classLevel,
          subject: opts.scope.subject,
          chapter: opts.scope.chapter || opts.scope.chapterNames[0] || "",
          state: opts.state ?? null,
        }),
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`http ${res.status}`);
      }
      return (await res.json()) as CardTurn;
    } catch (err) {
      if (!opts.signal?.aborted) this.log.warn(`card tutor: ${err}`);
    }
    return { kind: opts.state ? "look" : "off", say: "", resume: "", move: "", show: null, state: opts.state ?? null };
  }

  /** Buffered call — unchanged behavior for callers that cannot stream. */
  async ask(opts: RagAskOptions): Promise<RagResult> {
    return this.askStream(opts, {});
  }

  /**
   * Existing FastAPI chapter RAG. Never hits /ws/voice or /voice-stream.
   *
   * The endpoint has always been NDJSON streaming; this reads it incrementally
   * instead of buffering the whole body, so TTS can start on sentence one.
   */
  async askStream(opts: RagAskOptions, handlers: RagStreamHandlers): Promise<RagResult> {
    const started = Date.now();
    const body: Record<string, unknown> = {
      query: opts.query,
      board: opts.scope.board,
      class_level: opts.scope.classLevel,
      subject_name: opts.scope.subject,
      chapter_ids: opts.scope.chapterIds,
      chapter: opts.scope.chapter || opts.scope.chapterNames[0] || "",
      chapter_names: opts.scope.chapterNames,
      conversation_history: opts.history.slice(-14),
      agent_mode: "ask",
      voice_mode: true,
    };
    if (opts.conversationMemory) body.conversation_memory = opts.conversationMemory;
    if (opts.tutorState) body.tutor_state = opts.tutorState;
    if (opts.explainedPoints?.length) body.explained_points = opts.explainedPoints;
    if (opts.quizPending) body.quiz_pending = true;
    if (opts.quizQuestion) body.quiz_question = opts.quizQuestion;
    if (opts.quizAttempts) body.quiz_attempts = opts.quizAttempts;
    if (opts.nestIntent && opts.nestIntent !== "none") body.nest_intent = opts.nestIntent;
    if (opts.dialogueAct) body.dialogue_act = opts.dialogueAct;
    if (opts.fillerPhrasePlayed) body.filler_phrase_played = opts.fillerPhrasePlayed;
    if (opts.affectTrajectory?.length) body.affect_trajectory = opts.affectTrajectory;
    if (opts.imageIds?.length) body.image_ids = opts.imageIds;
    // "Keep it short" holds for the session; FastAPI only honours it when it is sent.
    if (opts.prefersShort) body.prefers_short = true;
    if (opts.difficulty) {
      body.difficulty = opts.difficulty;
      body.correct_streak = opts.correctStreak ?? 0;
      body.wrong_streak = opts.wrongStreak ?? 0;
    }
    if (opts.lessonContext) body.lesson_context = opts.lessonContext;

    let answer = "";
    const retrievedIds: string[] = [];
    const pages: number[] = [];
    let images: RagRelatedImage[] = [];
    let mathLesson: Record<string, unknown> | undefined;
    let scienceExperiment: Record<string, unknown> | undefined;
    let panelCleanAnswer: string | undefined;
    let voiceMeta: RagVoiceMeta | undefined;
    const sentences = new SentenceStream(config.streamFirstChunkChars, config.streamChunkChars);

    const applyCleanAnswer = (clean: string) => {
      if (!clean) return;
      answer = clean;
      panelCleanAnswer = clean;
      handlers.onReplace?.(clean);
    };

    const onLine = (line: string): void => {
      if (!line.trim()) return;
      let ev: NdjsonEvent;
      try {
        ev = JSON.parse(line) as NdjsonEvent;
      } catch {
        return; /* skip bad ndjson line */
      }
      if (ev.type === "token" && ev.content) {
        answer += ev.content;
        if (handlers.onSentence) {
          for (const chunk of sentences.push(ev.content)) handlers.onSentence(chunk);
        }
      }
      // The words are complete; pictures and labs still follow. Say the last sentence now.
      if (ev.type === "text_end" && handlers.onSentence) {
        const rest = sentences.flush();
        if (rest) handlers.onSentence(rest);
      }
      if (ev.type === "clean_answer" && ev.content) {
        applyCleanAnswer(ev.content);
      }
      if (ev.type === "related_images") {
        const batch = normalizeRelatedImages(ev.images);
        const merged = mergeImages(images, batch);
        if (merged.length > images.length) {
          images = merged;
          handlers.onRelatedImages?.(images);
        }
        for (const img of batch) {
          const id = img.textbook_upload_id && img.file_name ? `${img.textbook_upload_id}/${img.file_name}` : "";
          if (id) retrievedIds.push(id);
          if (img.page) pages.push(img.page);
        }
      }
      if (ev.type === "math_lesson") {
        const lesson = asPanelObject(ev.lesson);
        if (lesson) {
          mathLesson = lesson;
          const clean = String(ev.clean_answer ?? "").trim();
          if (clean) applyCleanAnswer(clean);
          handlers.onMathLesson?.(lesson, clean || answer.trim());
        }
      }
      if (ev.type === "science_experiment") {
        const experiment = asPanelObject(ev.experiment);
        if (experiment) {
          scienceExperiment = experiment;
          const clean = String(ev.clean_answer ?? "").trim();
          if (clean) applyCleanAnswer(clean);
          handlers.onScienceExperiment?.(experiment, clean || answer.trim());
        }
      }
      if (ev.type === "done") {
        voiceMeta = {
          tutor_state: ev.tutor_state,
          explained_points: ev.explained_points,
          affect_summary: ev.affect_summary,
          affect_hint: ev.affect_hint,
          affect_primary: ev.affect_primary,
          affect_trajectory: ev.affect_trajectory,
          quiz_expected: ev.quiz_expected,
          timing: ev.timing,
        };
      }
    };

    await this.streamNdjson("rag", "/auth/chat/stream", opts.token, body, opts.signal, onLine);

    if (handlers.onSentence) {
      const rest = sentences.flush();
      if (rest) handlers.onSentence(rest);
    }
    return {
      answer: answer.trim(),
      retrievedIds,
      pages,
      images,
      ms: Date.now() - started,
      voiceMeta,
      ...(mathLesson ? { mathLesson } : {}),
      ...(scienceExperiment ? { scienceExperiment } : {}),
      ...(panelCleanAnswer ? { panelCleanAnswer } : {}),
    };
  }

  /**
   * POST and feed each NDJSON line to `onLine`. Bounded twice: the response must
   * start within ragFirstByteTimeoutMs and then never stall longer than
   * ragIdleTimeoutMs, otherwise a hung FastAPI blocks the session's turn queue.
   * A timeout rejects without aborting `signal`, so callers treat it as a
   * failure to apologise for, not a barge-in to discard.
   */
  private async streamNdjson(
    label: string,
    path: string,
    token: string,
    body: unknown,
    signal: AbortSignal | undefined,
    onLine: (line: string) => void,
    idleTimeoutMs: number = config.ragIdleTimeoutMs,
  ): Promise<void> {
    const ctl = new AbortController();
    const onAbort = () => ctl.abort(signal?.reason);
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    let timer = setTimeout(() => ctl.abort(new Error(`${label} timeout`)), config.ragFirstByteTimeoutMs);
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(() => ctl.abort(new Error(`${label} stalled`)), idleTimeoutMs);
    };
    try {
      const res = await fetch(`${config.tutorApiUrl}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      if (!res.ok) {
        this.log.warn(`${label} http ${res.status}`);
        if (res.status === 401 || res.status === 403) throw new RagAuthError(res.status);
        throw new Error(`${label} failed`);
      }
      bump();
      const reader = res.body?.getReader();
      if (!reader) {
        // No readable body (undici fallback): behave exactly as the old client.
        for (const line of (await res.text()).split("\n")) onLine(line);
        return;
      }
      const decoder = new TextDecoder();
      let pending = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bump();
        pending += decoder.decode(value, { stream: true });
        let nl = pending.indexOf("\n");
        while (nl >= 0) {
          onLine(pending.slice(0, nl));
          pending = pending.slice(nl + 1);
          nl = pending.indexOf("\n");
        }
      }
      onLine(pending);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Topic lesson plan (POST /auth/topic-lesson). ``resolveOnly`` answers in milliseconds with
   * which topic was meant; the full plan can take ~15 s the first time (then it is cached).
   */
  async topicLesson(opts: {
    token: string;
    scope: SessionScope;
    topicRef?: string;
    topicIndex?: number;
    currentIndex?: number;
    resolveOnly?: boolean;
    /** Lesson mode: find the topic an ordinary question is about, by its title and text. */
    matchContent?: boolean;
    signal?: AbortSignal;
  }): Promise<TopicLessonPayload | null> {
    const body = await this.postLesson(opts, opts.resolveOnly ? 8000 : 60000);
    return body?.found ? body : null;
  }

  /** Build (or load) a topic's lesson; when there is none, say why and what else is ready. */
  async buildLesson(opts: { token: string; scope: SessionScope; topicIndex: number; signal?: AbortSignal }): Promise<LessonBuildResult> {
    // The whole build with short rate-limit waits; the student is not blocked meanwhile.
    const body = await this.postLesson(opts, 240000);
    if (body?.found) return { lesson: body, readyTopics: [] };
    return {
      lesson: null,
      retryInSec: body?.progress?.status === "waiting" ? body.progress.retry_in ?? 60 : undefined,
      readyTopics: (body?.ready_topics || []).map((t) => ({ topicIndex: t.topic_index, topicTitle: t.topic_title })),
    };
  }

  /** How far a running build has got (POST /auth/topic-lesson/progress); null when none is running. */
  async lessonProgress(token: string, scope: SessionScope, topicIndex: number): Promise<{ percent: number; stage: string } | null> {
    try {
      const res = await fetch(`${config.tutorApiUrl}/auth/topic-lesson/progress`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ chapter_ids: scope.chapterIds, topic_index: topicIndex }),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return null;
      const p = (await res.json()) as { status?: string; percent?: number; stage?: string };
      return p.status === "building" ? { percent: p.percent ?? 0, stage: p.stage ?? "" } : null;
    } catch {
      return null;
    }
  }

  private async postLesson(
    opts: {
      token: string;
      scope: SessionScope;
      topicRef?: string;
      topicIndex?: number;
      currentIndex?: number;
      resolveOnly?: boolean;
      matchContent?: boolean;
      signal?: AbortSignal;
    },
    timeoutMs: number,
  ): Promise<LessonReply | null> {
    try {
      const res = await fetch(`${config.tutorApiUrl}/auth/topic-lesson`, {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          ...this.scopeBody(opts.scope),
          topic_ref: opts.topicRef || "",
          topic_index: opts.topicIndex ?? null,
          current_index: opts.currentIndex ?? null,
          resolve_only: !!opts.resolveOnly,
          match_content: !!opts.matchContent,
        }),
        // The caller's signal only fires when the student interrupts: always keep the time limit too.
        signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(opts.signal ? [opts.signal] : [])]),
      });
      if (!res.ok) {
        this.log.warn(`topic-lesson http ${res.status}`);
        return null;
      }
      return (await res.json()) as LessonReply;
    } catch (err) {
      if (!opts.signal?.aborted) this.log.warn(`topic-lesson ${err}`);
      return null;
    }
  }

  /**
   * Mark a lesson answer with the backend's checker, the same one text chat uses (POST
   * /auth/topic-lesson/grade). Null when it cannot be reached.
   */
  async gradeLesson(
    token: string,
    body: { question: string; answer: string; expected?: string; lesson?: string; points?: string[] },
    signal?: AbortSignal,
  ): Promise<{ grade?: string; why?: string; covered?: number[]; not_answer?: boolean } | null> {
    try {
      const res = await fetch(`${config.tutorApiUrl}/auth/topic-lesson/grade`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]),
      });
      if (!res.ok) {
        this.log.warn(`topic-lesson grade http ${res.status}`);
        return null;
      }
      return (await res.json()) as { grade?: string; why?: string; covered?: number[]; not_answer?: boolean };
    } catch (err) {
      if (!signal?.aborted) this.log.warn(`topic-lesson grade ${err}`);
      return null;
    }
  }

  /**
   * After two wrong answers: the idea taught another way with a new question (POST
   * /auth/topic-lesson/again). Null when there is none in time: the lesson then gives the answer.
   */
  async teachAgain(
    token: string,
    scope: SessionScope,
    body: { question: string; expected: string; answer: string; lesson: string },
    signal?: AbortSignal,
  ): Promise<TeachAgain | null> {
    try {
      const res = await fetch(`${config.tutorApiUrl}/auth/topic-lesson/again`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, class_level: scope.classLevel }),
        // The student is waiting in silence: a few seconds at most.
        signal: AbortSignal.any([AbortSignal.timeout(6000), ...(signal ? [signal] : [])]),
      });
      if (!res.ok) return null;
      const r = (await res.json()) as Partial<TeachAgain>;
      return r.explain && r.question && r.answer ? { explain: r.explain, question: r.question, answer: r.answer } : null;
    } catch (err) {
      if (!signal?.aborted) this.log.warn(`topic-lesson again ${err}`);
      return null;
    }
  }

  /** Count a topic as covered after its whole lesson (POST /auth/topic-lesson/complete). */
  async completeTopic(token: string, scope: SessionScope, topicIndex: number, done: { parts?: { key: string; weak: boolean }[]; finished?: boolean } = {}): Promise<void> {
    try {
      await fetch(`${config.tutorApiUrl}/auth/topic-lesson/complete`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...this.scopeBody(scope), topic_index: topicIndex, ...done }),
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      this.log.warn(`topic-lesson complete ${err}`);
    }
  }

  /** Resolve a planned lesson-step lab or math visual (POST /auth/topic-lesson/interactive). */
  async topicLessonInteractive(opts: {
    token: string;
    scope: SessionScope;
    kind: string;
    query: string;
    experimentType?: string;
    topicKey?: string;
    signal?: AbortSignal;
  }): Promise<{ mathLesson?: Record<string, unknown>; scienceExperiment?: Record<string, unknown> } | null> {
    try {
      const res = await fetch(`${config.tutorApiUrl}/auth/topic-lesson/interactive`, {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          ...this.scopeBody(opts.scope),
          kind: opts.kind,
          query: opts.query,
          experiment_type: opts.experimentType,
          topic_key: opts.topicKey,
        }),
        signal: opts.signal ?? AbortSignal.timeout(20000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        math_lesson?: Record<string, unknown> | null;
        science_experiment?: Record<string, unknown> | null;
      };
      return {
        mathLesson: data.math_lesson || undefined,
        scienceExperiment: data.science_experiment || undefined,
      };
    } catch (err) {
      this.log.warn(`topic-lesson interactive ${err}`);
      return null;
    }
  }

  private scopeBody(scope: SessionScope) {
    return {
      board: scope.board,
      class_level: scope.classLevel,
      subject_name: scope.subject,
      chapter_ids: scope.chapterIds,
      chapter: scope.chapter || scope.chapterNames[0] || "",
      chapter_names: scope.chapterNames,
    };
  }

  /**
   * Same body as the Ask AI Tutor text client, plus voice_mode (no chapter fields). The
   * assistant only uses voice_mode to turn "give me 50 questions" into a spoken quiz.
   * POST /auth/student/assistant/chat/stream
   */
  async askAssistantStream(opts: AssistantAskOptions, handlers: RagStreamHandlers): Promise<RagResult> {
    const started = Date.now();
    const body: Record<string, unknown> = {
      query: opts.query,
      conversation_history: opts.history.slice(-8).map((t) => ({
        role: t.role,
        content: t.content,
      })),
      agent_mode: opts.agentMode || "free",
      voice_mode: true,
    };
    if (opts.imageIds?.length) body.image_ids = opts.imageIds;

    let answer = "";
    const sentences = new SentenceStream(config.streamFirstChunkChars, config.streamChunkChars);

    const onLine = (line: string): void => {
      if (!line.trim()) return;
      let ev: NdjsonEvent;
      try {
        ev = JSON.parse(line) as NdjsonEvent;
      } catch {
        return;
      }
      if (ev.type === "token" && ev.content) {
        answer += ev.content;
        if (handlers.onSentence) {
          for (const chunk of sentences.push(ev.content)) handlers.onSentence(chunk);
        }
      }
    };

    await this.streamNdjson(
      "assistant",
      "/auth/student/assistant/chat/stream",
      opts.token,
      body,
      opts.signal,
      onLine,
      opts.imageIds?.length ? config.ragImageIdleTimeoutMs : config.ragIdleTimeoutMs,
    );

    if (handlers.onSentence) {
      const rest = sentences.flush();
      if (rest) handlers.onSentence(rest);
    }
    return {
      answer: answer.trim(),
      retrievedIds: [],
      pages: [],
      images: [],
      ms: Date.now() - started,
    };
  }
}
