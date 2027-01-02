import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { config } from "../../config";
import { MSG } from "../../common/messages";
import { voiceLog } from "../../common/logger";
import { floatToInt16, int16ToFloat, packPcm, PCM_SAMPLE_RATE, resample, unpackPcm } from "../../audio/pcm";
import { SileroVad, loadSilero } from "../../audio/vad";
import { createPcmIngest, finishPcm, invalidatePcm, offerPcm, takeNext, type PcmIngest } from "./pcm-ingest";
import { CHUNK_MIN_CHARS, SentenceStream, speakable } from "../../audio/sentences";
import { forEachWithPrefetch, type PreparedSpeech } from "../../audio/speech-prefetch";
import {
  AssistantAgentMode,
  ConversationMemoryService,
  VoiceSession,
} from "../conversation/conversation-memory.service";
import { SessionOwnershipService } from "../conversation/session-ownership.service";
import { ConversationSummaryService } from "../conversation/conversation-summary.service";
import { appendStudentLog } from "../conversation/conversation-memory.service";
import { ProgressService } from "../progress/progress.service";
import { type CardTurn, type LessonBuildResult, RagClient, RagAuthError, RagResult, mergeImages } from "../rag/rag.client";
import type { QuizItem, RagRelatedImage } from "../tutor/interfaces";
import { AnswerEvaluatorService, gradeNumeric } from "../tutor/answer-evaluator.service";
import { nextDifficulty } from "../tutor/difficulty-manager.service";
import { QuestionGeneratorService } from "../tutor/question-generator.service";
import {
  afterExplainShouldCheck,
  applyQuizGrades,
  decideAction,
  isNotAnAnswer,
  openQuizIndexes,
} from "../tutor/tutor-orchestrator.service";
import type { QuizGrade } from "../tutor/tutor-orchestrator.service";
import {
  asksForShortAnswers,
  classifyReplyIntent,
  isBareAcknowledgement,
  isTeachRequest,
  dialogueActForUtterance,
  pendingQuestion,
} from "../tutor/reply-intent";
import { arithmeticAnswer, arithmeticQuestionText } from "../tutor/arithmetic-question";
import type { DialogueAct } from "../tutor/reply-intent";
import { followupIntent, isRecallQuestion, quizCount, topicFromQuestion } from "../tutor/query-rewriter";
import { NestFollowupIntent } from "../tutor/interfaces";
import { RecallService } from "../tutor/recall.service";
import {
  advance,
  bare,
  activeCheck,
  afterAskFirst,
  afterAskFirstCorrect,
  afterCheck,
  afterExam,
  afterExplainBack,
  afterHook,
  openLead,
  stuckLead,
  screenText,
  mainAnswered,
  currentCheck,
  currentInteractive,
  currentScene,
  sceneMathLesson,
  examQuestions,
  exampleFor,
  finish,
  fixMisheardNames,
  hintFor,
  isDontKnow,
  isStepRequest,
  isTopicRequest,
  jumpToStep,
  lessonCard,
  lessonCommand,
  isBack,
  lessonContextForChat,
  isChapterSummaryRequest,
  isSmallTalk,
  isLessonSmallTalk,
  isExplicitTopicRequest,
  studentWords,
  stepChoice,
  readyAgain,
  moreExamplesAsk,
  wantsNewExamples,
  lessonOpening,
  listStepsOutcome,
  looksLikeSideQuestion,
  parseJumpStep,
  partAsked,
  goToPart,
  repeatStep,
  resumePrompt,
  askAgain,
  dropClosingQuestion,
  splitClosingQuestion,
  isEmptyReply,
  answeredEarlier,
  offersAnswer,
  openingOutcome,
  resumeAtPlace,
  startsOver,
  wantsToContinue,
  type LessonPlace,
  type TopicLessonPayload,
  withSaid,
  yesNoFirst,
  startLesson,
  stepFigures,
  taughtText,
  endsWithQuestion,
  stepSpeech,
  type LessonOutcome,
  type LessonState,
  testAnswers,
  testRecallRequest,
  hookAgain,
  topicPick,
  markWeak,
  type TeachAgain,
} from "../tutor/topic-lesson";
import { AnswerGrade, ChatTurn, SessionScope, TutorAction } from "../tutor/interfaces";
import {
  isTopicsListRequest,
  isWaitingRemark,
  LESSON_GRACE_MS,
  lessonStatusSpeech,
  lessonWaitSpeech,
  type LessonBuildCard,
} from "../tutor/lesson-wait";
import { WHICH_TOPIC_SPEECH, type ReplyMode } from "../tutor/reply-mode";
import { turnStillActive } from "../tutor/turn-commit";
import {
  assistantTranscript,
  formattedAssistantTranscript,
  turnCancelledPayload,
  userTranscriptCommitted,
  userTranscriptPending,
} from "./transcript-events";
import {
  isLikelyEcho,
  isLowConfidenceShort,
  loudestRms,
  isShortQuestionEcho,
  isMeaningfulTranscript,
  pcmSpeechRms,
  postprocessTranscript,
  stripLeadIn,
  stripPromptLeak,
  soundsUnfinished,
  trimTrailingHang,
  expectsNumericAnswer,
  fixNumberHomophones,
  padShortClip,
} from "./stt-quality";
import { confirmReply, confirmationLine, needsConfirmation } from "./stt-confirm";
import { callCommand, stripTrailingStop } from "./call-commands";

/** "yes", "okay", "no" — a reply to the think-first prompt that is not an attempt at it. */
function isBareAck(text: string): boolean {
  return /^(?:yes+|yeah|yep|yup|ya|sure|okay|ok|alright|fine|no+|nope|nah|hmm+|um+)[\s.,!?]*(?:(?:go on|continue|please|sure)[\s.,!?]*)?$/i.test((text || "").trim());
}

/** After a barge-in, this long the student's words skip the echo window and the unsure-STT drop. */
const BARGE_GRACE_MS = 6000;
/** The tutor offered something to look at, so "okay" may bring it. */
const OFFERS_TO_SHOW = /\b(?:example|picture|diagram|figure|show|see|lab|activity|experiment)\b[^.!?]*\?/i;
import { WhisperSttProvider } from "./providers/whisper.stt";
import { TtsProvider } from "./providers/tts.provider";
import { FillerIntent, PreparedFiller, ThinkingFillerService } from "./thinking-filler.service";
import { resolveFillerPlan, type FillerPlan } from "./filler-mode";
import { WebrtcService } from "./webrtc.service";
import { IVoiceProvider, VoiceSessionHandle } from "./interfaces/voice-provider";
import { randomUUID } from "crypto";
import { appendFile } from "fs/promises";
import { mark, timeline, type Clock } from "./timeline";
import { instanceId } from "../../common/instance-id";

type Emit = (event: string, payload?: Record<string, unknown>) => void;
type EmitPcm = (buf: Buffer) => void;

type Live = {
  sessionId: string;
  /** Socket that attached this entry; a stale socket's disconnect must not tear down its replacement. */
  owner: unknown;
  vad: SileroVad;
  chunks: Int16Array[];
  /** Last ~300 ms before VAD start; Silero fires after the onset, so word starts would be clipped. */
  preroll: Int16Array[];
  /** Figure URLs already shown this connection — the same figure every turn is clutter. */
  shownImages: Set<string>;
  /** Last interactive panel sent on this call, so the same panel isn't re-sent every turn. */
  lastPanelKey?: string;
  abort: AbortController;
  emit: Emit;
  emitPcm?: EmitPcm;
  speaking: boolean;
  /**
   * True while runTurn / runAssistantTurn is in flight (thinking through speak).
   * Lets barge-in abort a turn that has not begun speaking yet.
   */
  turnActive: boolean;
  /** One Silero inference at a time; older mic frames are dropped, not queued. */
  pcm: PcmIngest;
  /** Bumped per turn and on interrupt, so filler callbacks can spot a stale turn. */
  turnId: number;
  /** Arm timer, then reused as the drain timer once the filler is playing. */
  fillerTimer: NodeJS.Timeout | null;
  /** In-flight LLM/canned clip prep for this turn. */
  fillerPending: Promise<PreparedFiller | null> | null;
  /** Plan used to prepare the pending filler (for markUsed / logs). */
  fillerPlan: FillerPlan | null;
  /** Epoch ms the current filler stops being audible; 0 when none is playing. */
  fillerEndsAt: number;
  /** True once the real answer's first PCM frame is on the wire. */
  answerAudioStarted: boolean;
  /** Steps of the turn in flight, from the student's last sound. */
  clock?: Clock;
  /** Start of the turn in flight, for time-to-first-audio. */
  turnStartedAt: number;
  /** Time-to-first-audio of the turn in flight. */
  ttfaMs: number;
  /** Recent time-to-first-audio samples; drives adaptive filler gating. */
  ttfa: number[];
  /** This student's A/B assignment, fixed for the session. */
  fillerCohort: boolean;
  /** Phrase spoken as thinking filler this turn (for LLM de-duplication). */
  lastFillerPhrase: string;
  /** Student utterance for the in-flight turn — committed when speech starts. */
  turnUtterance: string;
  /** Queue one turn at a time per session (mic ingest is separate; this covers text + STT). */
  turnQ: Promise<void>;
  /** Epoch ms the tutor last finished speaking (echo window). */
  lastSpokeAt: number;
  /** When the words now being captured began. */
  startedAt: number;
  /** Epoch ms the student last cut the tutor off; the words that did it are real speech, not echo. */
  bargedAt: number;
  /** Audio of the last dispatched utterance until reply audio starts; resumed speech merges into it. */
  pendingPcm: Int16Array | null;
  pendingAt: number;
  /** The call as it was before the last utterance: put back when more words turn out to belong to it. */
  before?: Pick<VoiceSession, "lesson" | "tutor" | "recentMessages">;
  /** The last turn shown by then: later ones belong to the half sentence. */
  beforeTurnId?: number;
  /** Bumped per dispatched/merged utterance so a superseded one is dropped after STT. */
  utterGen: number;
  /** Current capture continues an already-accepted utterance, so its own voiced length doesn't gate it. */
  merged: boolean;
  /** Sound heard while the answer is being prepared, not yet long enough to be the student speaking. */
  unconfirmed: boolean;
  /** Lesson being built in the background; it starts by itself when ready. */
  lessonWait?: LessonWait;
  /** The reply the student is hearing, or heard last. */
  lastSpeech?: SpeechStream;
  /** Database writes, in order, off the turn queue. */
  saveQ?: Promise<unknown>;
  /** Older turns are being folded into the summary. */
  folding?: boolean;
};

type LessonWait = {
  card: LessonBuildCard;
  /** Epoch ms of the next try while the AI is busy. */
  retryAt: number;
  ctl: AbortController;
  /** Outcome of the first try, for the turn that asked. */
  first: Promise<LessonBuildResult | null>;
};

/**
 * One streaming reply in progress. Synthesis may overlap (N+1 starts while N
 * is still synthesizing/emitting); emit stays chained so frames stay ordered.
 */
type SpeechStream = {
  /** Bumped synchronously on dispatch; `begun` only flips inside the chain. */
  dispatched: number;
  begun: boolean;
  failed: boolean;
  /** Sentences in a row that could not be turned into audio. One is skipped; two end the audio. */
  misses: number;
  /** Ordered emit chain — never parallelize PCM / transcript. */
  queue: Promise<void>;
  /**
   * The turn's own signal. interruptSession installs a fresh controller on
   * `live`, so checking live.abort here would let chunks queued by the cut
   * turn wake up and speak over the next one.
   */
  signal?: AbortSignal;
  /** Turn that queued this speech; stale after interrupt bumps live.turnId. */
  turnId: number;
  /** Text spoken so far — mirrored to the transcript as each PCM chunk goes out. */
  spokenText: string;
  /** Optional action tag for the progressive assistant transcript. */
  transcriptAction?: string;
  /** Once the full reply is published, stop overwriting with speakable prefixes. */
  transcriptFinal?: boolean;
  /**
   * The student is replying to an open check question: keep the lab that question came with.
   * Their "14", "what do you get?" or "how is that possible?" re-picked a lab from its words
   * every turn (Number Line → Statistics Lab → Real Numbers → Integers) mid-exercise.
   */
  holdPanel?: boolean;
  /** Laid-out transcript for a maths answer; replaces the spoken prose on screen. */
  displayText?: string;
  /** Sentences sent, with when each one plays on the student's side. */
  parts?: SpokenPart[];
  /** Every sentence was sent (the student may still be listening to the last ones). */
  sentAll?: boolean;
  /** This reply in the conversation history, once it is there. */
  turn?: ChatTurn;
  /** Its database row. */
  row?: Promise<string | null>;
  /** What the student had heard when they cut it off. */
  heard?: string;
};

type SpokenPart = { text: string; from: number; to: number };

/**
 * The words already played at `now`. Audio is sent much faster than it plays, so what was sent
 * is not what was heard. ponytail: ignores network delay (~0.2 s, a word at most); have the
 * client report its playback position if that ever matters.
 */
export function heardText(parts: SpokenPart[], now: number): string {
  return parts
    .filter((p) => p.from <= now)
    .map((p) => {
      if (p.to <= now) return p.text;
      const words = p.text.split(/\s+/);
      return words.slice(0, Math.max(1, Math.floor((words.length * (now - p.from)) / (p.to - p.from)))).join(" ");
    })
    .filter(Boolean)
    .join(" ");
}

/** When the student will have heard all of a reply (epoch ms); 0 when nothing was said. */
export function playedUntil(speech?: { parts?: SpokenPart[] }): number {
  return speech?.parts?.at(-1)?.to ?? 0;
}

const TTFA_SAMPLES = 8;
const MAX_TTS_MISSES = 2;
const PREROLL_SAMPLES = Math.floor(PCM_SAMPLE_RATE * 0.3);
/**
 * A refusal the student should hear as MSG.notInTextbook instead.
 *
 * Covers both the canned FastAPI string and the wording the voice system
 * prompt itself prescribes when the retrieved context is too thin — the
 * model authors that sentence, so matching only the canned one silently
 * misses every model-authored refusal.
 */
const NOT_IN_CHAPTER =
  /couldn't find this in your chapter|don'?t see that (?:detail|information) in the textbook|don'?t have enough information about that/i;

@Injectable()
export class VoiceService implements IVoiceProvider, OnModuleInit {
  private readonly log = new Logger(VoiceService.name);
  private readonly live = new Map<string, Live>();
  private current: string | null = null;
  private draining = false;
  /** Set once the server runs; tests write no file. */
  private timelineFile = "";

  constructor(
    private readonly memory: ConversationMemoryService,
    private readonly ownership: SessionOwnershipService,
    private readonly summary: ConversationSummaryService,
    private readonly rag: RagClient,
    private readonly evaluator: AnswerEvaluatorService,
    private readonly questions: QuestionGeneratorService,
    private readonly recall: RecallService,
    private readonly progress: ProgressService,
    private readonly stt: WhisperSttProvider,
    private readonly tts: TtsProvider,
    private readonly filler: ThinkingFillerService,
    private readonly rtc: WebrtcService,
  ) {}

  async onModuleInit(): Promise<void> {
    loadSilero().catch((err) => this.log.warn(`silero preload: ${err}`));
    this.timelineFile = config.timelineFile;
  }

  async startSession(): Promise<VoiceSessionHandle> {
    const id = this.current || randomUUID();
    return { id };
  }

  async stopSession(): Promise<void> {
    if (this.current) await this.end(this.current);
  }

  async interrupt(): Promise<void> {
    if (this.current) await this.interruptSession(this.current);
  }

  async create(opts: {
    studentId: string;
    token: string;
    scope: SessionScope;
    agentMode?: AssistantAgentMode;
    conversationHistory?: ChatTurn[];
    replyMode?: ReplyMode;
    lessonPlace?: LessonPlace;
  }): Promise<VoiceSession> {
    if (this.draining) throw new Error("server_draining");
    const id = randomUUID();
    const conversationId = randomUUID();
    const history: ChatTurn[] = (opts.conversationHistory || [])
      .filter((t) => (t.role === "user" || t.role === "assistant") && Boolean(String(t.content || "").trim()))
      .map((t) => ({ role: t.role as "user" | "assistant", content: String(t.content).trim() }))
      .slice(-14);
    const session = this.memory.create({
      id,
      conversationId,
      studentId: opts.studentId,
      accessToken: opts.token,
      scope: opts.scope,
      agentMode: opts.agentMode,
      replyMode: opts.replyMode,
      recentMessages: history,
      studentLog: history.filter((t) => t.role === "user").map((t) => t.content),
      state: "IDLE",
    });
    session.lessonPlace = opts.lessonPlace;
    await this.memory.save(session);
    // ponytail: remote redis/postgres must not block session_ready
    void this.progress.startSession({
      id,
      studentId: opts.studentId,
      conversationId,
      classLevel: opts.scope.classLevel,
      subject: opts.scope.subject || opts.agentMode || "assistant",
    });
    // No-op once warm; without VOICE_INTERNAL_TOKEN this is the first chance (needs a student JWT).
    this.filler.warm(opts.token);
    // Bounded (EDGE_TTS_TIMEOUT_MS) and never throws: just after a restart the textbook search is
    // still loading, and the student should see "Connecting" rather than wait for a first answer.
    await this.tts.warm(opts.token, opts.scope);
    this.current = id;
    return session;
  }

