import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import jwt from "jsonwebtoken";
import { config } from "../../config";
import { VoiceController } from "./voice.controller";
import { VoiceGateway } from "./voice.gateway";
import { heardText, VoiceService } from "./voice.service";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
/* eslint-disable @typescript-eslint/no-explicit-any */

describe("what the student heard", () => {
  const parts = [
    { text: "One two three four.", from: 0, to: 1000 },
    { text: "Five six seven eight.", from: 1000, to: 2000 },
  ];
  it("stops at the word being spoken", () => {
    assert.equal(heardText(parts, 1500), "One two three four. Five six");
    assert.equal(heardText(parts, 9999), "One two three four. Five six seven eight.");
  });
});

/** An Ask AI call whose answer is `sentences`, each `sec` seconds long when spoken. */
async function call(sentences: string[], sec: number, opts: { hang?: boolean; fold?: () => Promise<any> } = {}) {
  const session: any = {
    id: "s", conversationId: "c", studentId: "1", accessToken: "x", scope: { chapterNames: [] },
    recentMessages: [], summary: "", tutor: {}, state: "LISTENING", agentMode: "ask",
  };
  const rows: { role: string; content: string }[] = [];
  const progress = {
    recordMessage: async (_c: string, role: string, content: string) => String(rows.push({ role, content }) - 1),
    updateMessage: async (id: string, content: string) => void (rows[Number(id)].content = content),
    endSession: async () => undefined,
  };
  const memory = { get: async () => session, save: async () => undefined, evict: () => undefined, drop: async () => undefined };
  const voice: any = new (VoiceService as any)(memory, { claim: async () => "ok", release: async () => true });
  voice.progress = progress;
  voice.memory = memory;
  voice.summary = { fold: opts.fold ?? (async (recent: any, summary: string) => ({ recent, summary })) };
  voice.filler = { enabledFor: () => false, release: () => undefined };
  voice.rtc = { close: async () => undefined };
  voice.tts = { synthesize: async () => ({ pcm: new Float32Array(16000 * sec), sampleRate: 16000 }) };
  voice.streamAssistant = async (a: any) => {
    for (const t of sentences) voice.streamSay(a.live, a.session, a.speech, t);
    if (opts.hang) await new Promise((_, no) => a.signal.addEventListener("abort", () => no(new Error("cut"))));
    return { answer: sentences.join(" "), ms: 0 };
  };
  await voice.attachTransport("s", () => undefined, () => undefined);
  return { voice, session, rows, live: voice.live.get("s") };
}
const ANSWER = ["Plants make food from sunlight.", "They also need water and air."];

describe("voice history", () => {
  it("keeps the whole answer when nobody cuts in", async () => {
    const c = await call(ANSWER, 0.02);
    await c.voice.runTurn("s", "How do plants eat?", Date.now(), { filler: false });
    await tick(60);
    await c.voice.interruptSession("s");
    await tick();
    assert.equal(c.session.recentMessages[1].content, ANSWER.join(" "));
    assert.equal(c.rows[1].content, ANSWER.join(" "));
  });

  it("trims a saved answer the student stopped while it was still playing", async () => {
    const c = await call(ANSWER, 5);
    await c.voice.runTurn("s", "How do plants eat?", Date.now(), { filler: false });
    await tick();
    assert.equal(c.rows[1].content, ANSWER.join(" "));
    await c.voice.interruptSession("s"); // all audio is sent, seconds of it unplayed
    await tick();
    assert.equal(c.session.recentMessages[1].content, "Plants");
    assert.equal(c.rows[1].content, "Plants");
  });

  it("remembers the heard part of an answer cut off while it was being written", async () => {
    const c = await call(ANSWER, 5, { hang: true });
    const turn = c.voice.runTurn("s", "How do plants eat?", Date.now(), { filler: false });
    await tick(30);
    await c.voice.interruptSession("s");
    await turn;
    await tick();
    assert.deepEqual(c.session.recentMessages.map((m: any) => m.content), ["How do plants eat?", "Plants"]);
    assert.deepEqual(c.rows.map((r) => r.content), ["How do plants eat?", "Plants"]);
  });

  it("a lost connection keeps every sentence that was sent", async () => {
    const c = await call(ANSWER, 5);
    await c.voice.runTurn("s", "How do plants eat?", Date.now(), { filler: false });
    await c.voice.detach("s");
    await tick();
    assert.equal(c.session.recentMessages[1].content, ANSWER.join(" "));
  });
});

