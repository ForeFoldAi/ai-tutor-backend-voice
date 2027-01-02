import { parseLessonPlace } from "../tutor/topic-lesson";
import { Logger } from "@nestjs/common";
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WebSocketGateway,
} from "@nestjs/websockets";
import type { Server, WebSocket } from "ws";
import { type AccessUser, tokenAcceptedByApi, verifyAccessToken } from "../../common/jwt";
import { MSG } from "../../common/messages";
import { iceServers } from "../../config";
import {
  AssistantAgentMode,
  ConversationMemoryService,
} from "../conversation/conversation-memory.service";
import type { ChatTurn } from "../tutor/interfaces";
import { normalizeReplyMode } from "../tutor/reply-mode";
import { Allowance } from "./allowance";
import { VoiceService } from "./voice.service";
import { WebrtcService } from "./webrtc.service";

type Client = WebSocket & { sessionId?: string; studentId?: string; greetText?: string; quiet?: boolean; words?: Allowance; audio?: Allowance };

const HEARTBEAT_MS = 30_000;
/** A socket proves who it is in its first message; one that never does is closed. */
const SIGN_IN_MS = 10_000;
/** A mic frame is ~8 KB; the largest message is the chat history sent at the start. */
const MAX_MESSAGE_BYTES = 1024 * 1024;
/** Each typed question costs an AI call: 8 at once, then one every 3 seconds. */
const TEXT_ALLOWANCE = [8, 1 / 3] as const;
/** Live speech is 32 KB a second. Twice that, plus a minute saved up on a stalled network. */
const AUDIO_ALLOWANCE = [2 * 1024 * 1024, 64 * 1024] as const;
/** A student's open calls. More than one is normal for a moment, while a lost call reconnects. */
const MAX_CALLS = 4;

function normalizeAgentMode(raw: unknown): AssistantAgentMode | undefined {
  const m = String(raw || "")
    .trim()
    .toLowerCase();
  if (m === "free" || m === "ask" || m === "practice" || m === "explain") return m;
  return undefined;
}

function parseConversationHistory(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const role = String(row.role || "");
    const content = String(row.content || "").trim();
    if ((role === "user" || role === "assistant") && content) {
      out.push({ role, content });
    }
  }
  return out.slice(-14);
}