  /** Keep FastAPI bearer fresh after resume / token refresh from the client. */
  async updateAccessToken(sessionId: string, token: string, studentId: string): Promise<boolean> {
    const session = await this.memory.get(sessionId);
    if (!session || session.studentId !== studentId) return false;
    session.accessToken = token;
    await this.memory.save(session);
    this.filler.warm(token);
    return true;
  }

  async attachTransport(
    sessionId: string,
    emit: Emit,
    emitPcm?: EmitPcm,
    owner: unknown = emit,
  ): Promise<"ok" | "owned_elsewhere"> {
    const claim = await this.ownership.claim(sessionId);
    if (claim === "owned_elsewhere") return "owned_elsewhere";
    const prev = this.live.get(sessionId);
    if (prev) {
      prev.abort.abort();
      this.cutSpeech(prev, Infinity);
      prev.lessonWait?.ctl.abort();
      this.clearFiller(prev);
    }
    const live: Live = {
      sessionId,
      owner,
      vad: new SileroVad({ hangMs: config.vadHangMs }),
      chunks: [],
      preroll: [],
      shownImages: new Set(),
      abort: new AbortController(),
      emit,
      emitPcm,
      speaking: false,
      turnActive: false,
      pcm: createPcmIngest(),
      turnId: 0,
      fillerTimer: null,
      fillerPending: null,
      fillerPlan: null,
      fillerEndsAt: 0,
      answerAudioStarted: false,
      turnStartedAt: Date.now(),
      ttfaMs: 0,
      ttfa: [],
      fillerCohort: true,
      lastFillerPhrase: "",
      turnUtterance: "",
      turnQ: Promise.resolve(),
      lastSpokeAt: 0,
      startedAt: 0,
      bargedAt: 0,
      pendingPcm: null,
      pendingAt: 0,
      utterGen: 0,
      merged: false,
      unconfirmed: false,
    };
    this.live.set(sessionId, live);
    void this.memory.get(sessionId).then((s) => {
      if (s) live.fillerCohort = this.filler.enabledFor(s.studentId);
      // A dropped connection must not lose the lesson the student is waiting for.
      if (s?.pendingLesson && !live.lessonWait && this.live.get(sessionId) === live) {
        this.waitForLesson(live, s, s.pendingLesson.topicIndex, s.pendingLesson.topicTitle);
      }
    });
    return "ok";
  }

  /** Drop live WS state but keep Redis session for resume. */
  async detach(sessionId: string, owner?: unknown): Promise<void> {
    const live = this.live.get(sessionId);
    // A resumed socket already replaced this entry — the old socket closing must not kill it.
    if (owner !== undefined && live && live.owner !== owner) return;
    if (live) {
      live.abort.abort();
      this.cutSpeech(live, Infinity); // the browser still plays what it already has
      live.lessonWait?.ctl.abort();
      this.clearFiller(live);
      this.filler.release(sessionId);
      this.live.delete(sessionId);
    }
    const owned = await this.ownership.release(sessionId);
    // Leave a minute for a quick reconnect, then drop our copy; Redis keeps the session for a later resume.
    setTimeout(() => {
      if (!this.live.has(sessionId)) this.memory.evict(sessionId);
    }, 60_000).unref();
    // Another server resumed this call: our copy is older than its own.
    if (owned === false) return;
    const session = await this.memory.get(sessionId);
    if (session && session.state !== "ENDED") {
      session.state = "IDLE";
      await this.memory.save(session);
    }
  }

  isDraining(): boolean {
    return this.draining;
  }

  setDraining(on: boolean): void {
    this.draining = on;
    this.log.warn(`draining=${on}`);
  }

  liveSessionCount(): number {
    return this.live.size;
  }

  getInstanceId(): string {
    return instanceId();
  }

  onPcm(sessionId: string, buf: Buffer): void {
    const live = this.live.get(sessionId);
    if (!live || buf.length < 10) return;
    if (!offerPcm(live.pcm, buf)) return;
    void this.drainPcm(live, buf);
  }

  /** Infer the frame we have, then those that arrived while we were busy. */
  private async drainPcm(live: Live, first: Buffer): Promise<void> {
    let frame: Buffer | null = first;
    try {
      while (frame) {
        const epoch = live.pcm.epoch;
        try {
          await this.consumePcm(live, frame, epoch);
        } catch (err) {
          this.log.warn(`vad ${err}`);
        }
        frame = takeNext(live.pcm);
      }
    } finally {
      const pending = finishPcm(live.pcm);
      if (pending && offerPcm(live.pcm, pending)) void this.drainPcm(live, pending);
    }
  }

  private async consumePcm(live: Live, buf: Buffer, epoch: number): Promise<void> {
    let { samples, sampleRate } = unpackPcm(buf);
    if (sampleRate !== PCM_SAMPLE_RATE) {
      samples = floatToInt16(resample(int16ToFloat(samples), sampleRate, PCM_SAMPLE_RATE));
    }
    const events = await live.vad.push(samples);
    // An interrupt landed while this frame was inferring. The client resends
    // the words that cut in — don't let this stale frame reopen the old turn.
    if (epoch !== live.pcm.epoch) {
      live.vad.reset();
      return;
    }
    const hadStart = events.includes("start");
    const hadStop = events.includes("stop");
    // Turn ended and a new one began inside this frame: close the old one first,
    // otherwise the reset below throws its audio away.
    const restarted = hadStop && events.lastIndexOf("start") > events.lastIndexOf("stop");
    if (restarted) {
      live.chunks.push(samples);
      this.endUtterance(live);
    }
    if (hadStart) {
      live.chunks = [...live.preroll, samples];
      live.preroll = [];
      live.startedAt = Date.now();
      // A cough/echo must not abort the turn already being answered.
      if (pcmSpeechRms(samples) >= config.sttMinSpeechRms) this.joinHalves(live);
      // A cough or a door must not cancel the answer being prepared: wait until enough voice is heard.
      if (
        live.turnActive &&
        !live.speaking &&
        !this.fillerAudible(live) &&
        live.vad.voicedMs < config.sttMinVoicedMs
      ) {
        live.unconfirmed = true;
        return;
      }
      live.emit("student_started_speaking");
      // Filler audio is interruptible AI audio like any other — it does not set
      // `speaking`, so barge-in has to check it explicitly. A turn that is still
      // thinking (LLM/RAG, no audio yet) must also abort so the new utterance is
      // not stuck behind turnQ waiting for the old answer to finish.
      if (live.speaking || this.fillerAudible(live) || live.turnActive) {
        if (pcmSpeechRms(samples) < config.sttMinSpeechRms) return;
        void this.interruptSession(live.sessionId);
      }
    } else if (live.chunks.length > 0 || events.includes("speech")) {
      live.chunks.push(samples);
      if (live.unconfirmed && live.vad.voicedMs >= config.sttMinVoicedMs) {
        live.unconfirmed = false;
        live.emit("student_started_speaking");
        // The first frame of the second sentence is often nearly silent: join it now that it is heard.
        // Without this "My brother hits me every day. I am scared." was answered as "I am scared."
        if (loudestRms(concat(live.chunks)) >= config.sttMinSpeechRms && this.joinHalves(live)) return;
        if ((live.speaking || live.turnActive) && loudestRms(concat(live.chunks)) >= config.sttMinSpeechRms) {
          void this.interruptSession(live.sessionId);
        }
      }
    } else {
      live.preroll.push(samples);
      let n = live.preroll.reduce((a, b) => a + b.length, 0);
      while (live.preroll.length > 1 && n - live.preroll[0].length >= PREROLL_SAMPLES) {
        n -= live.preroll.shift()!.length;
      }
    }
    if (hadStop && !restarted) this.endUtterance(live);
  }

  /** The student was only pausing: drop the half-question turn and answer both halves as one. */
  private joinHalves(live: Live): boolean {
    if (!live.pendingPcm || live.startedAt - live.pendingAt >= config.vadMergeMs || live.speaking || this.fillerAudible(live)) return false;
    live.chunks = [live.pendingPcm, ...live.chunks];
    live.pendingPcm = null;
    live.merged = true;
    live.utterGen += 1;
    live.abort.abort();
    live.abort = new AbortController();
    live.turnId += 1;
    live.turnActive = false;
    this.clearFiller(live);
    voiceLog("utterance_merged", { sessionId: live.sessionId });
    return true;
  }

  private endUtterance(live: Live): void {
    if (live.unconfirmed) {
      // Only noise: the client was never told, and the answer being prepared carries on.
      voiceLog("utterance_dropped", { sessionId: live.sessionId, voicedMs: live.vad.lastVoicedMs });
      live.unconfirmed = false;
      live.chunks = [];
      live.vad.reset();
      return;
    }
    live.emit("student_stopped_speaking");
    if (!live.merged && loudestRms(concat(live.chunks)) >= config.sttMinSpeechRms) this.joinHalves(live);
    const merged = trimTrailingHang(concat(live.chunks), config.vadHangMs, 300, PCM_SAMPLE_RATE);
    live.chunks = [];
    const continuation = live.merged;
    live.merged = false;
    const tooBrief = !continuation && live.vad.lastVoicedMs < config.sttMinVoicedMs;
    // The echo window must not swallow the words that cut the tutor off: a one-word "Stop."
    // ends well inside it and was dropped whole (live voice test 2026-12-21).
    const justBarged = Date.now() - live.bargedAt < BARGE_GRACE_MS;
    // Counted from where the words began: "Six." said right after the question ended inside the window and was lost.
    const echoTail = !justBarged && live.startedAt - live.lastSpokeAt < config.sttPostPlaybackMs;
    if (tooBrief || echoTail) {
      voiceLog("utterance_dropped", { sessionId: live.sessionId, voicedMs: live.vad.lastVoicedMs, ...(tooBrief ? {} : { dropReason: "echo" }) });
      // A child's soft "What is cube…" scores as too brief: kept for the words that follow, never answered alone.
      if (tooBrief && !live.turnActive && loudestRms(merged) >= config.sttMinSpeechRms) {
        live.pendingPcm = merged;
        live.pendingAt = Date.now();
        live.before = undefined; // never answered: nothing to put back
      }
      live.vad.reset();
      // Client left PROCESSING after student_stopped — release it; no LLM turn.
      live.emit("ai_stopped_processing");
      return;
    }
    live.pendingPcm = merged;
    live.pendingAt = Date.now();
    if (!continuation) live.before = undefined; // an older one would put the call back too far
    const gen = ++live.utterGen;
    void this.enqueueTurn(live.sessionId, () => this.handleUtterance(live.sessionId, merged, gen, continuation));
  }

  /**
   * Normal reply / Topic lesson toggle. Normal pauses a running lesson (progress kept);
   * Topic lesson picks a paused one up again where the student stopped.
   */
  async setReplyMode(sessionId: string, mode: ReplyMode): Promise<void> {
    const session = await this.memory.get(sessionId);
    if (!session || session.replyMode === mode) return;
    session.replyMode = mode;
    if (mode === "normal") this.stopLessonWait(this.live.get(sessionId), session);
    const lesson = session.lesson;
    const unfinished = !!lesson && lesson.phase !== "done";
    if (mode === "normal" && unfinished && !lesson!.paused) {
      session.lesson = { ...lesson!, paused: true };
      this.live.get(sessionId)?.emit("lesson_step", { turnId: this.live.get(sessionId)?.turnId ?? 0, card: null });
    }
    await this.memory.save(session);
    voiceLog(`reply_mode_${mode}`, { sessionId });
    if (mode === "lesson" && unfinished && lesson!.paused) {
      await this.handleText(sessionId, `Continue topic ${lesson!.topicIndex + 1}`, { filler: false });
    }
  }

  async handleText(
    sessionId: string,
    text: string,
    opts: { filler?: boolean; synthetic?: boolean; imageIds?: string[] } = {},
  ): Promise<void> {
    const live = this.live.get(sessionId);
    // Typed replacement must cut the in-flight answer, not sit behind turnQ.
    if (live && (live.turnActive || live.speaking || this.fillerAudible(live))) {
      await this.interruptSession(sessionId);
    }
    await this.enqueueTurn(sessionId, () => this.runTurn(sessionId, text, Date.now(), opts));
  }