describe("saving in the background", () => {
  it("a slow summary neither delays the next question nor loses it", async () => {
    let finish: (v: any) => void = () => undefined;
    const c = await call([], 0, { fold: () => new Promise((r) => (finish = r)) });
    const old = [1, 2, 3, 4].map((n) => ({ role: "user", content: `old ${n}` }));
    c.session.recentMessages = old;
    const folding = c.voice.foldLater(c.live, c.session);
    let asked = false;
    await c.voice.enqueueTurn("s", async () => {
      asked = true;
      c.session.recentMessages = [...c.session.recentMessages, { role: "user", content: "new" }];
    });
    assert.ok(asked, "the next question ran while the summary was still being written");
    finish({ summary: "notes", recent: old.slice(2) });
    await folding;
    assert.equal(c.session.summary, "notes");
    assert.deepEqual(c.session.recentMessages.map((m: any) => m.content), ["old 3", "old 4", "new"]);
  });

  it("a slow database does not hold the turn", async () => {
    const c = await call(["Hello there."], 0.01);
    c.voice.progress.recordMessage = () => new Promise(() => undefined);
    const done = await Promise.race([
      c.voice.runTurn("s", "Hi", Date.now(), { filler: false }).then(() => "done"),
      tick(1000).then(() => "stuck"),
    ]);
    assert.equal(done, "done");
  });
});

describe("who may connect and read", () => {
  // Stand-in for FastAPI: tutor 9 teaches student 1 only.
  const api = createServer((req: IncomingMessage, res: ServerResponse) => {
    const own = req.url === "/auth/me" || req.url === "/auth/tutor/students/1/profile";
    res.writeHead(own ? 200 : 404).end("{}");
  });
  const oldUrl = config.tutorApiUrl;
  before(async () => {
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    (config as any).tutorApiUrl = `http://127.0.0.1:${(api.address() as any).port}`;
  });
  after(() => {
    (config as any).tutorApiUrl = oldUrl;
    api.closeAllConnections();
    api.close();
  });
  const token = (sub: string) => jwt.sign({ sub, type: "access", role: "student" }, config.jwtSecret, { algorithm: config.jwtAlg as any });

  function connect() {
    const sent: any[] = [];
    const client: any = Object.assign(new EventEmitter(), { readyState: 1, closed: false });
    client.send = (m: string) => sent.push(JSON.parse(m));
    client.close = () => ((client.closed = true), client.emit("close"));
    const calls: string[] = [];
    const voice: any = {
      isDraining: () => false, create: async (o: any) => (calls.push(`create ${o.studentId}`), { id: "s", conversationId: "c" }),
      attachTransport: async () => "ok", handleText: async () => void calls.push("text"), onPcm: () => void calls.push("pcm"),
    };
    new VoiceGateway(voice, {} as any, {} as any).handleConnection(client);
    const say = async (m: object) => (client.emit("message", Buffer.from(JSON.stringify(m)), false), await tick(80));
    return { client, sent, calls, say };
  }

  it("the first message signs the student in", async () => {
    const c = connect();
    await c.say({ type: "text", text: "hello" });
    c.client.emit("message", Buffer.alloc(100), true);
    assert.deepEqual(c.calls, [], "nothing works before signing in");
    assert.equal(c.sent[0].iceServers, undefined);
    await c.say({ type: "session_start", token: token("1") });
    assert.deepEqual(c.calls, ["create 1"]);
    assert.equal(c.sent.at(-1).type, "session_ready");
    c.client.close();
  });

  it("a bad token is refused and disconnected", async () => {
    const c = connect();
    await c.say({ type: "session_start", token: "nonsense" });
    assert.equal(c.sent.at(-1).type, "voice_error");
    assert.ok(c.client.closed);
    assert.deepEqual(c.calls, []);
  });

  it("a tutor reads only the records of their own students", async () => {
    const progress: any = {
      studentProgress: async () => ["row"], conversationMessages: async () => ["msg"],
      conversationOwner: async (id: string) => ({ c1: "1", c2: "2" })[id] ?? null,
    };
    const ctl = new VoiceController({} as any, { get: async () => null } as any, progress, {} as any, {} as any);
    const as = (studentId: string, role: string): any => ({ user: { studentId, role }, headers: { authorization: "Bearer t" } });
    const tutor = as("9", "tutor");
    assert.deepEqual(await ctl.studentProgress("1", tutor), ["row"]);
    assert.deepEqual(await ctl.studentProgress("2", tutor), []);
    assert.deepEqual(await ctl.studentProgress("1/../2", tutor), []);
    assert.deepEqual(await ctl.messages("c1", tutor), ["msg"]);
    assert.deepEqual(await ctl.messages("c2", tutor), []);
    assert.deepEqual(await ctl.messages("c1", as("1", "student")), ["msg"]);
    assert.deepEqual(await ctl.messages("c1", as("2", "student")), []);
  });
});

describe("settings file", () => {
  it("is read when saved with Windows line endings", () => {
    // Every line was skipped, so the default login key refused every student.
    const dir = mkdtempSync(join(tmpdir(), "voice-env-"));
    try {
      writeFileSync(join(dir, ".env"), "PORT=8123\r\nEDGE_TTS_VOICE=test-voice\r\n");
      const file = pathToFileURL(resolve("src/config.ts")).href;
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env.PORT;
      delete env.EDGE_TTS_VOICE;
      const code = `import(${JSON.stringify(file)}).then((m) => { const c = (m.config ? m : m.default).config; console.log(c.port, c.edgeTtsVoice); })`;
      const out = execFileSync(process.execPath, ["--import", pathToFileURL(require.resolve("tsx")).href, "-e", code], { cwd: dir, env });
      assert.equal(String(out).trim(), "8123 test-voice");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