@WebSocketGateway({ path: "/rtc/voice", maxPayload: MAX_MESSAGE_BYTES })
export class VoiceGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  private readonly log = new Logger(VoiceGateway.name);
  private server?: Server;

  constructor(
    private readonly voice: VoiceService,
    private readonly rtc: WebrtcService,
    private readonly memory: ConversationMemoryService,
  ) {}

  /** A phone that loses signal never closes its socket: end calls that miss a whole heartbeat. */
  afterInit(server: Server): void {
    this.server = server;
    setInterval(() => {
      for (const c of server.clients as Set<Client>) {
        if (c.quiet) c.terminate();
        else {
          c.quiet = true;
          c.ping();
        }
      }
    }, HEARTBEAT_MS).unref();
  }

  handleConnection(client: Client): void {
    client.on("pong", () => {
      client.quiet = false;
    });
    client.on("message", (raw, isBinary) => {
      if (isBinary) {
        // Trust the ws isBinary flag — text JSON also arrives as Buffer.
        const buf = Buffer.isBuffer(raw)
          ? raw
          : raw instanceof ArrayBuffer
            ? Buffer.from(raw)
            : ArrayBuffer.isView(raw)
              ? Buffer.from(
                  (raw as ArrayBufferView).buffer,
                  (raw as ArrayBufferView).byteOffset,
                  (raw as ArrayBufferView).byteLength,
                )
              : null;
        if (!client.sessionId || !buf || buf.length === 0) return;
        client.audio ??= new Allowance(...AUDIO_ALLOWANCE);
        if (client.audio.take(buf.length)) this.voice.onPcm(client.sessionId, buf);
        else {
          this.log.warn(`audio flood student=${client.studentId}`);
          client.close();
        }
        return;
      }
      void this.onMessage(client, Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
    });
    // The login token comes in session_start / session_resume, never in the address: addresses
    // are written to proxy and server logs. Nothing else works until then (no client.sessionId).
    const timer = setTimeout(() => {
      if (!client.studentId) client.close();
    }, SIGN_IN_MS);
    client.on("close", () => clearTimeout(timer));
    this.send(client, "session_started");
  }

  /** The signed-in student, or null after telling the client why not. */
  private async signIn(client: Client, token: string): Promise<AccessUser | null> {
    let user: AccessUser;
    try {
      user = verifyAccessToken(token);
    } catch {
      this.send(client, "voice_error", { message: "Please sign in again." });
      client.close();
      return null;
    }
    // Signed in on another device since: the client's token_expired handler refreshes, the refresh
    // is refused, and the student is signed out with the reason. No session is created here.
    if (!(await tokenAcceptedByApi(token))) {
      this.send(client, "token_expired", { message: MSG.authExpired });
      return null;
    }
    let open = 0;
    for (const c of (this.server?.clients ?? []) as Iterable<Client>) if (c !== client && c.studentId === user.studentId) open += 1;
    if (open >= MAX_CALLS) {
      this.send(client, "voice_error", { message: "You have too many voice calls open. Close the other tabs and try again." });
      client.close();
      return null;
    }
    client.studentId = user.studentId;
    return user;
  }

  handleDisconnect(client: Client): void {
    if (client.sessionId) void this.voice.detach(client.sessionId, client);
  }

  private async onMessage(client: Client, raw: string): Promise<void> {
    let msg: { type?: string; [k: string]: unknown };
    try {
      msg = JSON.parse(raw) as { type?: string };
    } catch {
      return;
    }
    const type = String(msg.type || "");
    try {
      if (type === "session_start") {
        if (this.voice.isDraining()) {
          this.send(client, "voice_error", { message: "Voice server is restarting. Try again in a moment." });
          return;
        }
        await this.startCall(client, msg);
        return;
      }
      if (type === "session_resume") {
        if (this.voice.isDraining()) {
          this.send(client, "voice_error", { message: "Voice server is restarting. Try again in a moment." });
          return;
        }
        await this.resumeCall(client, msg);
        return;
      }
      // Only the session this socket started or resumed — a client-supplied id
      // would let one student type into, interrupt or end another's call.
      const sessionId = client.sessionId || "";
      if (!sessionId) return;
      if (type === "sdp_offer") {
        const answer = await this.rtc.acceptOffer(
          sessionId,
          { type: "offer", sdp: String(msg.sdp || "") },
          (buf) => this.voice.onPcm(sessionId, buf),
          (ice) => this.send(client, "ice", ice),
        );
        this.send(client, "sdp_answer", answer);
        if (client.greetText) {
          const text = client.greetText;
          client.greetText = undefined;
          void this.voice.handleText(sessionId, text, { filler: false, synthetic: true });
        }
        return;
      }
      if (type === "ice") {
        await this.rtc.addIce(sessionId, {
          candidate: String(msg.candidate || ""),
          sdpMid: (msg.sdpMid as string) ?? null,
          sdpMLineIndex: (msg.sdpMLineIndex as number) ?? null,
        });
        return;
      }
      if (type === "interrupt") {
        await this.voice.interruptSession(sessionId);
        return;
      }
      if (type === "token_update") {
        const token = String(msg.token || "");
        if (!sessionId || !token || !client.studentId) return;
        const ok = await this.voice.updateAccessToken(sessionId, token, client.studentId);
        if (!ok) this.send(client, "voice_error", { message: "Session expired. Start a new voice session." });
        return;
      }
      if (type === "text") {
        client.words ??= new Allowance(...TEXT_ALLOWANCE);
        if (!client.words.take(1)) {
          this.send(client, "voice_error", {
            message: "You're sending questions very quickly. Please wait a few seconds and try again.",
            recoverable: true,
          });
          return;
        }
        const rawIds = msg.image_ids ?? msg.imageIds;
        const imageIds = Array.isArray(rawIds)
          ? rawIds.map((x) => String(x || "").trim()).filter(Boolean)
          : undefined;
        await this.voice.handleText(sessionId, String(msg.text || ""), { imageIds });
        return;
      }
      if (type === "reply_mode") {
        const mode = normalizeReplyMode(msg.mode);
        if (mode) await this.voice.setReplyMode(sessionId, mode);
        return;
      }
      if (type === "session_end") {
        await this.voice.end(sessionId);
        client.sessionId = undefined;
        return;
      }
    } catch (err) {
      this.log.warn(`${type} ${err}`);
      if (String(err).includes("server_draining")) {
        this.send(client, "voice_error", { message: "Voice server is restarting. Try again in a moment." });
        return;
      }
      this.send(client, "voice_error", { message: MSG.webrtcFail });
    }
  }

  private wireTransport(client: Client, sessionId: string): Promise<"ok" | "owned_elsewhere"> {
    return this.voice.attachTransport(
      sessionId,
      (event, payload) => this.send(client, event, payload),
      (buf) => {
        if (client.readyState !== 1) return;
        client.send(buf);
      },
      client,
    );
  }

  private async startCall(client: Client, msg: Record<string, unknown>): Promise<void> {
    const token = String(msg.token || "");
    const user = await this.signIn(client, token);
    if (!user) return;
    const agentMode = normalizeAgentMode(msg.agentMode ?? msg.agent_mode);
    const history = parseConversationHistory(msg.conversationHistory ?? msg.conversation_history);
    const session = await this.voice.create({
      studentId: user.studentId,
      token,
      scope: {
        board: String(msg.board || ""),
        classLevel: String(msg.classLevel || ""),
        subject: String(msg.subject || ""),
        chapterIds: Array.isArray(msg.chapterIds) ? msg.chapterIds.map(String) : [],
        chapterNames: Array.isArray(msg.chapterNames) ? msg.chapterNames.map(String) : [],
        chapter: msg.chapter ? String(msg.chapter) : undefined,
      },
      agentMode,
      conversationHistory: history,
      replyMode: normalizeReplyMode(msg.replyMode ?? msg.reply_mode),
      lessonPlace: parseLessonPlace(msg.lessonPlace),
    });
    // A second session_start on the same socket must not leave the first call's live state behind.
    if (client.sessionId && client.sessionId !== session.id) {
      await this.voice.detach(client.sessionId, client);
    }
    client.sessionId = session.id;
    const attached = await this.wireTransport(client, session.id);
    if (attached === "owned_elsewhere") {
      await this.voice.end(session.id);
      this.send(client, "voice_error", {
        message: "Session is active on another server. Close other tabs and try again.",
      });
      return;
    }
    this.log.log(
      `session ready id=${session.id} student=${user.studentId}${agentMode ? ` agentMode=${agentMode}` : ""}`,
    );
    const greet = String(msg.greet || "") === "1";
    this.send(client, "session_ready", {
      sessionId: session.id,
      conversationId: session.conversationId,
      iceServers: iceServers(),
      resumed: false,
    });
    if (greet) {
      if (agentMode) {
        // Fixed TTS only — does not call student_assistant (keeps Ask AI answers unchanged).
        void this.voice.speakAssistantGreeting(session.id);
      } else {
        void this.voice.handleText(
          session.id,
          "Greet me briefly and ask what I would like to learn today. Do not start teaching yet.",
          { filler: false, synthetic: true },
        );
      }
    }
  }

  private async resumeCall(client: Client, msg: Record<string, unknown>): Promise<void> {
    const token = String(msg.token || "");
    const user = await this.signIn(client, token);
    if (!user) return;
    const sessionId = String(msg.sessionId || "");
    if (!sessionId) {
      this.send(client, "voice_error", { message: "Missing session id." });
      return;
    }
    const session = await this.memory.get(sessionId);
    if (!session || session.studentId !== user.studentId) {
      this.send(client, "voice_error", { message: "Session expired. Start a new voice session.", code: "session_gone" });
      return;
    }
    const updated = await this.voice.updateAccessToken(sessionId, token, user.studentId);
    if (!updated) {
      this.send(client, "voice_error", { message: "Session expired. Start a new voice session.", code: "session_gone" });
      return;
    }
    client.sessionId = sessionId;
    const attached = await this.wireTransport(client, sessionId);
    if (attached === "owned_elsewhere") {
      client.sessionId = undefined;
      this.send(client, "voice_error", {
        message: "Session is active on another server. Close other tabs and try again.",
      });
      return;
    }
    session.state = "LISTENING";
    await this.memory.save(session);
    this.log.log(`session resumed id=${sessionId} student=${user.studentId}`);
    this.send(client, "session_ready", {
      sessionId: session.id,
      conversationId: session.conversationId,
      iceServers: iceServers(),
      resumed: true,
    });
  }

  private send(client: WebSocket, type: string, payload: Record<string, unknown> = {}): void {
    if (client.readyState !== 1) return;
    client.send(JSON.stringify({ type, ...payload }));
  }
}