  /** Serialize turns so concurrent STT/text cannot race on recentMessages. */
  private enqueueTurn(sessionId: string, work: () => Promise<void>): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live) return work();
    const run = live.turnQ.then(work, work);
    // ponytail: single FIFO per session; upgrade to AbortController-linked queue if backlog grows
    live.turnQ = run.catch(() => undefined);
    return run;
  }

  async interruptSession(sessionId: string): Promise<void> {
    const live = this.live.get(sessionId);
    live?.abort.abort();
    if (live) {
      this.cutSpeech(live);
      live.bargedAt = Date.now();
      const wasAudible = live.speaking || this.fillerAudible(live);
      if (this.fillerAudible(live)) {
        voiceLog("filler_interrupted", { sessionId });
      }
      this.clearFiller(live);
      // Invalidates any filler callback still queued for the turn being cut.
      live.turnId += 1;
      live.abort = new AbortController();
      live.speaking = false;
      live.turnActive = false;
      if (wasAudible) {
        // Client barge-in resends held PCM after this message — drop the old
        // capture and arm the echo window so speaker leak is not STT'd.
        invalidatePcm(live.pcm);
        live.chunks = [];
        live.preroll = [];
        live.pendingPcm = null;
        live.merged = false;
        live.unconfirmed = false;
        live.vad.reset();
        live.lastSpokeAt = Date.now();
      }
      // Thinking-only cancel: keep the utterance that triggered the abort so
      // endUtterance can enqueue the replacement turn.
    }
    const session = await this.memory.get(sessionId);
    if (session) {
      session.state = "INTERRUPTED";
      await this.memory.save(session);
    }
    live?.emit("ai_interrupted");
    // Only while the student really is speaking: after a tap on Interrupt and silence, this left
    // the screen on "Hearing you…" until the 45 s watchdog.
    if (live?.vad.active) live.emit("student_started_speaking");
  }

  async end(sessionId: string): Promise<void> {
    const session = await this.memory.get(sessionId);
    if (session) {
      session.state = "ENDED";
      await this.progress.endSession(sessionId, session.startedAt);
    }
    const live = this.live.get(sessionId);
    live?.abort.abort();
    if (live) this.cutSpeech(live);
    live?.lessonWait?.ctl.abort();
    if (live) this.clearFiller(live);
    this.filler.release(sessionId);
    live?.emit("session_ended");
    this.live.delete(sessionId);
    await this.ownership.release(sessionId);
    await this.rtc.close(sessionId);
    await this.memory.drop(sessionId);
  }

  /**
   * The student stopped in the middle of a sentence ("What is the…"): give them time to think.
   * Resolves early, as superseded, when they go on.
   */
  private async waitForMore(live: Live, superseded: () => boolean): Promise<void> {
    const until = live.pendingAt + config.unfinishedWaitMs;
    while (!superseded() && Date.now() < until && this.live.has(live.sessionId)) await new Promise((r) => setTimeout(r, 40));
  }

  private async handleUtterance(sessionId: string, pcm: Int16Array, gen = 0, continuation = false): Promise<void> {
    const live = this.live.get(sessionId);
    const superseded = () => gen > 0 && !!live && live.utterGen !== gen;
    if (superseded()) return;
    const t0 = Date.now();
    if (live) {
      live.clock = { start: live.pendingAt - config.vadHangMs, marks: [["silence", live.pendingAt]] };
      if (t0 - live.pendingAt > 20) mark(live.clock, "queue", t0);
    }
    // Don't emit ai_started_processing here — that marks "Composing" on the client.
    // Wait until runTurn (real LLM) so noise/empty STT never shows composing.
    const session = await this.memory.get(sessionId);
    if (!session) {
      live?.emit("ai_stopped_processing");
      live?.emit("voice_error", { message: MSG.sessionLost });
      return;
    }
    if (live) {
      // "I understood." moved the lesson on, then "Next." came: both are one reply to the step before.
      if (continuation && live.before) {
        Object.assign(session, live.before);
        // The first half may already be on screen with its own reply: both halves are answered as one now.
        for (let id = (live.beforeTurnId ?? live.turnId) + 1; id <= live.turnId; id++) live.emit("turn_replaced", { turnId: id });
      }
      live.beforeTurnId = live.turnId;
      live.before = structuredClone({ lesson: session.lesson, tutor: session.tutor, recentMessages: session.recentMessages });
    }
    session.state = "PROCESSING";
    await this.memory.save(session);

    const minSamples = Math.floor((PCM_SAMPLE_RATE * config.sttMinUtteranceMs) / 1000);
    if (pcm.length < minSamples || loudestRms(pcm) < config.sttMinSpeechRms) {
      session.state = "LISTENING";
      await this.memory.save(session);
      live?.emit("ai_stopped_processing");
      return;
    }

    let text = "";
    let confidence: number | undefined;
    let provider: string | undefined;
    const lastAssistant = [...(session.recentMessages || [])]
      .reverse()
      .find((t) => t.role === "assistant")?.content || "";
    // Waiting on a number: bias Whisper toward digits and repair "do" -> 2 afterwards.
    const expectNumber = expectsNumericAnswer(lastAssistant, session.scope.subject, session.tutor.awaitingAnswer);
    try {
      ({ text, confidence, provider } = await this.stt.transcribe(padShortClip(pcm, PCM_SAMPLE_RATE), {
        token: session.accessToken,
        subject: session.scope.subject,
        prompt: sttPrompt(session, { expectNumber }),
      }));
    } catch (err) {
      this.log.warn(`stt ${err}`);
      if (superseded()) return;
      await this.speak(sessionId, MSG.sttFail);
      return;
    }
    mark(live?.clock, "speech to text");
    voiceLog("stt", { sessionId, studentId: session.studentId, sttMs: Date.now() - t0, sttProvider: provider, sttConfidence: confidence });
    if (superseded()) return;
    text = stripTrailingStop(fixNumberHomophones(stripLeadIn(stripPromptLeak(postprocessTranscript(text, session.scope.subject), lastAssistant)), expectNumber));
    if (expectNumber && isPrimerEcho(text)) text = "";
    if (session.lesson && !session.lesson.paused) text = fixMisheardNames(text, session.lesson);
    // Words said over the tutor passed the client's speech check to cut it off: a short "Stop."
    // or "Forty nine." there is deliberate, not noise, even when Whisper is unsure of it.
    const afterBarge = !!live && Date.now() - live.bargedAt < BARGE_GRACE_MS;
    const command = agentModeOff(session) ? callCommand(text, session.speechRateOffset ?? 0) : null;
    const awaitingAnswer = afterBarge || session.tutor.awaitingAnswer || /\?\s*$/.test(lastAssistant.trim());
    const unsure = !command && isLowConfidenceShort(text, confidence, config.sttMinShortConfidence, { awaitingAnswer });
    if (unsure) voiceLog("utterance_dropped", { sessionId, sttConfidence: confidence });
    const echo = !!text && (isLikelyEcho(text, lastAssistant) || isShortQuestionEcho(text, lastAssistant));
    if (!text || unsure || !isMeaningfulTranscript(text, { awaitingAnswer }) || echo) {
      if (echo) voiceLog("utterance_dropped", { sessionId, dropReason: "echo" });
      session.state = "LISTENING";
      await this.memory.save(session);
      live?.emit("ai_stopped_processing");
      // Real speech was heard but not used: say so, or the student repeats blindly.
      if (text && (unsure || echo)) live?.emit("utterance_ignored", { reason: echo ? "echo" : "unclear" });
      return;
    }
    if (live && !command && soundsUnfinished(text)) {
      voiceLog("utterance_unfinished", { sessionId });
      await this.waitForMore(live, superseded);
      if (superseded()) return;
      mark(live.clock, "unfinished wait");
    }
    // Phase 3 #17: "slower", "repeat that", "stop" steer the call — no LLM, no misreading as a question.
    if (command) {
      live?.emit("transcript", userTranscriptCommitted(0, text));
      if (command.kind === "stop") {
        // "Hold on" mid-lesson is not an answer and not confusion: nothing moves, the tutor listens.
        voiceLog("call_stop", { sessionId });
        session.state = "LISTENING";
        await this.memory.save(session);
        await this.speak(sessionId, command.line);
        return;
      }
      if (command.kind === "rate") {
        session.speechRateOffset = command.offset;
        await this.memory.save(session);
        await this.speak(sessionId, command.line);
        return;
      }
      if (lastAssistant.trim()) {
        await this.speak(sessionId, lastAssistant);
        return;
      }
    }
    // Phase 3 #14: a reply to "Did you say 15?" settles the earlier, unsure transcript.
    const pending = session.pendingConfirm;
    if (pending) {
      session.pendingConfirm = undefined;
      await this.memory.save(session);
      const reply = confirmReply(text);
      if (reply === "yes") {
        await this.runTurn(sessionId, pending.text, t0);
        return;
      }
      if (reply === "no") {
        // "No, I said fifty" carries the right answer; a bare "no" needs a repeat.
        const rest = text.replace(/^\W*(?:no|nope|nah|not that|wrong|that's wrong)\W*(?:i said|i meant)?\W*/i, "").trim();
        if (rest && isMeaningfulTranscript(rest)) {
          await this.runTurn(sessionId, rest, t0);
        } else {
          await this.speak(sessionId, pending.kind === "answer" ? "Okay, tell me your answer again." : "Okay, please ask me again.");
        }
        return;
      }
    } else {
      const confirmKind = agentModeOff(session)
        ? needsConfirmation(text, confidence, { awaitingAnswer: session.tutor.awaitingAnswer })
        : null;
      if (confirmKind) {
        voiceLog("stt_confirm", { sessionId, sttConfidence: confidence, dropReason: `confirm_${confirmKind}` });
        session.pendingConfirm = { text, kind: confirmKind };
        await this.memory.save(session);
        live?.emit("transcript", userTranscriptCommitted(0, text));
        await this.speak(sessionId, confirmationLine(text, confirmKind));
        return;
      }
    }
    await this.runTurn(sessionId, text, t0);
  }

  /** Fixed-line TTS greet for Ask AI — does not call student_assistant. */
  speakAssistantGreeting(sessionId: string): Promise<void> {
    // Queued like a turn: run alongside the first question and its beginSpeech would abort that turn.
    return this.enqueueTurn(sessionId, () => this.greet(sessionId));
  }

  private async greet(sessionId: string): Promise<void> {
    const text = "Hi! Ask me anything about school or the platform.";
    const live = this.live.get(sessionId);
    const session = await this.memory.get(sessionId);
    if (!session) return;
    live?.emit("transcript", assistantTranscript(0, text));
    const greetTurn: ChatTurn = { role: "assistant", content: text };
    session.recentMessages = [...session.recentMessages, greetTurn].slice(-14);
    await this.memory.save(session);
    await this.speak(sessionId, text);
  }

  async runTurn(
    sessionId: string,
    utterance: string,
    t0 = Date.now(),
    opts: { filler?: boolean; synthetic?: boolean; lessonReady?: TopicLessonPayload; imageIds?: string[] } = {},
  ): Promise<void> {
    const live = this.live.get(sessionId);
    const session = await this.memory.get(sessionId);
    if (!session) {
      live?.emit("voice_error", { message: MSG.sessionLost });
      return;
    }
    session.state = "THINKING";
    await this.memory.save(session);
    live?.emit("ai_started_processing");

    if (session.agentMode) {
      await this.runAssistantTurn(sessionId, utterance, t0, opts);
      return;
    }

    if (live) live.turnActive = true;
    const clock: Clock = live?.clock ?? { start: t0, marks: [] }; // typed: counted from the message
    if (live) live.clock = clock;
    let backendSteps: Record<string, number> | undefined;

    const history = session.recentMessages;
    const chapterName = session.scope.chapterNames[0] || session.scope.chapter || "";
    const followup = followupIntent(utterance);
    if (asksForShortAnswers(utterance)) session.prefersShort = true;
    const replyIntent = classifyReplyIntent(utterance, session.tutor.awaitingAnswer);
    const dialogueAct = dialogueActForUtterance(utterance, session.tutor.awaitingAnswer);
    // Leaving with questions still open: give the answers rather than leave them hanging.
    let closingReveal = "";
    if (replyIntent === "CLOSING" && session.tutor.awaitingAnswer) {
      closingReveal = revealOpenAnswers(session.tutor.quiz);
      setQuiz(session, []);
    }
    let action = decideAction({
      utterance,
      awaitingAnswer: session.tutor.awaitingAnswer,
      turnsSinceCheck: session.tutor.turnsSinceCheck,
    });
    let ragFollowup: NestFollowupIntent | string = followup;
    if (action === "SIMPLIFY" || replyIntent === "DONT_KNOW") ragFollowup = "simplify";
    /** SymPy answer FastAPI computed for a check question its reply ended on. */
    let checkExpected = "";

    // Owned by this turn: interruptSession swaps in a fresh controller, so the
    // captured signal is the only way to tell "my work was cancelled" apart
    // from "a later turn started".
    const signal = live?.abort.signal;
    // Armed here, never awaited: the answer pipeline below starts on this same
    // tick, so the filler costs the real reply nothing.
    let turnId = 0;
    if (live) {
      turnId = ++live.turnId;
      live.answerAudioStarted = false;
      live.turnStartedAt = t0;
      live.turnUtterance = opts.synthetic ? "" : utterance;
      if (!opts.synthetic) {
        live.emit("transcript", userTranscriptPending(turnId, utterance));
      }
      if (opts.filler !== false) {
        const plan = resolveFillerPlan({
          utterance,
          action,
          followup,
          quizPending: session.tutor.awaitingAnswer,
          currentConcept: session.tutor.currentConcept || session.currentTopic,
          chapter: chapterName,
        });
        if (!plan.skip) {
          this.armFiller(live, turnId, plan, session.accessToken);
        }
      }
    }

    const speech: SpeechStream = {
      dispatched: 0,
      begun: false,
      failed: false,
      misses: 0,
      queue: Promise.resolve(),
      signal,
      turnId,
      spokenText: "",
      holdPanel: session.tutor.awaitingAnswer && !isTeachRequest(utterance),
    };
    let reply = "";
    /** Spoken after the streamed answer; never re-speaks what already went out. */
    let tail = "";
    let grade: AnswerGrade | undefined;
    let ragMs = 0;
    let retrievedIds: string[] = [];
    let pages: number[] = [];
    const recall = isRecallQuestion(utterance);
    /** Lesson question asked again after a side question was answered. */
    let lessonResume = "";
    /** Asked of the chat instead of the utterance ("one more" does not say of what). */
    let lessonAsk = "";
    let lessonHandled = false;
    /** The front tutor's reply to small talk; the textbook, labs and quizzes stay out of it. */
    let smallTalk = "";
    /** The card tutor's turn, for a chapter that has lesson cards. */
    let cards: CardTurn | null = null;

    try {
      const oldLessonRuns = !!live?.lessonWait || (!!session.lesson && !session.lesson.paused && session.lesson.phase !== "done");
      if (config.cardTutor && !opts.synthetic && !opts.imageIds?.length && !opts.lessonReady && !recall && !oldLessonRuns) {
        cards = await this.askCards(session, live, utterance, signal, turnId);
        if (cards) {
          session.cards = cards.state ?? undefined;
          // The cards ask and mark their own questions; old quizzes and labs stay out of it.
          if (session.tutor.awaitingAnswer) setQuiz(session, []);
          action = cards.kind === "look" ? "EXPLAIN" : "CONTINUE_LESSON";
          ragFollowup = "none";
          speech.holdPanel = true; // only the card's own picture
        }
      }
      // Graded up front so a statement about something else ("India became independent
      // in 1956") is answered normally instead of being marked a wrong quiz answer.
      let quizGrades: QuizGrade[] | null = null;
      if (action === "EVALUATE" && !recall) {
        const open = openQuizIndexes(session.tutor.quiz);
        quizGrades =
          replyIntent === "DONT_KNOW"
            ? [{ index: open[0], grade: "INCORRECT" as AnswerGrade }]
            : await this.evaluator.gradeQuiz(session.tutor.quiz, open, utterance);
        if (isNotAnAnswer(quizGrades)) {
          action = "EXPLAIN";
          quizGrades = null;
        }
      }
      // Questions about the conversation are answered from the transcript, not
      // the chapter. Must come before EVALUATE and the rewriter: "what did I
      // ask before?" is neither an answer to grade nor a retrieval query, and
      // the rewriter would turn it into one.
      //
      // This wins even while awaiting an answer — "what was the question
      // again?" must not be graded as a wrong answer. awaitingAnswer is left
      // set, so the tutor still expects the real answer next turn.
      // Topic lesson mode: "start topic 4" / "next topic" / "Explain <topic title>" opens a
      // step-by-step lesson; while one runs, replies are its answers, commands or side questions.
      // Lesson mode opens a topic for any question, so small talk is looked for first. A running
      // lesson reads its own answers and passes small talk on to the chapter tutor (a second check cost 1 to 2 s).
      // Otherwise the chapter tutor answers small talk itself, as fast as this check would take.
      const frontFits =
        config.frontTutor && session.replyMode === "lesson" && !opts.synthetic && !opts.imageIds?.length && !recall &&
        !cards && !session.tutor.awaitingAnswer && (action === "ANSWER" || action === "EXPLAIN");
      const lessonRuns = !!live?.lessonWait || (!!session.lesson && !session.lesson.paused && session.lesson.phase !== "done");
      if (frontFits && !lessonRuns && !isTopicRequest(utterance)) {
        smallTalk = await this.askFront(session, live, utterance, signal, turnId);
      }
      const lessonOut =
        !cards && !recall && !smallTalk && (!opts.synthetic || opts.lessonReady)
          ? await this.lessonTurn(session, utterance, live, speech, turnId, signal, opts.lessonReady)
          : null;
      if (lessonOut && "resume" in lessonOut) {
        lessonResume = lessonOut.resume;
        lessonAsk = lessonOut.ask || "";
        (session as VoiceSession & { lessonContext?: string }).lessonContext = lessonOut.lessonContext;
      }
      if (lessonRuns) mark(clock, "lesson");
      if (cards?.resume) lessonResume = cards.resume;
      if (cards && cards.kind !== "look") {
        lessonHandled = true;
        reply = cards.say;
        mark(clock, "answer");
        this.streamSay(live, session, speech, reply);
        speech.holdPanel = false;
        if (cards.show) this.emitMathLesson(live, speech, signal, cards.show, "");
      } else if (lessonOut && "reply" in lessonOut) {
        lessonHandled = true;
        action = lessonOut.action;
        reply = lessonOut.reply;
        tail = lessonOut.tail;
        if (session.tutor.awaitingAnswer) setQuiz(session, []);
      } else if (smallTalk) {
        action = "ANSWER";
        reply = smallTalk;
        mark(clock, "answer");
        this.streamSay(live, session, speech, smallTalk);
      } else if (recall) {
        action = "RECALL";
        reply = await this.recall.answer(utterance, history, session.summary, session.studentLog);
      } else if (dialogueAct && !cards && action !== "EVALUATE" && !lessonAsk) {
        // LLM-first: closing / ack / intro — skip rewriter + chapter RAG.
        // Not used while EVALUATE is active ("yes" must still be graded).
        action = "ANSWER";
        // "My name is Ravi", "bye": nothing to explore. "Okay" only when one was just offered.
        const offer = history.filter((t) => t.role === "assistant").at(-1)?.content ?? "";
        if (dialogueAct !== "ack" || !OFFERS_TO_SHOW.test(offer)) speech.holdPanel = true;
        if (closingReveal) this.streamSay(live, session, speech, closingReveal);
        const rag = await this.streamRag({
          session,
          live,
          speech,
          signal,
          query: utterance,
          guardNotFound: false,
          followup: "none",
          dialogueAct,
          imageIds: opts.imageIds,
        });
        ragMs = rag.ms;
        retrievedIds = rag.retrievedIds;
        pages = rag.pages;
        reply = `${closingReveal} ${rag.answer}`.trim();
        if (rag.voiceMeta) this.applyVoiceMeta(session, rag.voiceMeta, live);
        backendSteps = rag.voiceMeta?.timing;
        checkExpected = rag.voiceMeta?.quiz_expected || "";
        if (!reply) reply = MSG.didntCatch;
      } else if (action === "START_QUIZ" && !lessonAsk) {
        // Questions come from this session's transcript only — no chapter retrieval,
        // so no unrelated figures and no out-of-context questions.
        const quiz = await this.questions.quizFromSession(
          history,
          session.summary,
          session.figures,
          quizCount(utterance) ?? 3,
        );
        if (!quiz.length) {
          action = "ANSWER";
          reply = MSG.quizNothingYet;
        } else {
          setQuiz(session, quiz);
          session.tutor.turnsSinceCheck = 0;
          action = "ASK_QUESTION";
          reply = quizIntro(quiz);
          const figs = quiz.flatMap((q) => (q.figure ? [q.figure] : []));
          if (live && figs.length) live.emit("related_images", { images: figs, turnId });
          live?.emit("question_generated", { question: quiz[0].question, count: quiz.length });
        }
      } else if (action === "EVALUATE") {
        const result = applyQuizGrades(session.tutor.quiz, quizGrades || []);
        setQuiz(session, result.quiz);
        for (const o of result.outcomes) {
          if (o.grade === "CORRECT") session.tutor.consecutiveCorrect += 1;
          if (o.grade === "INCORRECT") session.tutor.consecutiveIncorrect += 1;
        }
        const next = nextDifficulty({
          difficulty: session.tutor.difficulty,
          consecutiveCorrect: session.tutor.consecutiveCorrect,
          consecutiveIncorrect: session.tutor.consecutiveIncorrect,
          simplifyRequested: followup === "simplify",
        });
        session.tutor.difficulty = next.difficulty;
        session.tutor.consecutiveCorrect = next.consecutiveCorrect;
        session.tutor.consecutiveIncorrect = next.consecutiveIncorrect;
        grade = result.outcomes[0]?.grade;
        action =
          result.next < 0
            ? "CONTINUE_LESSON"
            : grade === "CORRECT" || grade === "PARTIALLY_CORRECT"
              ? "ASK_QUESTION"
              : "GIVE_HINT";
        for (const o of result.outcomes) {
          void this.progress.recordGrade({
            studentId: session.studentId,
            classLevel: session.scope.classLevel,
            subject: session.scope.subject,
            chapter: session.scope.chapterNames[0] || "",
            topic: result.quiz[o.index].question,
            grade: o.grade,
            difficulty: session.tutor.difficulty,
            sessionId,
          });
        }
        live?.emit("answer_evaluated", { grade, action, difficulty: session.tutor.difficulty });
        // A hint has to point at something on screen: re-show the figure it refers to.
        const figs = result.outcomes.flatMap((o) => {
          const f = result.quiz[o.index].figure;
          return f && !result.quiz[o.index].done ? [f] : [];
        });
        if (live && figs.length) live.emit("related_images", { images: figs, turnId });
        // Grounded on the fixed verdicts only — no chapter retrieval to reinterpret the answer.
        reply = await this.evaluator.quizFeedback({
          quiz: result.quiz,
          outcomes: result.outcomes,
          next: result.next,
          student: utterance,
          classLevel: session.scope.classLevel,
          lesson: history
            // A reply to a child in danger is no lesson: "36." was marked with "I am glad you told me".
            .filter((t) => t.role === "assistant" && !/childline/i.test(t.content))
            .slice(-2)
            .map((t) => t.content)
            .join(" "),
        });
      } else if (action === "OUT_OF_SCOPE" && !lessonAsk) {
        reply = MSG.outOfScope(session.scope.classLevel, session.scope.subject);
      } else {
        // A multi-question quiz survives a side question; a single check-in or a refusal drops it.
        const keepQuiz = session.tutor.awaitingAnswer && session.tutor.quiz.length > 1 && action !== "ANSWER";
        if (session.tutor.awaitingAnswer && !keepQuiz) setQuiz(session, []);
        const rag = await this.streamRag({
          session,
          live,
          speech,
          signal,
          query: lessonAsk || utterance,
          guardNotFound: true,
          dropClosing: !!lessonResume,
          followup: lessonAsk ? "none" : ragFollowup,
          imageIds: opts.imageIds,
        });
        ragMs = rag.ms;
        retrievedIds = rag.retrievedIds;
        pages = rag.pages;
        reply = rag.answer;
        if (rag.voiceMeta) this.applyVoiceMeta(session, rag.voiceMeta, live);
        backendSteps = rag.voiceMeta?.timing;
        checkExpected = rag.voiceMeta?.quiz_expected || "";
        if (!reply) reply = MSG.ragFail;
        // Only swap in the canned refusal while nothing has been spoken yet.
        // Once sentences are on the wire, rewriting `reply` would leave the
        // transcript and the stored history saying something the student
        // never heard — and history is what the next turn retrieves against.
        if (speech.dispatched === 0 && NOT_IN_CHAPTER.test(reply)) {
          action = "OUT_OF_SCOPE";
          reply = MSG.notInTextbook;
        }
        session.tutor.currentConcept =
          topicFromQuestion(utterance) || session.tutor.currentConcept;
        session.currentTopic = session.tutor.currentConcept;
        if (followup === "simplify") action = "SIMPLIFY";
        if (followup === "example") action = "PROVIDE_EXAMPLE";
        if (replyIntent === "DONT_KNOW") action = "SIMPLIFY";
        if (keepQuiz) {
          const left = openQuizIndexes(session.tutor.quiz);
          tail = `We still have question ${left[0] + 1} left: ${session.tutor.quiz[left[0]].question}`;
          reply = `${reply} ${tail}`;
        }
      }

      if (lessonResume && reply) {
        tail = tail ? `${tail} ${lessonResume}` : lessonResume;
        reply = `${reply} ${lessonResume}`;
        delete (session as VoiceSession & { lessonContext?: string }).lessonContext;
      }
      // The lesson asks its own questions: no extra check-ins while one is running.
      const inLesson = !!cards || lessonHandled || (!!session.lesson && !session.lesson.paused && session.lesson.phase !== "done");

      session.tutor.turnsSinceCheck += 1;
      const skipScriptedQuiz =
        inLesson ||
        replyIntent === "CLOSING" ||
        replyIntent === "DONT_KNOW" ||
        !!dialogueAct ||
        !!smallTalk ||
        action === "SIMPLIFY" ||
        isBareAcknowledgement(utterance);
      const scriptedQuiz =
        !skipScriptedQuiz &&
        !config.naturalCheckins &&
        afterExplainShouldCheck(session.tutor, reply, action);
      if (scriptedQuiz) {
        const q = await this.questions.fromTextbook(
          session.tutor.currentConcept || session.scope.subject,
          reply,
          session.tutor.difficulty,
        );
        const check = `Can I ask you a quick question to check your understanding? ${q.question}`;
        tail = tail ? `${tail} ${check}` : check;
        reply = `${reply.replace(/\?+$/, "")} ${check}`;
        setQuiz(session, [{ question: q.question, expected: q.expected, attempts: 0, done: false }]);
        session.tutor.turnsSinceCheck = 0;
        action = "ASK_QUESTION";
        live?.emit("question_generated", { question: q.question });
      } else if (
        !inLesson &&
        !session.tutor.awaitingAnswer &&
        replyIntent !== "CLOSING" &&
        // CONTINUE_LESSON included: quiz feedback often moves on with "Now try 7 plus 8 plus 9?",
        // and that one must be graded too (only ever tracked with an answer key).
        !["OUT_OF_SCOPE", "RECALL"].includes(action)
      ) {
        // The LLM often asks its own check-in ("what would 2^4 be? Just guess!") —
        // track it so the next reply is graded instead of treated as a new question.
        // Only with an answer key: without one, an unrelated next statement got graded "wrong".
        // FastAPI's SymPy key only reads the question sentence; "Let's try adding 4 plus 5
        // plus 6. What do you get?" has the sum one sentence earlier, so work it out here.
        if (!checkExpected.trim()) checkExpected = arithmeticAnswer(reply);
        const asked = checkExpected.trim() ? pendingQuestion(reply) : "";
        const question = asked ? arithmeticQuestionText(reply, asked) : "";
        if (question) {
          setQuiz(session, [{ question, expected: checkExpected, attempts: 0, done: false }]);
          session.tutor.turnsSinceCheck = 0;
        }
      }

      session.tutor.action = action;

      // Discarded/barged-in turns must not pollute conversation history.
      if (!turnStillActive(signal, turnId, live?.turnId)) {
        voiceLog("turn_discarded", {
          sessionId,
          tutorAction: action,
          isRecall: recall,
        });
        await this.discardTurn(live, session, speech, turnId, opts, utterance);
        return;
      }

      if (!opts.synthetic && live) {
        live.emit("transcript", userTranscriptCommitted(turnId, utterance));
      }

      const turn: ChatTurn = { role: "assistant", content: reply };
      speech.turn = turn;
      const turns: ChatTurn[] = opts.synthetic
        ? // Internal greet prompt is not a student utterance.
          [...history, turn]
        : [...history, { role: "user", content: utterance }, turn];
      session.recentMessages = turns;
      if (!opts.synthetic) session.studentLog = appendStudentLog(session.studentLog, utterance);
      await this.memory.save(session);

      voiceLog("turn", {
        sessionId,
        conversationId: session.conversationId,
        studentId: session.studentId,
        classLevel: session.scope.classLevel,
        subject: session.scope.subject,
        ragMs,
        totalMs: Date.now() - t0,
        retrievedIds,
        retrievedPages: pages,
        tutorAction: action,
        evaluation: grade,
        ttfaMs: live?.answerAudioStarted ? live.ttfaMs : undefined,
        streamed: speech.dispatched > 0,
        fillerCohort: live?.fillerCohort,
        isRecall: recall,
        synthetic: Boolean(opts.synthetic),
      });

      if (speech.dispatched > 0) {
        speech.transcriptAction = action;
        speech.transcriptFinal = true;
        // Publish the full reply as soon as we have it so a late TTS failure
        // cannot leave the UI stuck on a partial spoken prefix.
        live?.emit(
          "transcript",
          speech.displayText
            ? formattedAssistantTranscript(turnId, speech.displayText)
            : assistantTranscript(turnId, reply, action),
        );
        if (tail) this.streamSay(live, session, speech, tail);
        await this.finishSpeech(live, session, speech);
      } else {
        await this.speak(sessionId, reply, { turnId, signal, action, turn });
      }
      this.saveTurn(live, session, opts.synthetic ? "" : utterance, turn, turnStillActive(signal, turnId, live?.turnId));
      void this.foldLater(live, session);
    } catch (err) {
      this.log.warn(`turn ${err}`);
      if (signal?.aborted) {
        await this.discardTurn(live, session, speech, turnId, opts, utterance);
        return;
      }
      session.state = "ERROR";
      await this.memory.save(session);
      live?.emit("voice_error", { message: MSG.llmFail, recoverable: true });
      await this.speak(sessionId, MSG.llmFail);
    } finally {
      // A turn that ends without ever emitting audio (TTS threw) would
      // otherwise leave the timer armed to speak over the next one.
      if (live) {
        live.turnActive = false;
        live.clock = undefined;
        this.clearFiller(live);
      }
      if (!opts.synthetic && clock.marks.some(([step]) => step === "voice")) {
        const line = timeline(clock, backendSteps);
        this.log.log(`timeline ${smallTalk ? "small talk" : action}: ${line}`);
        if (this.timelineFile) {
          void appendFile(this.timelineFile, `${new Date().toISOString()} ${smallTalk ? "small talk" : action}: ${line}\n`).catch(() => undefined);
        }
      }
    }
  }

  /** The card tutor's turn, or null when this chapter has no cards (or they are finished) and the old tutor answers. */
  private async askCards(
    session: VoiceSession,
    live: Live | undefined,
    utterance: string,
    signal: AbortSignal | undefined,
    turnId: number,
  ): Promise<CardTurn | null> {
    const turn = await this.rag.cards({
      token: session.accessToken,
      query: utterance,
      scope: session.scope,
      history: session.recentMessages,
      state: session.cards,
      signal,
    });
    mark(live?.clock, "card tutor");
    if (turn.kind === "wait" && live?.pendingPcm) {
      // Spoken and cut short: words that follow join these and replace this turn.
      await this.waitForMore(live, () => !turnStillActive(signal, turnId, live.turnId));
      mark(live.clock, "unfinished wait");
    }
    if (signal?.aborted) throw new Error("turn cut");
    if (turn.kind === "off") return null;
    this.log.log(`card tutor ${turn.move} on ${turn.state?.card || "no card yet"}`);
    return turn;
  }

  /** The front tutor's reply when the words are only small talk, else "" and the full tutor answers. */
  private async askFront(
    session: VoiceSession,
    live: Live | undefined,
    utterance: string,
    signal: AbortSignal | undefined,
    turnId: number,
  ): Promise<string> {
    const turn = await this.rag.front({
      token: session.accessToken,
      query: utterance,
      scope: session.scope,
      history: session.recentMessages,
      signal,
    });
    mark(live?.clock, "front tutor");
    if (turn.kind === "wait" && live && live.pendingPcm) {
      // Spoken and cut short: words that follow join these and replace this turn.
      await this.waitForMore(live, () => !turnStillActive(signal, turnId, live.turnId));
      mark(live.clock, "unfinished wait");
    }
    if (signal?.aborted) throw new Error("turn cut");
    return turn.kind === "say" ? turn.say : "";
  }

  /**
   * One turn of topic lesson mode, or null when this turn is not part of a lesson.
   * {resume} = answer the side question normally, then ask the lesson question again.
   */
  /**
   * Mark a lesson answer. A plain number is compared by code; everything else goes to the backend's
   * checker (the one text chat uses). Voice's own small model once passed "Person 2 opens all
   * lockers" for "Toggles every 2nd locker", so it is only the backup. UNCERTAIN = not checked.
   */
  private async markCheck(
    session: VoiceSession,
    check: { question: string; expected: string },
    answer: string,
    lesson: string,
    signal?: AbortSignal,
  ): Promise<{ grade: AnswerGrade; why: string }> {
    const exact = gradeNumeric(check.expected, answer, check.question);
    if (exact && exact !== "INCORRECT") return { grade: exact, why: "" };
    const r = await this.rag.gradeLesson(session.accessToken, { ...check, answer, lesson }, signal);
    // A wrong number stays wrong; the backend only adds what went wrong in the working.
    if (exact) return { grade: exact, why: r?.grade === "INCORRECT" ? r.why || "" : "" };
    if (r?.grade && r.grade !== "UNCERTAIN") return { grade: r.grade as AnswerGrade, why: r.why || "" };
    return { grade: await this.evaluator.grade(check.expected, answer, check.question, { spokenCheck: true, lesson }), why: "" };
  }

  /** A second wrong answer: the idea taught another way with a new question. Null = give the answer. */
  private async teachAgain(session: VoiceSession, s: LessonState, answer: string, signal?: AbortSignal): Promise<TeachAgain | null> {
    if (s.attempts !== 1 || mainAnswered(s, answer)) return null;
    const check = activeCheck(s);
    return this.rag.teachAgain(
      session.accessToken, session.scope, { question: check.question, expected: check.answer, answer, lesson: taughtText(s) }, signal,
    );
  }

  /** Points covered by an explain-back or test answer: the backend's checker, then voice's own. */
  private async markPoints(session: VoiceSession, question: string, points: string[], answer: string, signal?: AbortSignal) {
    const r = points.length ? await this.rag.gradeLesson(session.accessToken, { question, points, answer }, signal) : null;
    if (!Array.isArray(r?.covered)) return this.evaluator.gradePoints(question, points, answer);
    const covered = r.covered;
    return {
      covered,
      missed: points.filter((_, i) => !covered.includes(i)),
      notAnswer: !covered.length && (!!r.not_answer || endsWithQuestion(answer)),
    };
  }

  private async lessonTurn(
    session: VoiceSession,
    utterance: string,
    live: Live | undefined,
    speech: SpeechStream,
    turnId: number,
    signal: AbortSignal | undefined,
    /** The lesson the background build finished: it starts by itself, and is not fetched again. */
    lessonReady?: TopicLessonPayload,
  ): Promise<
    | { reply: string; tail: string; action: TutorAction }
    | { resume: string; lessonContext: string; ask?: string }
    | null
  > {
    // Normal reply toggle: no lesson starts or runs; a paused one waits for the switch back.
    if (session.replyMode === "normal") {
      // Switched to Normal reply before the lesson was ready: do not keep trying to start it.
      if (lessonReady) this.stopLessonWait(live, session);
      return null;
    }
    const lesson = session.lesson;
    const active = !!lesson && !lesson.paused && lesson.phase !== "done";
    // "3" right after "Which topic should we start with?" picks topic 3.
    if (!active) {
      const lastTutor = [...(session.recentMessages || [])].reverse().find((m) => m.role === "assistant")?.content || "";
      utterance = topicPick(utterance, lastTutor) ?? utterance;
    }

    // Back after an earlier call: "continue" means the lesson they were in.
    if (!active && session.lessonPlace && wantsToContinue(utterance)) utterance = `Continue topic ${session.lessonPlace.topicIndex + 1}`;
    if (isTopicRequest(utterance) && startsOver(utterance)) session.lessonPlace = undefined;

    // "Can you list out the topics?" is answered with the list, not read as a question about one.
    // So is "summarize this chapter"; in a lesson, its question is asked again afterwards.
    if (!lessonReady && (isTopicsListRequest(utterance) || isChapterSummaryRequest(utterance)) && !isExplicitTopicRequest(utterance))
      return active && lesson ? { resume: resumePrompt(lesson), lessonContext: lessonContextForChat(lesson) } : null;
    // "can you hear me?" / "how are you": the chat answers, and an open lesson question is asked again.
    if (!lessonReady && (active && lesson ? isLessonSmallTalk(lesson, utterance) : isSmallTalk(utterance)))
      return active && lesson ? { resume: resumePrompt(lesson), lessonContext: lessonContextForChat(lesson) } : null;
    // "Next step or more examples?" was asked: read the reply before anything else can claim it.
    const choice = active && lesson?.phase === "ready" ? stepChoice(utterance) : null;

    const waiting = lessonReady ? undefined : live?.lessonWait;
    if (waiting && !active && !isTopicRequest(utterance) && isWaitingRemark(utterance)) {
      return { reply: lessonStatusSpeech(this.waitCard(waiting)), tail: "", action: "ANSWER" };
    }

    // "I want to give the answer for 1,2,3,4: 1+2-3-4" is an answer, not a topic: it is checked,
    // with the lesson they were in picked up again (live test 2026-12-23: it reopened step 1).
    if (!active && !lessonReady && !isTopicRequest(utterance) && offersAnswer(utterance)) {
      const place = waiting ? undefined : session.lessonPlace;
      const saved = place
        ? await this.rag.topicLesson({ token: session.accessToken, scope: session.scope, topicIndex: place.topicIndex, signal })
        : null;
      const state = saved ? startLesson(saved) : null;
      const at = state ? resumeAtPlace(state, place) : null;
      if (!at || signal?.aborted) return null;
      session.lesson = at;
      session.lessonPlace = undefined;
      const marked = answeredEarlier(at, utterance);
      if (marked) return this.lessonReply(session, live, speech, turnId, marked, "");
      live?.emit("lesson_step", { turnId, card: lessonCard(at) });
      return { resume: resumePrompt(at), lessonContext: lessonContextForChat(at) };
    }

    // A plain sum ("what is 7 times 8") is answered; it opens no lesson.
    if (!active && !lessonReady && !isTopicRequest(utterance) && arithmeticAnswer(`${utterance}?`)) return null;
    // "go to part 3" / "teach me square roots" inside the lesson that has that part.
    const part = active && lesson && !lessonReady ? partAsked(lesson, utterance) : null;
    if (part != null) return this.lessonReply(session, live, speech, turnId, goToPart(lesson!, part), "");
    const lessonMode = session.replyMode === "lesson" && !active;
    if ((!choice && isTopicRequest(utterance) && !(active && isStepRequest(utterance))) || lessonMode) {
      // Lesson mode: an ordinary question ("what is urbanisation?") opens the topic that teaches it.
      const resolved = lessonReady ?? await this.rag.topicLesson({
        token: session.accessToken,
        scope: session.scope,
        topicRef: studentWords(utterance),
        currentIndex: lesson?.topicIndex,
        resolveOnly: true,
        // While a picked lesson is being built, a question is just answered: it must not
        // replace the pick with another topic.
        matchContent: lessonMode && !waiting,
        signal,
      });
      if (resolved) {
        if (waiting && waiting.card.topicIndex === resolved.topic_index) {
          return { reply: lessonStatusSpeech(this.waitCard(waiting)), tail: "", action: "ANSWER" };
        }
        // The same topic again ("continue topic 4") resumes where the student left off.
        if (lesson && lesson.topicIndex === resolved.topic_index && lesson.phase !== "done" && !startsOver(utterance)) {
          const resumed: LessonState = { ...lesson, paused: false } as LessonState;
          session.lesson = resumed;
          this.stopLessonWait(live, session);
          if (resolved.start_step != null && resolved.start_step < resumed.plan.steps.length)
            return this.lessonReply(session, live, speech, turnId, goToPart(resumed, resolved.start_step), "");
          const say =
            resumed.phase === "check" ? `Let's continue topic ${resumed.topicIndex + 1}. ${stepSpeech(resumed)}` : resumePrompt(resumed);
          return this.lessonReply(session, live, speech, turnId, { state: resumed, say, showFigures: true }, "");
        }
        const title = lessonOpening(resolved.topic_index, resolved.topic_title);
        const opening = lessonReady ? title.replace(/^Sure!/, "Your lesson is ready!") : title;
        this.streamSay(live, session, speech, opening);
        // Fetching a ready lesson again could be slow: the student heard "I'm preparing this lesson
        // now" and "Your lesson is ready!" twice (live voice test 2026-12-23).
        const opened = lessonReady ? null : await this.openLesson(live, session, resolved.topic_index, resolved.topic_title, signal);
        const payload = lessonReady ?? opened?.result?.lesson;
        const state = payload ? startLesson(payload) : null;
        if (!state) {
          const card: LessonBuildCard = opened?.card ?? {
            topicIndex: resolved.topic_index, topicTitle: resolved.topic_title, status: "failed", percent: 0, stage: "", readyTopics: [],
          };
          if (lessonReady) this.stopLessonWait(live, session);
          voiceLog(`lesson_${card.status}`, { sessionId: session.id, topic: resolved.topic_title });
          const say = lessonWaitSpeech(card);
          return { reply: `${opening} ${say}`, tail: speech.dispatched > 0 ? say : "", action: "ANSWER" };
        }
        // Cut off by the student: the background wait still starts the lesson afterwards.
        if (!signal?.aborted) this.stopLessonWait(live, session);
        this.prefetchTopic(session, state.topicIndex + 1);
        voiceLog("lesson_start", { sessionId: session.id, topic: state.topicTitle, steps: state.plan.steps.length });
        const first = openingOutcome(state, session.lessonPlace, resolved.start_step);
        if (session.lessonPlace?.topicIndex === state.topicIndex) session.lessonPlace = undefined;
        return this.lessonReply(session, live, speech, turnId, first, opening);
      }
    }
    // Topic just finished: "answers of the 3 questions" / "first question" mean the practice test.
    if (lesson && !lesson.paused && lesson.phase === "done") {
      const which = testRecallRequest(utterance);
      if (which !== null) return this.lessonReply(session, live, speech, turnId, testAnswers(lesson, which), "");
    }
    if (waiting && !active) return null;
    // No topic of this chapter teaches it ("who is the prime minister?"): the chat answers it.
    if (lessonMode && isExplicitTopicRequest(utterance)) return { reply: WHICH_TOPIC_SPEECH, tail: "", action: "ASK_QUESTION" };
    if (!active || !lesson) return null;

    if (isBack(utterance)) {
      return this.lessonReply(session, live, speech, turnId, { state: lesson, say: `Welcome back! ${resumePrompt(lesson)}`, showFigures: false }, "");
    }
    const cmd = lessonCommand(utterance);
    if (cmd === "stop" || choice === "stop") {
      session.lesson = { ...lesson, paused: true };
      live?.emit("lesson_step", { turnId, card: null });
      const say = `Okay, we'll pause here. You were on step ${lesson.step + 1} of topic ${lesson.topicIndex + 1}. Say "continue topic ${lesson.topicIndex + 1}" whenever you want to carry on.`;
      return { reply: say, tail: "", action: "ANSWER" };
    }
    if (cmd === "list_steps" || cmd === "roadmap") {
      return this.lessonReply(session, live, speech, turnId, listStepsOutcome(lesson), "");
    }
    if (cmd === "jump") {
      const idx = parseJumpStep(utterance);
      if (idx != null) return this.lessonReply(session, live, speech, turnId, jumpToStep(lesson, idx), "");
    }

    const resumeSide = (): { resume: string; lessonContext: string } => ({
      resume: resumePrompt(lesson),
      lessonContext: lessonContextForChat(lesson),
    });

    const moreExamples = () => ({ ...resumeSide(), ask: moreExamplesAsk(lesson, utterance) });
    // "summarize": the chat sums up the step, it is not an answer.
    if (cmd === "summary" && (lesson.phase === "check" || lesson.phase === "ready")) return resumeSide();

    const earlier = answeredEarlier(lesson, utterance);
    if (earlier) return this.lessonReply(session, live, speech, turnId, earlier, "");

    let out: LessonOutcome | null = null;
    switch (lesson.phase) {
      case "hook":
        if (cmd === "next") out = afterHook(lesson, "Okay, let's start.");
        else if (cmd === "repeat") out = hookAgain(lesson);
        else if (isDontKnow(utterance)) out = afterHook(lesson, stuckLead(lesson));
        else if (looksLikeSideQuestion(utterance)) return resumeSide();
        else out = afterHook(lesson, openLead(utterance));
        break;
      case "check": {
        if (lesson.askFirstPending) {
          if (cmd === "next") out = afterAskFirst(lesson, "Okay, let's find out.");
          else if (cmd === "repeat" || cmd === "example" || cmd === "hint") out = afterAskFirst(lesson, "Okay, here is the idea.");
          else if (isDontKnow(utterance)) out = afterAskFirst(lesson, stuckLead(lesson));
          else if (looksLikeSideQuestion(utterance)) return resumeSide();
          else {
            // The think-first question is the step's check: a right answer now counts.
            const ask = activeCheck(lesson);
            const grade = isBareAck(utterance) || !ask.answer
              ? null
              : (await this.markCheck(session, { question: ask.question, expected: ask.answer }, utterance, taughtText(lesson), signal)).grade;
            out = grade === "CORRECT" ? afterAskFirstCorrect(lesson) : afterAskFirst(lesson, openLead(utterance));
          }
          break;
        }
        const check = currentCheck(lesson);
        if (!check) break;
        const half = yesNoFirst(lesson, utterance, check.question, check.expected);
        // "Continue" after a break means go on with the lesson; only "next" or "skip" gives the question up.
        if (cmd === "next" && /\b(?:continue|carry on|go on)\b/i.test(utterance)) {
          out = askAgain(lesson);
          out = { ...out, say: `${out.say} If you want to leave it, say "skip".` };
        } else if (cmd === "next") out = advance(markWeak(lesson), `Okay. The answer is: ${bare(check.expected)}.`);
        else if (cmd === "repeat") out = repeatStep(lesson, utterance);
        else if (cmd === "example" && wantsNewExamples(utterance)) return moreExamples();
        else if (cmd === "example") out = exampleFor(lesson);
        else if (cmd === "hint") out = hintFor(lesson);
        else if (isDontKnow(utterance)) out = afterCheck(lesson, "INCORRECT", undefined, { again: await this.teachAgain(session, lesson, "", signal) });
        else if (half && half !== "WRONG") out = half;
        else if (!half && isEmptyReply(utterance, check.question)) out = askAgain(lesson);
        else if (looksLikeSideQuestion(utterance)) return resumeSide();
        else {
          const { grade, why } = half
            ? { grade: "INCORRECT" as AnswerGrade, why: "" }
            : await this.markCheck(session, check, withSaid(lesson, utterance, check.question), taughtText(lesson), signal);
          if (grade === "NOT_AN_ANSWER") return resumeSide();
          out = afterCheck(lesson, grade, utterance, {
            why,
            again: grade === "INCORRECT" ? await this.teachAgain(session, lesson, utterance, signal) : null,
          });
          // Not checked = nothing learned about the student: it leaves no mark on their progress.
          if (grade !== "UNCERTAIN") void this.progress.recordGrade({
            studentId: session.studentId,
            classLevel: session.scope.classLevel,
            subject: session.scope.subject,
            chapter: session.scope.chapterNames[0] || "",
            topic: `${lesson.topicTitle}: ${lesson.plan.steps[lesson.step]?.title || ""}`,
            grade,
            difficulty: session.tutor.difficulty,
            sessionId: session.id,
          });
        }
        break;
      }
      case "ready":
        if (choice === "next") out = advance(lesson, "Great, let's go on.");
        else if (choice === "more") return moreExamples();
        else if (choice === "repeat") out = repeatStep(lesson, utterance);
        else if (choice === "unclear") out = readyAgain(lesson);
        else return resumeSide(); // a question or remark of its own: answered, then asked again
        break;
      case "explain_back": {
        const pts = lesson.plan.explain_back.points;
        if (cmd === "next" || isDontKnow(utterance)) out = afterExplainBack(lesson, pts, 0);
        else if (cmd === "repeat") out = repeatStep(lesson, utterance);
        else if (looksLikeSideQuestion(utterance)) return resumeSide();
        else if (isEmptyReply(utterance, lesson.plan.explain_back.prompt)) out = askAgain(lesson);
        else {
          const g = await this.markPoints(session, lesson.plan.explain_back.prompt, pts, utterance, signal);
          if (g.notAnswer) return resumeSide();
          out = afterExplainBack(lesson, g.missed, g.covered.length);
        }
        break;
      }
      case "exam": {
        const q = examQuestions(lesson)[lesson.exam];
        const half = q ? yesNoFirst(lesson, utterance, q.question, q.answer_points.join(" ")) : null;
        if (!q) out = finish(lesson);
        else if (cmd === "next" || isDontKnow(utterance)) out = afterExam(lesson, q.answer_points, 0, { reveal: true });
        else if (cmd === "repeat") out = repeatStep(lesson, utterance);
        else if (looksLikeSideQuestion(utterance)) return resumeSide();
        else if (half) out = half === "WRONG" ? afterExam(lesson, q.answer_points, 0) : half;
        else if (isEmptyReply(utterance, q.question)) out = askAgain(lesson);
        else if (q.step !== undefined) {
          // A weak step asked again: checked against what that step taught, like the first time.
          const { grade, why } = await this.markCheck(
            session, { question: q.question, expected: q.answer_points[0] }, withSaid(lesson, utterance, q.question), taughtText({ ...lesson, step: q.step }), signal,
          );
          if (grade === "NOT_AN_ANSWER") return resumeSide();
          const right = grade === "CORRECT" || grade === "PARTIALLY_CORRECT";
          out = afterExam(lesson, grade === "CORRECT" ? [] : q.answer_points, right ? 1 : 0, { why, reveal: grade === "UNCERTAIN", unchecked: grade === "UNCERTAIN" });
        } else {
          const g = await this.markPoints(session, q.question, q.answer_points, withSaid(lesson, utterance, q.question), signal);
          if (g.notAnswer) return resumeSide();
          out = afterExam(lesson, g.missed, g.covered.length);
        }
        break;
      }
    }
    if (!out) return null;
    return this.lessonReply(session, live, speech, turnId, out, "");
  }

  /**
   * The lesson if it comes within LESSON_GRACE_MS (a saved one does); else a card saying how far
   * it is, while the build goes on in the background and starts the lesson itself when done.
   */
  private async openLesson(
    live: Live | undefined,
    session: VoiceSession,
    topicIndex: number,
    topicTitle: string,
    signal: AbortSignal | undefined,
  ): Promise<{ result: LessonBuildResult | null; card: LessonBuildCard }> {
    if (!live) {
      const result = await this.rag.buildLesson({ token: session.accessToken, scope: session.scope, topicIndex, signal });
      const card: LessonBuildCard = {
        topicIndex, topicTitle, percent: 0, stage: "", readyTopics: result.readyTopics,
        status: result.retryInSec === undefined ? "failed" : "waiting", retryInSec: result.retryInSec,
      };
      return { result, card };
    }
    const wait = this.waitForLesson(live, session, topicIndex, topicTitle);
    let timer: NodeJS.Timeout | undefined;
    const result = await Promise.race([
      wait.first,
      new Promise<null>((done) => {
        timer = setTimeout(() => done(null), LESSON_GRACE_MS);
        signal?.addEventListener("abort", () => done(null), { once: true });
      }),
    ]);
    clearTimeout(timer);
    if (!result) this.showWait(live, wait);
    return { result, card: this.waitCard(wait) };
  }

  /** Build a lesson in the background: progress on screen, a new try when the AI is free, then start it. */
  private waitForLesson(live: Live, session: VoiceSession, topicIndex: number, topicTitle: string): LessonWait {
    live.lessonWait?.ctl.abort();
    session.pendingLesson = { topicIndex, topicTitle };
    void this.memory.save(session);
    let firstDone: (r: LessonBuildResult | null) => void = () => undefined;
    const wait: LessonWait = {
      card: { topicIndex, topicTitle, status: "building", percent: 0, stage: "", readyTopics: [] },
      retryAt: 0,
      ctl: new AbortController(),
      first: new Promise((done) => (firstDone = done)),
    };
    live.lessonWait = wait;
    const { signal } = wait.ctl;
    const lessonAtPick = session.lesson;
    const pause = (ms: number) => new Promise<void>((done) => {
      const t = setTimeout(done, ms);
      signal.addEventListener("abort", () => (clearTimeout(t), done()), { once: true });
    });

    const run = async (): Promise<void> => {
      while (!signal.aborted) {
        const poll = setInterval(() => {
          void this.rag.lessonProgress(session.accessToken, session.scope, topicIndex).then((p) => {
            // A slow answer from before the build ended must not undo "waiting" / "failed".
            if (!p || signal.aborted || wait.card.status !== "building") return;
            wait.card = { ...wait.card, ...p, percent: Math.max(p.percent, wait.card.percent) };
            this.showWait(live, wait);
          });
        }, 1500);
        let result: LessonBuildResult;
        try {
          result = await this.rag.buildLesson({ token: session.accessToken, scope: session.scope, topicIndex, signal });
        } finally {
          clearInterval(poll);
        }
        if (signal.aborted) return;
        if (result.lesson) {
          const ready = result.lesson;
          firstDone(result);
          // Starting the lesson stops this wait. If the student spoke just then, it is tried again.
          for (let tries = 0; tries < 3 && !signal.aborted; tries += 1) {
            // Never talk over the student or an answer. The turn that asked stops this wait itself.
            do await pause(700);
            while (!signal.aborted && !this.isQuiet(live));
            if (signal.aborted) return;
            const now = session.lesson;
            if (now && now !== lessonAtPick && !now.paused && now.phase !== "done") {
              // The student went on with another lesson meanwhile: offer this one, don't cut in.
              this.stopLessonWait(live, session);
              live.emit("lesson_progress", { build: { ...wait.card, status: "ready", percent: 100, stage: "" } });
              return;
            }
            voiceLog("lesson_autostart", { sessionId: session.id, topic: topicTitle });
            await this.enqueueTurn(session.id, async () => {
              if (signal.aborted) return;
              await this.runTurn(session.id, `Start topic ${topicIndex + 1}`, Date.now(), {
                filler: false, synthetic: true, lessonReady: ready,
              });
            });
          }
          if (!signal.aborted) this.stopLessonWait(live, session);
          return;
        }
        if (result.retryInSec === undefined) {
          wait.card = { ...wait.card, status: "failed", percent: 0, stage: "", readyTopics: result.readyTopics };
          this.showWait(live, wait);
          session.pendingLesson = undefined;
          live.lessonWait = undefined;
          firstDone(result);
          return;
        }
        // A few seconds past the limit; long limits are re-checked, they often end early.
        const delaySec = Math.min(Math.max(result.retryInSec + 3, 10), 900);
        wait.retryAt = Date.now() + delaySec * 1000;
        wait.card = { ...wait.card, status: "waiting", percent: 0, stage: "", readyTopics: result.readyTopics };
        this.showWait(live, wait);
        firstDone(result);
        await pause(delaySec * 1000);
        wait.card = { ...wait.card, status: "building" };
        if (!signal.aborted) this.showWait(live, wait);
      }
    };
    void run()
      .catch((err) => this.log.warn(`lesson wait ${err}`))
      .finally(() => firstDone(null));
    return wait;
  }

  private waitCard(wait: LessonWait): LessonBuildCard {
    return wait.card.status === "waiting"
      ? { ...wait.card, retryInSec: Math.max(0, Math.round((wait.retryAt - Date.now()) / 1000)) }
      : wait.card;
  }

  private showWait(live: Live, wait: LessonWait): void {
    live.emit("lesson_progress", { build: this.waitCard(wait) });
  }

  /** The lesson started, or the student chose something else. */
  private stopLessonWait(live: Live | undefined, session: VoiceSession): void {
    session.pendingLesson = undefined;
    live?.lessonWait?.ctl.abort();
    if (live) live.lessonWait = undefined;
    live?.emit("lesson_progress", { build: null });
  }

  /** Nobody is talking and no answer is on its way. */
  private isQuiet(live: Live): boolean {
    return (
      !live.turnActive && !live.speaking && !this.fillerAudible(live) && !live.chunks.length &&
      // Words still being transcribed; noise that led to no reply is forgotten after a few seconds.
      !(live.pendingPcm && Date.now() - live.pendingAt < 5000) &&
      Date.now() - live.lastSpokeAt > 1500 &&
      // Audio is sent faster than it plays: the student may still be listening to the last words.
      Date.now() > playedUntil(live.lastSpeech) + 800
    );
  }

  /** Apply a lesson outcome: new state, card + figures on screen, the words to speak. */
  private lessonReply(
    session: VoiceSession,
    live: Live | undefined,
    speech: SpeechStream,
    turnId: number,
    out: LessonOutcome,
    spokenAlready: string,
  ): { reply: string; tail: string; action: TutorAction } {
    session.lesson = out.state ?? undefined;
    const state = out.state;
    if (state && live) {
      live.emit("lesson_step", { turnId, card: lessonCard(state) });
      const figs = out.showFigures && state.phase === "check" ? stepFigures(state) : [];
      if (figs.length) {
        rememberFigures(session, figs);
        live.emit("related_images", { images: figs, turnId });
      }
      const scene = out.showFigures ? currentScene(state) : undefined;
      const interactive = out.showFigures && !scene ? currentInteractive(state) : undefined;
      if (scene) {
        // Checked, code-drawn step picture: no lookup needed, same panel as the text tutor.
        this.emitMathLesson(live, speech, undefined, sceneMathLesson(scene, session.scope.classLevel || "", state.plan.steps[state.step]?.title || ""), "");
      } else if (interactive) {
        void this.rag
          .topicLessonInteractive({
            token: session.accessToken,
            scope: session.scope,
            kind: interactive.kind,
            query: interactive.query,
            experimentType: interactive.experimentType,
            topicKey: interactive.topicKey,
          })
          .then((panel) => {
            if (!panel || !live) return;
            if (panel.mathLesson) this.emitMathLesson(live, speech, undefined, panel.mathLesson, "");
            if (panel.scienceExperiment)
              this.emitScienceExperiment(live, speech, undefined, panel.scienceExperiment, "");
          })
          .catch(() => undefined);
      }
    }
    if (out.completed && state) {
      const total = state.plan.parts?.length ?? 0;
      // A topic with parts jumped over is not finished yet.
      void this.rag.completeTopic(session.accessToken, session.scope, state.topicIndex, total ? { parts: out.parts || [], finished: (out.parts || []).length === total } : {});
      // Persist weak steps for spaced revisit (Phase 5).
      if (state.weak.length) {
        (session as VoiceSession & { weakLessonGoals?: Record<string, number[]> }).weakLessonGoals = {
          ...((session as VoiceSession & { weakLessonGoals?: Record<string, number[]> }).weakLessonGoals || {}),
          [state.topicTitle]: state.weak,
        };
      }
      voiceLog("lesson_complete", { sessionId: session.id, topic: state.topicTitle, correct: state.correct, asked: state.asked });
    }
    if (!out.completed && state && out.parts?.length) {
      void this.rag.completeTopic(session.accessToken, session.scope, state.topicIndex, { parts: out.parts, finished: false });
    }
    const reply = spokenAlready ? `${spokenAlready} ${out.say}` : out.say;
    const shown = state && live ? screenText(state, reply) : undefined;
    if (shown) {
      speech.displayText = shown;
      live!.emit("transcript", formattedAssistantTranscript(turnId, shown));
    }
    // Already-spoken text is not said again: only the rest goes out as the tail.
    return { reply, tail: speech.dispatched > 0 ? out.say : "", action: state?.phase === "check" ? "EXPLAIN" : "ASK_QUESTION" };
  }

  /** Build the next topic's plan in the background so "next topic" starts at once. */
  private prefetchTopic(session: VoiceSession, topicIndex: number): void {
    if (topicIndex >= (session.lesson?.totalTopics ?? Infinity)) return;
    void this.rag.topicLesson({ token: session.accessToken, scope: session.scope, topicIndex }).catch(() => undefined);
  }

  /**
   * Ask AI Tutor voice: STT/TTS transport only.
   * Same FastAPI student_assistant stream as the text modal — no chapter orchestrator.
   */
  private async runAssistantTurn(
    sessionId: string,
    utterance: string,
    t0: number,
    opts: { filler?: boolean; synthetic?: boolean; imageIds?: string[] },
  ): Promise<void> {
    const live = this.live.get(sessionId);
    const session = await this.memory.get(sessionId);
    if (!session || !session.agentMode) {
      live?.emit("voice_error", { message: MSG.sessionLost });
      return;
    }

    const history = session.recentMessages;
    const signal = live?.abort.signal;
    let turnId = 0;
    if (live) {
      live.turnActive = true;
      turnId = ++live.turnId;
      live.answerAudioStarted = false;
      live.turnStartedAt = t0;
      live.turnUtterance = opts.synthetic ? "" : utterance;
      if (!opts.synthetic) {
        live.emit("transcript", userTranscriptPending(turnId, utterance));
      }
      if (opts.filler !== false) {
        const plan = resolveFillerPlan({
          utterance,
          action: "ANSWER",
          followup: "none",
          quizPending: false,
          currentConcept: session.currentTopic,
          chapter: session.scope.chapterNames[0] || session.scope.chapter || "",
        });
        if (!plan.skip) {
          this.armFiller(live, turnId, plan, session.accessToken);
        }
      }
    }

    const speech: SpeechStream = {
      dispatched: 0,
      begun: false,
      failed: false,
      misses: 0,
      queue: Promise.resolve(),
      signal,
      turnId,
      spokenText: "",
    };

    try {
      const rag = await this.streamAssistant({
        session,
        live,
        speech,
        signal,
        query: utterance,
        imageIds: opts.imageIds,
      });
      let reply = rag.answer;
      if (!reply) reply = MSG.didntCatch;

      if (!turnStillActive(signal, turnId, live?.turnId)) {
        await this.discardTurn(live, session, speech, turnId, opts, utterance);
        return;
      }

      if (!opts.synthetic && live) {
        live.emit("transcript", userTranscriptCommitted(turnId, utterance));
      }

      const turn: ChatTurn = { role: "assistant", content: reply };
      speech.turn = turn;
      const turns: ChatTurn[] = opts.synthetic ? [...history, turn] : [...history, { role: "user", content: utterance }, turn];
      session.recentMessages = turns;
      if (!opts.synthetic) session.studentLog = appendStudentLog(session.studentLog, utterance);
      await this.memory.save(session);

      voiceLog("turn", {
        sessionId,
        conversationId: session.conversationId,
        studentId: session.studentId,
        subject: session.agentMode || "assistant",
        ragMs: rag.ms,
        totalMs: Date.now() - t0,
        streamed: speech.dispatched > 0,
        synthetic: Boolean(opts.synthetic),
      });

      if (speech.dispatched > 0) {
        speech.transcriptAction = "ANSWER";
        speech.transcriptFinal = true;
        live?.emit("transcript", assistantTranscript(turnId, reply, "ANSWER"));
        await this.finishSpeech(live, session, speech);
      } else {
        await this.speak(sessionId, reply, { turnId, signal, action: "ANSWER", turn });
      }
      this.saveTurn(live, session, opts.synthetic ? "" : utterance, turn, turnStillActive(signal, turnId, live?.turnId));
    } catch (err) {
      this.log.warn(`assistant turn ${err}`);
      if (signal?.aborted) {
        await this.discardTurn(live, session, speech, turnId, opts, utterance);
        return;
      }
      session.state = "ERROR";
      await this.memory.save(session);
      live?.emit("voice_error", { message: MSG.llmFail, recoverable: true });
      await this.speak(sessionId, MSG.llmFail);
    } finally {
      if (live) {
        live.turnActive = false;
        this.clearFiller(live);
      }
    }
  }

  private async discardTurn(
    live: Live | undefined,
    session: VoiceSession,
    speech: SpeechStream,
    turnId: number,
    opts: { synthetic?: boolean } = {},
    utterance = "",
  ): Promise<void> {
    if (live && turnId > 0 && !opts.synthetic) {
      live.emit("turn_cancelled", turnCancelledPayload(turnId));
    }
    await this.releaseTurnAudio(live, session, speech);
    // Cut off before the answer was finished, but part of it was heard: "what do you mean by
    // that?" is about those words, so the next turn has to know them.
    if (!live || !speech.heard || speech.turn) return;
    const turn: ChatTurn = { role: "assistant", content: speech.heard };
    const asked = opts.synthetic ? "" : utterance;
    session.recentMessages = [...session.recentMessages, ...(asked ? [{ role: "user" as const, content: asked }] : []), turn];
    if (asked) session.studentLog = appendStudentLog(session.studentLog, asked);
    if (this.live.get(live.sessionId) === live) await this.memory.save(session);
    this.saveTurn(live, session, asked, turn);
  }

  /** The student stopped listening at `now`: history keeps only what they had heard by then. */
  private cutSpeech(live: Live, now = Date.now()): void {
    const speech = live.lastSpeech;
    live.lastSpeech = undefined;
    if (!speech?.parts?.length) return;
    if (speech.sentAll && speech.parts[speech.parts.length - 1].to <= now) return; // heard it all
    speech.heard = heardText(speech.parts, now);
    if (!speech.turn) return; // still being written: discardTurn keeps the heard part
    speech.turn.content = speech.heard;
    const heard = speech.heard;
    void speech.row?.then((id) => (id ? this.progress.updateMessage(id, heard) : undefined));
  }

  /** Write a finished turn to the database without keeping the student's next question waiting. */
  private saveTurn(live: Live | undefined, session: VoiceSession, utterance: string, turn: ChatTurn, finished = true): void {
    // Cut off before its first word: the question stands, the answer was never given.
    if (!finished && live && !live.answerAudioStarted) turn.content = "";
    if (!turn.content) {
      session.recentMessages = session.recentMessages.filter((t) => t !== turn);
      if (live && this.live.get(live.sessionId) === live) void this.memory.save(session);
    }
    const row = (live?.saveQ ?? Promise.resolve()).then(async () => {
      if (utterance) await this.progress.recordMessage(session.conversationId, "user", utterance);
      return turn.content ? this.progress.recordMessage(session.conversationId, "assistant", turn.content) : null;
    });
    if (!live) return;
    live.saveQ = row;
    if (live.lastSpeech?.turn === turn) live.lastSpeech.row = row;
  }

  /** Summarise old turns (an AI call) in the background; only the swap itself takes a place in the queue. */
  private async foldLater(live: Live | undefined, session: VoiceSession): Promise<void> {
    if (!live || live.folding) return;
    live.folding = true;
    try {
      const before = session.recentMessages;
      const folded = await this.summary.fold(before, session.summary);
      if (folded.recent === before) return;
      const gone = new Set(before.filter((t) => !folded.recent.includes(t)));
      await this.enqueueTurn(live.sessionId, async () => {
        // Ended, or continued on another connection: that one folds for itself.
        if (this.live.get(live.sessionId) !== live) return;
        session.summary = folded.summary;
        session.recentMessages = session.recentMessages.filter((t) => !gone.has(t));
        await this.memory.save(session);
      });
    } catch (err) {
      this.log.warn(`fold ${err}`);
    } finally {
      live.folding = false;
    }
  }

  /** Drop partial TTS and put the client back in listen mode after a cancelled turn. */
  private async releaseTurnAudio(
    live: Live | undefined,
    session: VoiceSession,
    speech?: SpeechStream,
  ): Promise<void> {
    if (!live) return;
    if (speech) {
      await speech.queue.catch(() => undefined);
      // Cut by the student: what is being recorded now belongs to their new words.
      if (!turnStillActive(speech.signal, speech.turnId, live.turnId)) return;
      if (speech.begun || live.speaking) {
        live.speaking = false;
        await this.endSpeech(live, session);
        return;
      }
    }
    if (live.speaking) {
      live.speaking = false;
      await this.endSpeech(live, session);
      return;
    }
    if (session.state !== "LISTENING" && session.state !== "ENDED") {
      session.state = "LISTENING";
      await this.memory.save(session);
      live.emit("ai_stopped_speaking");
    }
  }

  private fillerAudible(live: Live): boolean {
    return live.fillerEndsAt > Date.now();
  }

  private clearFiller(live: Live): void {
    if (live.fillerTimer) clearTimeout(live.fillerTimer);
    live.fillerTimer = null;
    live.fillerPending = null;
    live.fillerPlan = null;
    live.fillerEndsAt = 0;
  }

  private armFiller(live: Live, turnId: number, plan: FillerPlan, accessToken: string): void {
    if (!config.thinkingFiller) return;
    this.clearFiller(live);
    if (!live.fillerCohort) return;
    if (!this.filler.shouldArm(live.ttfa)) {
      voiceLog("filler_skipped", { sessionId: live.sessionId, fillerReason: "session_fast" });
      return;
    }
    live.fillerPlan = plan;
    // Start LLM+TTS now so the clip is ready when the delay fires.
    live.fillerPending = this.filler.prepare(live.sessionId, plan, accessToken);
    live.fillerTimer = setTimeout(() => {
      live.fillerTimer = null;
      void this.playFiller(live, turnId);
    }, config.fillerDelayMs);
  }

  /**
   * Best-effort only. Every exit logs why and returns; a filler that cannot
   * play must never disturb the turn that is still producing the real answer.
   */
  private async playFiller(live: Live, turnId: number): Promise<void> {
    const sessionId = live.sessionId;
    const plan = live.fillerPlan;
    try {
      if (live.turnId !== turnId || live.abort.signal.aborted) return;
      if (live.answerAudioStarted) {
        voiceLog("filler_skipped", { sessionId, fillerReason: "fast_response" });
        return;
      }
      if (!live.emitPcm || !plan) return;

      const prepared = await (live.fillerPending ?? Promise.resolve(null));
      if (live.turnId !== turnId || live.answerAudioStarted || live.abort.signal.aborted) {
        voiceLog("filler_skipped", { sessionId, fillerReason: "fast_response" });
        return;
      }

      let clip = prepared?.clip ?? null;
      let intent: FillerIntent = prepared?.intent ?? plan.intent;
      if (!clip) {
        const fallback = this.filler.take(sessionId, plan.intent, plan.utterance);
        if (!fallback) {
          voiceLog("filler_skipped", { sessionId, fillerReason: "no_clip" });
          return;
        }
        clip = fallback;
      } else {
        this.filler.markUsed(sessionId, intent, prepared?.index ?? -1);
      }

      if (live.turnId !== turnId || live.answerAudioStarted) return;

      live.fillerEndsAt = Date.now() + clip.durationMs;
      live.lastFillerPhrase = clip.phrase;
      live.pendingPcm = null;
      // Reusing ai_started_speaking keeps the client unchanged: it mutes the
      // mic uplink (no echo into STT) and arms barge-in. No transcript event,
      // so the filler never appears as an assistant message.
      live.emit("ai_started_speaking");
      live.emitPcm(clip.frame);
      voiceLog("filler_played", {
        sessionId,
        fillerPhrase: clip.phrase,
        fillerMs: clip.durationMs,
        fillerIntent: intent,
      });

      // Once it drains, put the UI back to "Thinking…" if the answer is still
      // in flight, rather than leaving it looking like the tutor is speaking.
      live.fillerTimer = setTimeout(() => {
        live.fillerTimer = null;
        live.fillerEndsAt = 0;
        if (live.turnId !== turnId || live.answerAudioStarted) return;
        if (live.abort.signal.aborted) return;
        live.emit("ai_started_processing");
      }, clip.durationMs);
    } catch (err) {
      this.log.warn(`filler ${err}`);
      live.fillerEndsAt = 0;
    }
  }

  private async awaitFillerHandoff(live: Live): Promise<void> {
    const remaining = live.fillerEndsAt - Date.now();
    if (remaining <= 0) return;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(remaining, config.fillerMaxHandoffMs)),
    );
  }

  private streaming(live?: Live): live is Live {
    return config.streamTts && !!live?.emitPcm;
  }

  /**
   * Retrieval that speaks each sentence as the model writes it.
   *
   * Falls back to the buffered path whenever streaming is off or there is no
   * audio transport, so the returned shape is identical either way.
   */
  private async streamAssistant(opts: {
    session: VoiceSession;
    live?: Live;
    speech: SpeechStream;
    signal?: AbortSignal;
    query: string;
    imageIds?: string[];
  }): Promise<RagResult> {
    const { session, live, speech, signal, query, imageIds } = opts;
    const history: ChatTurn[] = session.recentMessages;
    const ask = {
      token: session.accessToken,
      query,
      agentMode: session.agentMode || "free",
      history,
      signal,
      imageIds,
    };

    if (!this.streaming(live)) {
      return this.safeAssistant(ask, live);
    }

    const committed = speech.dispatched > 0;
    let spoken = 0;
    let said = "";
    try {
      const result = await this.rag.askAssistantStream(ask, {
        onSentence: (sentence) => {
          spoken += 1;
          said = `${said} ${sentence}`;
          this.streamSay(live, session, speech, sentence);
        },
      });
      if (committed && spoken === 0 && result.answer) {
        this.streamSay(live, session, speech, result.answer);
      }
      return result;
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof RagAuthError) {
        this.log.warn("assistant stream auth expired");
        const refused = this.refused(live, err);
        if (committed) this.streamSay(live, session, speech, refused);
        return { answer: refused, retrievedIds: [], pages: [], images: [], ms: 0 };
      }
      this.log.warn(`assistant stream ${err}`);
      return this.failMidStream(live, session, speech, committed || spoken > 0, said, MSG.llmFail);
    }
  }

  private async safeAssistant(
    ask: Parameters<RagClient["askAssistantStream"]>[0],
    live?: Live,
  ): Promise<RagResult> {
    try {
      return await this.rag.askAssistantStream(ask, {});
    } catch (err) {
      if (ask.signal?.aborted) throw err;
      if (err instanceof RagAuthError) {
        this.log.warn("assistant auth expired");
        return { answer: this.refused(live, err), retrievedIds: [], pages: [], images: [], ms: 0 };
      }
      this.log.warn(`assistant ${err}`);
      return { answer: MSG.llmFail, retrievedIds: [], pages: [], images: [], ms: 0 };
    }
  }

  private async streamRag(opts: {
    session: VoiceSession;
    live?: Live;
    speech: SpeechStream;
    signal?: AbortSignal;
    query: string;
    followup?: string;
    dialogueAct?: DialogueAct;
    imageIds?: string[];
    lessonContext?: string;
    /** The lesson question is asked right after: the answer must not end on a question of its own. */
    dropClosing?: boolean;
    /**
     * True on the plain-question path, where an answer of "I couldn't find
     * this in your chapter" gets swapped for MSG.notInTextbook afterwards.
     * Holding the first sentence until it has been tested keeps us from
     * speaking text the caller is about to discard.
     */
    guardNotFound: boolean;
  }): Promise<RagResult> {
    const { session, live, speech, signal, query, followup = "none", dialogueAct, imageIds } = opts;
    // The summary travels as conversation_memory, not as a fake first turn: FastAPI keeps
    // only the newest turns, so a summary prepended to history was always cut off.
    const history: ChatTurn[] = session.recentMessages;
    const ask = {
      token: session.accessToken,
      query,
      scope: session.scope,
      history,
      conversationMemory: conversationMemoryFor(session),
      signal,
      tutorState: session.tutorState,
      explainedPoints: session.explainedPoints,
      quizPending: session.tutor.awaitingAnswer,
      quizQuestion: session.lastQuizQuestion,
      quizAttempts: session.quizAttempts,
      nestIntent: dialogueAct ? undefined : this.ragNestIntent(session, followup),
      dialogueAct,
      fillerPhrasePlayed: live?.lastFillerPhrase || session.lastFillerPhrase,
      affectTrajectory: session.affectTrajectory,
      imageIds,
      prefersShort: session.prefersShort || !!session.cards, // beside the cards a long answer loses the child
      difficulty: session.tutor.difficulty,
      correctStreak: session.tutor.consecutiveCorrect,
      wrongStreak: session.tutor.consecutiveIncorrect,
      lessonContext:
        opts.lessonContext ||
        (session as VoiceSession & { lessonContext?: string }).lessonContext ||
        undefined,
    };

    if (!this.streaming(live)) {
      const result = await this.safeRag(ask, live);
      if (opts.dropClosing) result.answer = dropClosingQuestion(result.answer);
      const l = opts.live;
      if (l && result.images.length && turnStillActive(signal, speech.turnId, l.turnId)) {
        rememberFigures(session, result.images);
        const images = freshImages(l, result.images, asksForFigure(query));
        if (images.length) l.emit("related_images", { images, turnId: speech.turnId });
      }
      this.emitInteractivePanels(l, speech, signal, result);
      return result;
    }

    // Once anything has been dispatched the turn is committed to streaming:
    // the caller will only speak the tail, so every fallback below has to put
    // its own text on the wire or the student hears a truncated answer.
    const committed = speech.dispatched > 0;
    let spoken = 0;
    let said = "";
    let heldBack = false;
    // A question is kept back until more text follows it: at the very end it is dropped.
    let question = "";
    const say = (chunk: string) => {
      if (!chunk.trim()) return;
      spoken += 1;
      said = `${said} ${chunk}`;
      this.streamSay(live, session, speech, chunk);
    };
    try {
      const result = await this.rag.askStream(ask, {
        onSentence: (sentence) => {
          mark(live.clock, "answer");
          if (heldBack) return;
          if (spoken === 0 && opts.guardNotFound && NOT_IN_CHAPTER.test(sentence)) {
            heldBack = true;
            return;
          }
          if (!opts.dropClosing) return say(sentence);
          const { body, closing } = splitClosingQuestion(`${question} ${sentence}`.trim());
          say(body);
          question = closing;
        },
        onReplace: () => {
          // FastAPI rewrote the answer it had already streamed. Nothing spoken
          // yet means we can still fall back cleanly; otherwise the audio is
          // out and only the transcript can be corrected.
          if (spoken > 0) this.log.warn("rag replaced the answer after audio started");
          else heldBack = true;
        },
        onRelatedImages: (images) => {
          if (!live || !images.length) return;
          // An answer the student already heard keeps its figures even after a barge-in;
          // they attach to that turn's line on the client, so they can't bleed into the next one.
          if (speech.dispatched === 0 && !turnStillActive(signal, speech.turnId, live.turnId)) return;
          rememberFigures(session, images);
          const fresh = freshImages(live, images, asksForFigure(query));
          if (fresh.length) live.emit("related_images", { images: fresh, turnId: speech.turnId });
        },
        onMathLesson: (lesson, cleanAnswer) => {
          this.emitMathLesson(live, speech, signal, lesson, cleanAnswer);
        },
        onScienceExperiment: (experiment, cleanAnswer) => {
          this.emitScienceExperiment(live, speech, signal, experiment, cleanAnswer);
        },
      });
      if (opts.dropClosing) {
        // The whole reply is one question ("Which word?"): it is the answer, so it is asked.
        if (spoken === 0 && !heldBack) say(question);
        result.answer = dropClosingQuestion(result.answer);
      }
      if (committed && spoken === 0 && !opts.guardNotFound && result.answer) {
        this.streamSay(live, session, speech, result.answer);
      }
      return result;
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof RagAuthError) {
        this.log.warn("rag stream auth expired");
        const refused = this.refused(live, err);
        if (committed) this.streamSay(live, session, speech, refused);
        return { answer: refused, retrievedIds: [], pages: [], images: [], ms: 0 };
      }
      this.log.warn(`rag stream ${err}`);
      return this.failMidStream(live, session, speech, committed || spoken > 0, said);
    }
  }

  /**
   * FastAPI failed or timed out. If audio already went out, the apology has to go
   * out the same way (the caller only speaks a tail), and the transcript keeps
   * what the student actually heard instead of being replaced by the error.
   */
  private failMidStream(
    live: Live | undefined,
    session: VoiceSession,
    speech: SpeechStream,
    streaming: boolean,
    said: string,
    failLine: string = MSG.ragFail,
  ): RagResult {
    // The answer was already spoken and only the post-answer work (panel, figures) failed:
    // the student has a complete reply, so an apology tacked on the end is just noise.
    if (said.trim()) {
      this.log.warn("rag stream ended early after the answer was spoken; keeping the answer");
      return { answer: said.trim(), retrievedIds: [], pages: [], images: [], ms: 0 };
    }
    if (streaming) this.streamSay(live, session, speech, failLine);
    return { answer: failLine, retrievedIds: [], pages: [], images: [], ms: 0 };
  }

  /** What the student hears when the server refused. Signing in again only helps when the login ran out. */
  private refused(live: Live | undefined, err: RagAuthError): string {
    if (err.status === 403) return MSG.notYourChapter;
    this.emitAuthExpired(live);
    return MSG.authExpired;
  }

  private emitAuthExpired(live: Live | undefined): void {
    live?.emit("token_expired", { message: MSG.authExpired });
  }

  /** Same barge-in rule as figures: keep panels on a heard answer; drop if the turn never started. */
  private panelTurnOk(live: Live | undefined, speech: SpeechStream, signal?: AbortSignal): boolean {
    if (!live) return false;
    // The opening greeting is not a question: "Ready to dive into Quadrilaterals?" got a full panel.
    if (!live.turnUtterance) return false;
    if (speech.holdPanel) return false;
    if (speech.dispatched === 0 && !turnStillActive(signal, speech.turnId, live.turnId)) return false;
    return true;
  }

  private emitMathLesson(
    live: Live | undefined,
    speech: SpeechStream,
    signal: AbortSignal | undefined,
    lesson: Record<string, unknown>,
    cleanAnswer: string,
  ): void {
    if (!this.panelTurnOk(live, speech, signal) || !lesson) return;
    // Spoken maths answers come with a laid-out transcript (Formula / Given / Working / Answer).
    const laidOut = typeof lesson.displayAnswer === "string" ? lesson.displayAnswer.trim() : "";
    if (laidOut && speech.turnId > 0 && !speech.displayText) {
      speech.displayText = laidOut;
      live!.emit("transcript", formattedAssistantTranscript(speech.turnId, laidOut));
    }
    if (!freshPanel(live!, "math", lesson)) return;
    live!.emit("math_lesson", {
      lesson,
      clean_answer: cleanAnswer || "",
      turnId: speech.turnId,
    });
  }

  private emitScienceExperiment(
    live: Live | undefined,
    speech: SpeechStream,
    signal: AbortSignal | undefined,
    experiment: Record<string, unknown>,
    cleanAnswer: string,
  ): void {
    if (!this.panelTurnOk(live, speech, signal) || !experiment) return;
    if (!freshPanel(live!, "science", experiment)) return;
    live!.emit("science_experiment", {
      experiment,
      clean_answer: cleanAnswer || "",
      turnId: speech.turnId,
    });
  }

  private emitInteractivePanels(
    live: Live | undefined,
    speech: SpeechStream,
    signal: AbortSignal | undefined,
    result: RagResult,
  ): void {
    const clean = result.panelCleanAnswer || result.answer || "";
    if (result.mathLesson) this.emitMathLesson(live, speech, signal, result.mathLesson, clean);
    if (result.scienceExperiment) {
      this.emitScienceExperiment(live, speech, signal, result.scienceExperiment, clean);
    }
  }

  private async safeRag(ask: Parameters<RagClient["ask"]>[0], live?: Live): Promise<RagResult> {
    try {
      return await this.rag.ask(ask);
    } catch (err) {
      if (ask.signal?.aborted) throw err;
      if (err instanceof RagAuthError) {
        this.log.warn("rag auth expired");
        return { answer: this.refused(live, err), retrievedIds: [], pages: [], images: [], ms: 0 };
      }
      this.log.warn(`rag ${err}`);
      return { answer: MSG.ragFail, retrievedIds: [], pages: [], images: [], ms: 0 };
    }
  }

  /**
   * Start Edge TTS as soon as a sentence is known. Emit stays on speech.queue so
   * PCM order matches the text; synthesis of N+1 overlaps emit of N.
   */
  private streamSay(
    live: Live | undefined,
    session: VoiceSession,
    speech: SpeechStream,
    chunk: string,
  ): void {
    if (!this.streaming(live) || !chunk.trim()) return;
    speech.dispatched += 1;
    // Start Edge TTS immediately so N+1 overlaps emit of N — but join the
    // queue with Promise.all so a TimeoutError cannot become an unhandled
    // rejection while still waiting on the previous chunk (Node 20+ aborts).
    const synthP = this.prepareOrSkip(chunk, session, live);
    speech.queue = Promise.all([speech.queue, synthP])
      .then(async ([, prepared]) => {
        if (speech.failed || !turnStillActive(speech.signal, speech.turnId, live?.turnId)) return;
        if (prepared === "failed") {
          speech.misses += 1;
          speech.failed = speech.misses >= MAX_TTS_MISSES;
          return;
        }
        speech.misses = 0;
        if (!prepared || !live) return;
        if (!turnStillActive(speech.signal, speech.turnId, live.turnId)) return;
        await this.emitPreparedChunk(live, session, prepared, speech.signal, speech.turnId, speech);
      })
      .catch((err) => {
        speech.failed = true;
        this.log.warn(`tts stream ${err}`);
      });
  }

  private async finishSpeech(
    live: Live | undefined,
    session: VoiceSession,
    speech: SpeechStream,
  ): Promise<void> {
    await speech.queue;
    if (!live) return;
    if (!turnStillActive(speech.signal, speech.turnId, live.turnId)) return;
    if (speech.failed || (!speech.begun && speech.misses > 0)) {
      live.emit("voice_error", { message: MSG.ttsFail, recoverable: true });
    }
    if (!speech.begun) {
      // No audio ever went out (TTS failed / nothing speakable): still hand the mic back.
      await this.releaseTurnAudio(live, session);
      return;
    }
    speech.sentAll = true;
    voiceLog("tts", { sessionId: live.sessionId, ttsMs: Date.now() - live.turnStartedAt });
    await this.endSpeech(live, session);
  }

  private async beginSpeech(live: Live, session: VoiceSession, turnId: number): Promise<void> {
    if (!turnStillActive(live.abort.signal, turnId, live.turnId)) return;
    if (live.speaking) {
      live.abort.abort();
      live.abort = new AbortController();
      live.speaking = false;
    }
    // Let a filler finish its last word before the client's ai_started_speaking
    // handler clears the playback queue. Normally a no-op: the filler drains
    // seconds before the answer's first chunk is synthesized.
    await this.awaitFillerHandoff(live);
    session.state = "SPEAKING";
    live.speaking = true;
    live.pendingPcm = null;
    await this.memory.save(session);
    // Lock in the student line the moment we start speaking — otherwise the
    // client would reject assistant text while user.pending is still true.
    if (turnId > 0 && live.turnUtterance) {
      live.emit("transcript", userTranscriptCommitted(turnId, live.turnUtterance));
    }
    live.emit("ai_started_speaking");
  }

  /** Kick off Edge TTS; returns null when the chunk has nothing speakable. */
  private prepareSpeech(
    chunk: string,
    session: VoiceSession,
    live?: Live,
  ): Promise<PreparedSpeech | null> {
    const say = speakable(chunk);
    if (!say) return Promise.resolve(null);
    return this.tts.synthesize(say, session.accessToken, session.speechRateOffset ?? 0, true).then(
      (audio) => ({ say, ...audio }),
      (err) => {
        if (/http 401|http 403/.test(String(err))) {
          this.emitAuthExpired(live);
        }
        throw err;
      },
    );
  }

  /** One sentence the voice service refuses is skipped, not the end of the answer. */
  private prepareOrSkip(chunk: string, session: VoiceSession, live?: Live): Promise<PreparedSpeech | null | "failed"> {
    return this.prepareSpeech(chunk, session, live).catch((err) => {
      this.log.warn(`tts chunk skipped: ${err}`);
      return "failed" as const;
    });
  }

  /**
   * Emit already-synthesized PCM. Returns false when the turn was cut and the
   * rest of the reply should be dropped.
   */
  private async emitPreparedChunk(
    live: Live,
    session: VoiceSession,
    prepared: PreparedSpeech,
    signal?: AbortSignal,
    turnId = 0,
    speech?: SpeechStream,
  ): Promise<boolean> {
    const cancelled = (): boolean =>
      !turnStillActive(signal, turnId, live.turnId) || live.abort.signal.aborted;
    if (cancelled()) return false;
    // "Speaking" starts with real audio in hand, so the UI never shows speaking over silence
    // (and never blocks the mic) while Edge is still synthesizing or retrying.
    if (speech && !speech.begun) {
      speech.begun = true;
      await this.beginSpeech(live, session, turnId);
      if (cancelled()) return false;
    }
    const at16 = resample(prepared.pcm, prepared.sampleRate, PCM_SAMPLE_RATE);
    // "Answer ready" is the first frame on the wire, not the reply string:
    // with Edge TTS every chunk is another network round trip, so the student
    // is still waiting long after RAG returned.
    if (!live.answerAudioStarted) {
      live.answerAudioStarted = true;
      mark(live.clock, "voice");
      live.ttfaMs = Date.now() - live.turnStartedAt;
      live.ttfa.push(live.ttfaMs);
      if (live.ttfa.length > TTFA_SAMPLES) live.ttfa.shift();
      this.clearFiller(live);
    }
    // ponytail: WS binary is the single audio transport — the client wires
    // playPcm to BOTH the WS and the RTC datachannel, so sending on both
    // played every sentence twice. Mic uplink already rides the WS and no
    // TURN server is configured, so WS is the one that works behind NAT.
    // Move to the datachannel only if you also drop the WS binary path.
    const part: SpokenPart = { text: prepared.say, from: 0, to: 0 };
    const send = (pcm: Float32Array): void => {
      live.emitPcm?.(packPcm(floatToInt16(pcm), PCM_SAMPLE_RATE, false));
      part.to = Math.max(Date.now(), part.to) + (pcm.length * 1000) / PCM_SAMPLE_RATE;
    };
    part.from = part.to = Math.max(Date.now(), speech?.parts?.at(-1)?.to ?? 0);
    send(at16);
    if (speech) {
      live.lastSpeech = speech;
      (speech.parts ??= []).push(part);
    }
    // Mirror spoken text with the audio so the transcript keeps pace.
    if (turnId > 0 && speech && !speech.transcriptFinal) {
      speech.spokenText = speech.spokenText
        ? `${speech.spokenText} ${prepared.say}`
        : prepared.say;
      live.emit(
        "transcript",
        assistantTranscript(turnId, speech.spokenText, speech.transcriptAction),
      );
    }
    try {
      for await (const piece of prepared.rest ?? []) {
        if (cancelled()) return false;
        send(resample(piece, prepared.sampleRate, PCM_SAMPLE_RATE));
      }
    } catch (err) {
      this.log.warn(`tts sentence cut short: ${err}`);
    }
    return true;
  }

  private async endSpeech(live: Live, session: VoiceSession): Promise<void> {
    live.emitPcm?.(packPcm(new Int16Array(0), PCM_SAMPLE_RATE, true));
    live.speaking = false;
    live.lastSpokeAt = Date.now();
    live.chunks = [];
    live.preroll = [];
    live.unconfirmed = false;
    live.vad.reset();
    if (!live.abort.signal.aborted) {
      session.state = "LISTENING";
      await this.memory.save(session);
      live.emit("ai_stopped_speaking");
    }
  }

  /** Buffered path: the whole reply is already known. */
  private async speak(
    sessionId: string,
    text: string,
    opts: { turnId?: number; signal?: AbortSignal; action?: string; turn?: ChatTurn } = {},
  ): Promise<void> {
    const live = this.live.get(sessionId);
    const session = await this.memory.get(sessionId);
    if (!live || !session) return;
    const turnId = opts.turnId ?? 0;
    if (!turnStillActive(opts.signal, turnId, live.turnId)) return;
    const startedIn = live.turnId; // an interrupt bumps it
    const speech: SpeechStream = {
      dispatched: 0,
      begun: false,
      failed: false,
      misses: 0,
      queue: Promise.resolve(),
      signal: opts.signal,
      turnId,
      spokenText: "",
      transcriptAction: opts.action,
      turn: opts.turn,
    };
    // Full reply is already known on the buffered path — show it with first audio.
    if (turnId > 0 && text.trim()) {
      speech.transcriptFinal = true;
      live.emit("transcript", assistantTranscript(turnId, text, opts.action));
    }
    const t0 = Date.now();
    const chunks = splitSentences(text);
    try {
      await forEachWithPrefetch(
        chunks,
        (chunk) => this.prepareOrSkip(chunk, session, live),
        async (prepared) => {
          if (!prepared) return true;
          if (!turnStillActive(opts.signal, turnId, live.turnId) || live.turnId !== startedIn) return false;
          if (prepared === "failed") return ++speech.misses < MAX_TTS_MISSES;
          speech.misses = 0;
          return this.emitPreparedChunk(live, session, prepared, opts.signal, turnId, speech);
        },
      );
      voiceLog("tts", { sessionId, ttsMs: Date.now() - t0 });
    } catch (err) {
      this.log.warn(`tts ${err}`);
      speech.failed = true;
    }
    if (!turnStillActive(opts.signal, turnId, live.turnId) || live.turnId !== startedIn) return;
    speech.sentAll = true;
    if (speech.failed || speech.misses >= MAX_TTS_MISSES || (!speech.begun && speech.misses > 0)) {
      live.emit("voice_error", { message: MSG.ttsFail, recoverable: true });
    }
    await this.endSpeech(live, session);
  }

  private ragNestIntent(
    session: VoiceSession,
    followup: string,
  ): import("../tutor/interfaces").NestFollowupIntent | undefined {
    if (!config.naturalCheckins) {
      return followup !== "none" ? (followup as import("../tutor/interfaces").NestFollowupIntent) : undefined;
    }
    if (followup !== "none") return followup as import("../tutor/interfaces").NestFollowupIntent;
    if (session.tutor.turnsSinceCheck >= 2) return "quiz";
    return undefined;
  }

  private applyVoiceMeta(
    session: VoiceSession,
    meta: import("../tutor/interfaces").RagVoiceMeta,
    live?: Live,
  ): void {
    if (meta.tutor_state) {
      session.tutorState = meta.tutor_state as import("../tutor/interfaces").FastApiTutorState;
    }
    if (meta.explained_points?.length) {
      session.explainedPoints = meta.explained_points;
    }
    if (meta.affect_trajectory?.length) {
      session.affectTrajectory = meta.affect_trajectory;
    }
    if (meta.affect_hint && live) {
      live.emit("affect_hint", { hint: meta.affect_hint, primary: meta.affect_primary });
    }
  }
}

