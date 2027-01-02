import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { config } from "../../config";
import type { CardTurn } from "../rag/rag.client";
import { VoiceService } from "./voice.service";

const turn = (over: Partial<CardTurn>): CardTurn => ({ kind: "say", say: "", resume: "", move: "TEACH", show: null, state: { card: "a" }, ...over });

function call(cards: CardTurn, over: Record<string, unknown> = {}) {
  const session = {
    id: "s", studentId: "1", accessToken: "x", scope: { chapterNames: ["Squares"], chapterIds: ["1"], subject: "Maths" },
    recentMessages: [], tutor: { awaitingAnswer: false, quiz: [], turnsSinceCheck: 9 }, state: "LISTENING", ...over,
  } as Record<string, unknown> & { cards?: unknown };
  const s = {} as never;
  const used: string[] = [];
  const rag = {
    cards: async (o: { state?: unknown }) => (used.push(`cards ${JSON.stringify(o.state ?? null)}`), cards),
    front: async () => (used.push("front"), { kind: "look", say: "" }),
    askStream: async (_: unknown, h: { onSentence?: (t: string) => void }) => {
      used.push("textbook");
      h.onSentence?.("A cube root undoes a cube.");
      return { answer: "A cube root undoes a cube.", retrievedIds: [], pages: [], images: [], ms: 1, mathLesson: { conceptName: "other" } };
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const voice = new VoiceService({ get: async () => session, save: async () => undefined } as never, s, s, rag as never, s, s, s, s, s, s, s, s) as any;
  const events: string[] = [];
  const said: string[] = [];
  const live = {
    sessionId: "s", emit: (e: string) => void events.push(e), emitPcm: () => undefined, abort: new AbortController(), turnId: 0, ttfa: [],
    shownImages: new Set(), chunks: [], preroll: [], vad: { reset: () => undefined }, pendingPcm: null, pendingAt: 0, turnQ: Promise.resolve(),
  };
  voice.live.set("s", live);
  voice.armFiller = () => undefined;
  voice.saveTurn = () => undefined;
  voice.foldLater = async () => undefined;
  voice.timelineFile = "";
  voice.prepareSpeech = async (say: string) => (said.push(say), { say, pcm: new Float32Array(160), sampleRate: 16000 });
  voice.lessonTurn = async () => (used.push("old lesson"), null);
  voice.log = { log: () => undefined, warn: () => undefined, debug: () => undefined };
  return { ask: (t: string) => voice.runTurn("s", t, Date.now(), { filler: false }), session, used, said, events };
}

describe("card tutor", () => {
  const before = config.cardTutor;
  beforeEach(() => void ((config as { cardTutor: boolean }).cardTutor = true));
  afterEach(() => void ((config as { cardTutor: boolean }).cardTutor = before));

  it("speaks the card's words, shows its picture and keeps the child's place", async () => {
    const c = call(turn({ say: "Think of a floor tile. How many sides does it have?", show: { conceptName: "Square" } }), { cards: { card: "old" } });
    await c.ask("First, explain me what is square.");
    assert.deepEqual(c.used, ['cards {"card":"old"}']);
    assert.match(c.said.join(" "), /floor tile/);
    assert.ok(c.events.includes("math_lesson"));
    assert.deepEqual(c.session.cards, { card: "a" });
  });

  it("lets the textbook answer a question the cards do not cover, then goes back", async () => {
    const c = call(turn({ kind: "look", resume: "Now back to our question. What is 6 times 6?" }));
    await c.ask("What is a cube root?");
    assert.deepEqual(c.used, ["cards null", "textbook"]);
    assert.match(c.said.join(" "), /undoes a cube.*back to our question\. What is 6 times 6\?$/);
    assert.ok(!c.events.includes("math_lesson"), "no unrelated lab");
  });

  it("drops an old quiz instead of marking the reply against it", async () => {
    const c = call(turn({ say: "Sorry about that." }), { tutor: { awaitingAnswer: true, turnsSinceCheck: 0, quiz: [{ question: "2+2?", expected: "4", attempts: 0, done: false }] } });
    await c.ask("I don't understand anything");
    assert.deepEqual(c.said, ["Sorry about that."]);
  });

  it("leaves chapters without cards, and the switch off, to the old tutor", async () => {
    const c = call(turn({ kind: "off", state: null }));
    await c.ask("What is a square?");
    assert.deepEqual(c.used, ["cards null", "old lesson", "textbook"]);
    (config as { cardTutor: boolean }).cardTutor = false;
    const off = call(turn({}));
    await off.ask("What is a square?");
    assert.ok(!off.used.some((u) => u.startsWith("cards")));
  });
});
