import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { config } from "../../config";
import type { FrontTurn } from "../rag/rag.client";
import { audioPieces } from "./providers/edge.tts";
import { mark, timeline, type Clock } from "./timeline";
import { VoiceService } from "./voice.service";

(config as { cardTutor: boolean }).cardTutor = false; // the old tutor, whatever the local .env says

/** One call; `front` is what the front tutor decides, `asked` what reached the textbook tutor. */
function call(front: FrontTurn | (() => Promise<FrontTurn>), over: Record<string, unknown> = {}) {
  const session = {
    id: "s", studentId: "1", accessToken: "x", scope: { chapterNames: ["Squares"], chapterIds: ["1"], subject: "Maths" },
    recentMessages: [], tutor: { awaitingAnswer: false, quiz: [], turnsSinceCheck: 0 }, state: "LISTENING",
    replyMode: "lesson", ...over, // in normal replies the chapter tutor answers small talk itself
  };
  const s = {} as never;
  const memory = { get: async () => session, save: async () => undefined } as never;
  const summary = { maybeFold: async () => undefined } as never;
  const fronted: string[] = [];
  const asked: string[] = [];
  const rag = {
    front: async (o: { query: string }) => (fronted.push(o.query), typeof front === "function" ? front() : front),
    askStream: async (o: { query: string }, h: { onSentence?: (t: string) => void }) => {
      asked.push(o.query);
      h.onSentence?.("A square number is a number times itself.");
      return { answer: "A square number is a number times itself.", retrievedIds: [], pages: [], images: [], ms: 1, voiceMeta: { timing: { search: 30, AI: 50 } } };
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const voice = new VoiceService(memory, s, summary, rag as never, s, s, s, s, s, s, s, s) as any;
  const events: string[] = [];
  const said: string[] = [];
  const live = {
    sessionId: "s", emit: (e: string) => void events.push(e), emitPcm: () => undefined, abort: new AbortController(), turnId: 0, ttfa: [],
    shownImages: new Set(), chunks: [], preroll: [], vad: { reset: () => undefined }, pendingPcm: null, pendingAt: 0, turnQ: Promise.resolve(),
  };
  voice.live.set("s", live);
  voice.armFiller = () => undefined;
  voice.lessonTurn = async () => null;
  voice.saveTurn = () => undefined;
  voice.foldLater = async () => undefined;
  voice.prepareSpeech = async (say: string) => (said.push(say), { say, pcm: new Float32Array(160), sampleRate: 16000 });
  const lines: string[] = [];
  voice.log = { log: (l: string) => lines.push(l), warn: (l: string) => lines.push(`WARN ${l}`), debug: () => undefined };
  return { ask: (t: string, o = {}) => voice.runTurn("s", t, Date.now(), { filler: false, ...o }), voice, live, session, fronted, asked, said, events, lines };
}
const look: FrontTurn = { kind: "look", say: "" };

describe("front tutor", () => {
  it("answers small talk without the textbook, and shows no lab", async () => {
    const c = call({ kind: "say", say: "Yes, I can hear you well!" });
    await c.ask("Can you hear me?");
    assert.deepEqual(c.asked, []);
    assert.deepEqual(c.said, ["Yes, I can hear you well!"]);
    assert.ok(!c.events.some((e) => /lesson|experiment|images/.test(e)), c.events.join());
    assert.deepEqual(c.session.recentMessages.map((m: { content: string }) => m.content), ["Can you hear me?", "Yes, I can hear you well!"]);
  });

  it("answers a greeting that sounds like a goodbye, and thanks, the same way", async () => {
    for (const words of ["Good to see you, mom.", "Thank you", "My name is Ravi"]) {
      const c = call({ kind: "say", say: "Nice to see you too!" });
      await c.ask(words);
      assert.deepEqual([c.asked, c.said], [[], ["Nice to see you too!"]], words);
    }
  });

  it("opens no lab on a goodbye, even when the full tutor answers it", async () => {
    const c = call(look);
    await c.ask("Bye, see you tomorrow");
    assert.equal(c.asked.length, 1);
    assert.equal(c.live.lastSpeech.holdPanel, true);
  });

  it("opens a lab on \"okay\" only when something to see was offered", async () => {
    for (const [offer, held] of [["Nice. Ready to start with square numbers?", true], ["Would you like to see an example?", false]] as const) {
      const c = call(look, { recentMessages: [{ role: "assistant", content: offer }] });
      await c.ask("Okay");
      assert.equal(!!c.live.lastSpeech.holdPanel, held, offer);
    }
  });

  it("gives real questions to the full tutor, in the student's words", async () => {
    const c = call(look);
    await c.ask("What is a square number?");
    assert.deepEqual(c.asked, ["What is a square number?"]);
    assert.match(c.lines.join("\n"), /timeline \w+: \d+ ms \| front tutor \d+ \| answer \d+ \(search 30, AI 20\) \| voice \d+/);
  });

  it("is skipped in normal replies: the chapter tutor answers at once", async () => {
    const c = call({ kind: "say", say: "Hi!" }, { replyMode: "normal" });
    await c.ask("How are you?");
    assert.deepEqual([c.fronted, c.asked], [[], ["How are you?"]]);
  });

  it("a plain sum opens no lesson in lesson mode", async () => {
    const c = call(look);
    delete c.voice.lessonTurn; // the real one
    c.voice.rag.topicLesson = async () => assert.fail("no lesson for a sum");
    await c.ask("what is 7 times 8");
    assert.deepEqual(c.asked, ["what is 7 times 8"]);
  });

  it("small talk never opens a lesson in lesson mode", async () => {
    const c = call({ kind: "say", say: "That sounds fun!" }, { replyMode: "lesson" });
    c.voice.lessonTurn = async () => assert.fail("no lesson for small talk");
    await c.ask("I played cricket with my brother today");
    assert.deepEqual(c.said, ["That sounds fun!"]);
  });

  it("is not asked while an answer is awaited, for a greeting of our own, or for a topic", async () => {
    const quiz = [{ question: "Q?", expected: "a square", attempts: 0, done: false }];
    const waiting = call(look, { tutor: { awaitingAnswer: true, quiz, turnsSinceCheck: 0 } });
    waiting.voice.evaluator = { gradeQuiz: async () => [{ index: 0, grade: "CORRECT" }], quizFeedback: async () => "Right!" };
    waiting.voice.progress = { recordGrade: async () => undefined };
    await waiting.ask("a square");
    const own = call(look);
    await own.ask("Greet the student", { synthetic: true });
    assert.deepEqual([waiting.fronted, own.fronted], [[], []]);
  });

  it("drops the turn when the student goes on after half a sentence", async () => {
    const c = call({ kind: "wait", say: "" });
    Object.assign(c.live, { pendingPcm: new Int16Array(1), pendingAt: Date.now() });
    const turn = c.ask("My question is about");
    setTimeout(() => c.live.abort.abort(), 60);
    await turn;
    assert.deepEqual([c.asked, c.said], [[], []]);
  });
});

describe("sentence audio", () => {
  it("resets its time limit with every piece that arrives", async () => {
    async function* body() {
      for (let i = 0; i < 3; i++) yield new Uint8Array(3200);
    }
    let pieces = 0;
    let ended = 0;
    let heard = 0;
    for await (const pcm of audioPieces(body(), () => pieces++, () => ended++)) heard += pcm.length;
    assert.deepEqual([pieces, ended, heard], [3, 1, 4800]);
  });
});

describe("timeline", () => {
  it("adds up, and names each step once", () => {
    const clock: Clock = { start: 1000, marks: [] };
    mark(clock, "silence", 1350);
    mark(clock, "answer", 2000);
    mark(clock, "answer", 2600);
    mark(clock, "voice", 2400);
    assert.equal(timeline(clock, { AI: 600, search: 200 }), "1400 ms | silence 350 | answer 650 (search 200, AI 400) | voice 400");
  });
});