/** Replace the open quiz and keep the FastAPI-facing fields in step with it. */
export function setQuiz(session: VoiceSession, quiz: QuizItem[]): void {
  session.tutor.quiz = quiz;
  const next = quiz.find((q) => !q.done);
  session.tutor.awaitingAnswer = !!next;
  session.lastQuizQuestion = next?.question || "";
  session.quizAttempts = next?.attempts || 0;
}

const MAX_SESSION_FIGURES = 10;

/**
 * False when this call's previous panel was the same one (same type and starting setup): seven
 * answers about quadrilaterals each re-sent an identical panel. A different shape or lab is new.
 */
export function freshPanel(live: { lastPanelKey?: string }, kind: string, panel: Record<string, unknown>): boolean {
  const viz = ((panel.visualization as Record<string, unknown>) || panel) as Record<string, unknown>;
  const board = panel.workedSolution as { formula?: unknown; given?: unknown } | undefined;
  const key = JSON.stringify([
    kind,
    viz.visualizationType ?? viz.experimentType ?? panel.experimentType ?? "",
    viz.initialShape ?? "",
    viz.showDiagonals ?? false,
    // Another formula or another problem's numbers is new content even on the same panel. The rest
    // (step wording, slider positions) differs every time and put the same card under every answer.
    board ? [board.formula ?? "", board.given ?? []] : null,
    // Step pictures all share one panel type: without their content, only a lesson's first one was sent.
    viz.lessonScene ?? null,
    viz.lessonScene ? (panel.conceptName ?? "") : "",
  ]);
  if (live.lastPanelKey === key) return false;
  live.lastPanelKey = key;
  return true;
}

function rememberFigures(session: VoiceSession, images: RagRelatedImage[]): void {
  session.figures = mergeImages(session.figures ?? [], images).slice(-MAX_SESSION_FIGURES);
}

function figureLabel(f: RagRelatedImage): string {
  return f.figure_number ? `Figure ${f.figure_number}` : "the figure";
}

export function quizIntro(quiz: QuizItem[]): string {
  const ask = (q: QuizItem) => (q.figure ? `Look at ${figureLabel(q.figure)} on your screen. ${q.question}` : q.question);
  if (quiz.length === 1) return `Here's a quick question on what we covered. ${ask(quiz[0])}`;
  const items = quiz.map((q, i) => `Question ${i + 1}: ${ask(q)}`).join(" ");
  return `Quick quiz on what we just covered: ${quiz.length} questions. Answer them one at a time or all together. ${items}`;
}

export function revealOpenAnswers(quiz: QuizItem[]): string {
  const open = quiz.flatMap((q, i) => (!q.done && q.expected ? [{ q, i }] : []));
  if (!open.length) return "";
  if (quiz.length === 1) return `Before you go, the answer was ${open[0].q.expected}.`;
  return `Before you go, the answers: ${open.map(({ q, i }) => `question ${i + 1}, ${q.expected}`).join("; ")}.`;
}

/** "Show me figure 2.12", "can I see the map" — the student wants it on screen even if it was shown before. */
const FIGURE_ASK_RE =
  /\bfig(?:ure)?\.?\s*(?:\d|one|two|three|four|five|six|seven|eight|nine|ten)|\b(?:show|get|see|display|open|bring|fetch|generate)\b.{0,40}\b(?:images?|pictures?|figures?|diagrams?|maps?|illustrations?)\b/i;

export function asksForFigure(utterance: string): boolean {
  return FIGURE_ASK_RE.test(utterance || "");
}

/** Drops figures this connection already showed and marks the rest as shown. */
export function freshImages(
  live: { shownImages: Set<string> },
  images: RagRelatedImage[],
  force = false,
): RagRelatedImage[] {
  return images.filter((img) => {
    const key = img.url.split("?")[0];
    if (live.shownImages.has(key) && !force) return false;
    live.shownImages.add(key);
    return true;
  });
}

const VOCAB_STOP = new Set([
  "about", "after", "again", "because", "before", "being", "could", "different", "every", "first", "great",
  "other", "people", "really", "right", "should", "something", "their", "there", "these", "thing", "think",
  "those", "through", "under", "where", "which", "while", "would", "makes", "sense", "today",
]);

/** Proper nouns and longer content words from the lesson so far ("territories", "Tughlaqs", "Sultanate"). */
export function lessonVocabulary(texts: string[], limit = 18): string[] {
  const counts = new Map<string, number>();
  for (const text of texts) {
    for (const w of text.match(/\b[A-Za-z][a-z]{5,}\b/g) || []) {
      const key = w.toLowerCase();
      if (VOCAB_STOP.has(key)) continue;
      counts.set(key, (counts.get(key) || 0) + (/^[A-Z]/.test(w) ? 2 : 1));
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([w]) => w);
}

const NUMERIC_PRIMER = "Answer: 2. 4. 8. 10. 100.";
/** Whisper sometimes reads its prompt back on a near-silent clip. */
export function isPrimerEcho(text: string): boolean {
  const digits = (s: string) => (s.match(/\d+/g) || []).join(" ");
  return digits(text) !== "" && digits(text) === digits(NUMERIC_PRIMER) && !/[a-z]{3,}/i.test(text.replace(/answer/i, ""));
}

/** Lesson words for Whisper's initial prompt — biases decoding toward the chapter's vocabulary. */
export function sttPrompt(session: VoiceSession, opts: { expectNumber?: boolean } = {}): string {
  const parts = [
    ...session.scope.chapterNames,
    session.scope.chapter,
    session.tutor.currentConcept,
    session.currentTopic,
  ];
  const topic = [...new Set(parts.map((p) => String(p || "").trim()).filter(Boolean))].join(". ");
  // The student usually answers the tutor's last question with its words ("the fun, the help…"),
  // so that question biases Whisper toward "help" over a sound-alike like "hate".
  const lastReply = [...(session.recentMessages || [])].reverse().find((t) => t.role === "assistant")?.content || "";
  const asked = lastReply.match(/[^.!?]*\?/g)?.pop()?.trim() || "";
  const vocab = lessonVocabulary([lastReply, ...(session.explainedPoints || [])]).join(", ");
  // Last in the prompt so FastAPI's 300-char cap trims the chapter names first, not the question.
  // Whisper reads the prompt as the text just before the clip; digits there make it
  // write "2" rather than a sound-alike word ("do", "to") for a lone number.
  const numeric = opts.expectNumber ? NUMERIC_PRIMER : "";
  return [topic, vocab, asked.slice(-200), numeric].filter(Boolean).join(". ");
}

function concat(parts: Int16Array[]): Int16Array {
  const n = parts.reduce((a, b) => a + b.length, 0);
  const out = new Int16Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function splitSentences(text: string): string[] {
  const s = new SentenceStream(CHUNK_MIN_CHARS, CHUNK_MIN_CHARS);
  const out = [...s.push(text), s.flush()].filter(Boolean);
  return out.length ? out : [text];
}


function agentModeOff(session: { agentMode?: unknown }): boolean {
  return !session.agentMode;
}

/** FastAPI ConversationMemory shape: older-turn notes + the student's questions, for the system prompt. */
export function conversationMemoryFor(session: Pick<VoiceSession, "summary" | "studentLog">):
  | { conversation_summary: string; student_questions: string[]; turn_count: number }
  | undefined {
  const log = session.studentLog || [];
  if (!session.summary && !log.length) return undefined;
  return {
    conversation_summary: session.summary || "",
    student_questions: log.map((q) => q.slice(0, 120)),
    turn_count: log.length,
  };
}
