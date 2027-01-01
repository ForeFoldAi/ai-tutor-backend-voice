import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { offersAnswer, parseLessonPlace, type TopicLessonPayload } from "../tutor/topic-lesson";
import { aboutTime, isTopicsListRequest, isWaitingRemark } from "../tutor/lesson-wait";
import { WHICH_TOPIC_SPEECH } from "../tutor/reply-mode";
import { VoiceService } from "./voice.service";

const topics = ["Is This a Multiple Of?", "Checking Divisibility Quickly", "Digits in Disguise"];
const step = { title: "S", explain: "A number is divisible by 10 if it ends in 0.", check: { type: "recall", question: "Q?", answer: "A" }, figures: [], reteach: "R" };
const found = (i: number) => ({ found: true, topic_index: i, topic_title: topics[i], total_topics: 3, next_topic_title: "" });
const lesson = (i: number) =>
  ({ ...found(i), pages: [1, 2], figures: {}, plan: { hook: "Hook?", steps: [step], explain_back: { prompt: "P", points: ["a"] }, summary: ["s"], exam_questions: [] } }) as unknown as TopicLessonPayload;
const ready3 = [{ topicIndex: 2, topicTitle: topics[2] }];

type Build = { lesson: TopicLessonPayload | null; retryInSec?: number; readyTopics: typeof ready3 };

function setup(build: (i: number) => Promise<Build>) {
  const s = {} as never;
  const session = { id: "x", replyMode: "lesson", recentMessages: [], scope: { chapterNames: [], chapterIds: ["1"] }, tutor: {} } as Record<string, any>;
  const memory = { get: async () => session, save: async () => undefined } as never;
  const voice = new VoiceService(memory, s, s, s, s, s, s, s, s, s, s, s) as unknown as Record<string, any>;
  let pct = 20;
  voice.rag = {
    topicLesson: async (o: { topicRef?: string; topicIndex?: number; resolveOnly?: boolean }) => {
      if (!o.resolveOnly) return null;
      const m = /topic (\d)/i.exec(o.topicRef || "");
      return m ? found(Number(m[1]) - 1) : null;
    },
    buildLesson: (o: { topicIndex: number }) => build(o.topicIndex),
    lessonProgress: async () => ({ percent: (pct += 10), stage: "Writing the lesson steps" }),
  };
  const events: (Record<string, any> | null)[] = [];
  const started: string[] = [];
  const live = {
    emit: (e: string, p: Record<string, any>) => e === "lesson_progress" && events.push(p.build),
    turnActive: false, speaking: false, chunks: [], pendingPcm: null, lastSpokeAt: 0, fillerEndsAt: 0, turnQ: Promise.resolve(),
  } as Record<string, any>;
  voice.live.set("x", live);
  voice.streamSay = () => undefined;
  voice.runTurn = async (_id: string, text: string, _t: number, o: { lessonReady?: TopicLessonPayload }) => {
    started.push(`${text}|${!!o.lessonReady}`);
    voice.stopLessonWait(live, session); // as starting the lesson does
  };
  const say = (t: string) =>
    voice.lessonTurn(session, t, live, { dispatched: 0, queue: Promise.resolve() }, 1, new AbortController().signal) as Promise<{ reply: string } | null>;
  return { voice, session, live, events, started, say };
}

/** Let promises settle while fake time moves on. */
async function pass(ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 500) {
    mock.timers.tick(500);
    for (let i = 0; i < 12; i++) await Promise.resolve();
  }
}

describe("opening a lesson by voice", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 }));
  afterEach(() => mock.timers.reset());

  it("a saved lesson starts at once, with no waiting card", async () => {
    const { session, events, say } = setup(async (i) => ({ lesson: lesson(i), readyTopics: [] }));
    assert.match((await say("start topic 2"))!.reply, /Let's learn topic 2.*teaching step/s);
    assert.equal(session.lesson.topicIndex, 1);
    assert.equal(session.pendingLesson, undefined);
    assert.ok(events.every((e) => e === null));
  });

  it("shows real progress, frees the student, then starts by itself", async () => {
    let finish: (b: Build) => void = () => undefined;
    const { live, events, started, say } = setup(() => new Promise((r) => (finish = r)));
    const turn = say("start topic 2");
    await pass(7000);
    assert.match((await turn)!.reply, /preparing this lesson now/);
    const pcts = events.map((e) => e!.percent);
    assert.ok(pcts.length >= 3 && pcts.every((p, i) => !i || p >= pcts[i - 1]), String(pcts));
    assert.match((await say("how long?"))!.reply, /Topic 2 is about \d+ percent ready/);
    assert.equal(await say("What is a prime number?"), null); // answered as a normal question
    live.speaking = true;
    finish({ lesson: lesson(1), readyTopics: [] });
    await pass(3000);
    assert.deepEqual(started, []); // never over the tutor's own answer
    live.speaking = false;
    await pass(2000);
    assert.deepEqual(started, ["Start topic 2|true"]);
  });

  it("starts the lesson it already has: one opening, no second fetch", async () => {
    let finish: (b: Build) => void = () => undefined;
    let builds = 0;
    // A second fetch would never come back, as in the live test.
    const { voice, session, live, say } = setup(() => (builds++, new Promise((r) => (finish = r))));
    const spoken: string[] = [];
    voice.runTurn = async (_id: string, text: string, _t: number, o: { lessonReady?: TopicLessonPayload }) => {
      const out = await voice.lessonTurn(session, text, live, { dispatched: 0, queue: Promise.resolve() }, 2, new AbortController().signal, o.lessonReady);
      spoken.push(out.reply);
    };
    const turn = say("start topic 2");
    await pass(7000);
    await turn;
    finish({ lesson: lesson(1), readyTopics: [] });
    await pass(20_000);
    assert.equal(builds, 1);
    assert.equal(spoken.length, 1);
    assert.match(spoken[0], /^Your lesson is ready! Let's learn topic 2.*teaching step/s);
    assert.doesNotMatch(spoken[0], /preparing/);
    assert.equal(live.lessonWait, undefined);
    assert.equal(session.lesson.topicIndex, 1);
  });

  it("tries again when the student spoke just as the lesson was starting", async () => {
    let finish: (b: Build) => void = () => undefined;
    const { voice, session, live, say } = setup(() => new Promise((r) => (finish = r)));
    let tries = 0;
    voice.runTurn = async () => { if (++tries === 2) voice.stopLessonWait(live, session); };
    const turn = say("start topic 2");
    await pass(7000);
    await turn;
    finish({ lesson: lesson(1), readyTopics: [] });
    await pass(10_000);
    assert.equal(tries, 2);
  });

  it("AI busy: says when, offers a ready topic, tries again by itself", async () => {
    let tries = 0;
    const { events, started, say } = setup(async (i) =>
      ++tries === 1 ? { lesson: null, retryInSec: 600, readyTopics: ready3 } : { lesson: lesson(i), readyTopics: [] });
    const out = (await say("start topic 2"))!.reply;
    assert.match(out, /again in about 10 minutes.*Topic 3, Digits in Disguise, is ready now/s);
    assert.equal(events.at(-1)!.status, "waiting");
    await pass(300_000);
    assert.match((await say("Why what is the reason?"))!.reply, /AI helper is very busy.*about 5 minutes/s);
    assert.equal(tries, 1);
    await pass(310_000);
    assert.equal(tries, 2);
    assert.deepEqual(started, ["Start topic 2|true"]);
  });

  it("does not cut into another lesson the student went on with", async () => {
    let tries = 0;
    const { session, events, started, say } = setup(async (i) =>
      ++tries === 1 ? { lesson: null, retryInSec: 60, readyTopics: ready3 } : { lesson: lesson(i), readyTopics: [] });
    await say("start topic 2");
    session.lesson = { topicIndex: 2, phase: "check" };
    await pass(70_000);
    assert.deepEqual(started, []);
    assert.equal(events.at(-1)!.status, "ready");
  });

  it("choosing another topic drops the first one", async () => {
    const { session, started, say } = setup(async (i) =>
      i === 1 ? { lesson: null, retryInSec: 60, readyTopics: ready3 } : { lesson: lesson(i), readyTopics: [] });
    await say("start topic 2");
    await say("start topic 3");
    await pass(200_000);
    assert.equal(session.lesson.topicIndex, 2);
    assert.deepEqual(started, []);
  });

  it("a build that failed is not called busy, and is not retried forever", async () => {
    let tries = 0;
    const { events, say } = setup(async () => (tries++, { lesson: null, readyTopics: [] }));
    assert.match((await say("start topic 1"))!.reply, /couldn't get this lesson ready/);
    await pass(100_000);
    assert.equal(tries, 1);
    assert.equal(events.at(-1)!.status, "failed");
  });

  it("'list out the topics' lists them; it does not open topic 1", async () => {
    const { say } = setup(async (i) => ({ lesson: lesson(i), readyTopics: [] }));
    assert.equal(await say("Can you list out the topics?"), null);
    // The chat answers ordinary talk and questions no topic teaches; only a wrong topic number is asked again.
    for (const t of ["okay", "can you hear me?", "who is the prime minister of India?"]) assert.equal(await say(t), null, t);
    assert.equal((await say("start the tenth topic"))!.reply, WHICH_TOPIC_SPEECH);
  });
});

describe("coming back after ending a call", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 }));
  afterEach(() => mock.timers.reset());
  const long = (i: number) => {
    const l = lesson(i) as unknown as Record<string, any>;
    return { ...l, plan: { ...l.plan, steps: Array.from({ length: 10 }, (_, n) => ({ ...step, pages: [], key_points: [], key_terms: [], title: `Step title ${n + 1}`, check: { type: "recall", question: `Question ${n + 1}?`, answer: "A" } })) } } as unknown as TopicLessonPayload;
  };
  const back = () => {
    const x = setup(async (i) => ({ lesson: long(i), readyTopics: [] }));
    const plain = x.voice.rag.topicLesson;
    x.voice.rag.topicLesson = async (o: { topicRef?: string; topicIndex?: number; resolveOnly?: boolean; matchContent?: boolean }) =>
      o.resolveOnly ? (await plain(o)) ?? (o.matchContent ? found(0) : null) : long(o.topicIndex!);
    x.session.lessonPlace = { topicIndex: 0, topicTitle: topics[0], step: 6 };
    return x;
  };
  it("checks an answer and stays at step 7 instead of opening the topic again", async () => {
    const { session, say } = back();
    const out = (await say("in want to give ans for expersion 1,2,3,4\n\n1+2-3-4")) as unknown as { resume: string; lessonContext: string };
    assert.match(out.resume, /Question 7\?/);
    assert.match(out.lessonContext, /EARLIER QUESTIONS[\s\S]*Step 1: Question 1\?/);
    assert.equal(session.lesson.step, 6);
  });
  it("opens the topic where the student stopped, or from the start when asked", async () => {
    for (const t of ["start topic 1", "continue", "Okay, let's continue."]) {
      const { say } = back();
      const reply = (await say(t))!.reply;
      assert.match(reply, /Welcome back! You had reached step 7 of 10.*Step 7 of 10/s, t);
    }
    const { say } = back();
    assert.match((await say("start topic 1 from the beginning"))!.reply, /I'll teach it in 10 teaching steps/);
    assert.match((await say("start topic 1 from the beginning"))!.reply, /I'll teach it in 10 teaching steps/);
    const other = back();
    assert.match((await other.say("start topic 2"))!.reply, /I'll teach it in 10 teaching steps/);
  });
  it("without a kept place, an answer goes to the normal chat", async () => {
    const x = back();
    x.session.lessonPlace = undefined;
    assert.equal(await x.say("1+2-3-4"), null);
    assert.equal(x.session.lesson, undefined);
  });
  it("tells an answer from a question", () => {
    for (const t of ["1+2-3-4", "my answer is 5", "I want to give the answer for step 1", "answer is 12"]) assert.equal(offersAnswer(t), true, t);
    for (const t of ["what is 3 + 4?", "3+4?", "I want to learn topic 1", "give me an example", "what is the answer", "explain parity"]) assert.equal(offersAnswer(t), false, t);
    assert.deepEqual(parseLessonPlace({ topicIndex: 0, step: 6, topicTitle: "T" }), { topicIndex: 0, step: 6, topicTitle: "T" });
    for (const bad of [null, "x", { topicIndex: -1, step: 1, topicTitle: "T" }, { topicIndex: 0, step: "6", topicTitle: "T" }]) assert.equal(parseLessonPlace(bad), undefined);
  });
});

describe("waiting words", () => {
  it("tells remarks about the wait from real questions", () => {
    for (const t of ["okay", "What going on?", "Why what is the reason?", "how long?", "Is it ready?", "hello"]) assert.equal(isWaitingRemark(t), true, t);
    for (const t of ["What is divisibility?", "Why is 12 divisible by 3?", "What is a multiple?", "start topic 3", ""]) assert.equal(isWaitingRemark(t), false, t);
    assert.equal(isTopicsListRequest("Can you list all the topics of this chapter?"), true);
    assert.equal(isTopicsListRequest("What all topics are there?"), true);
    assert.equal(isTopicsListRequest("What topics do we have?"), true);
    assert.equal(isTopicsListRequest("start topic 2"), false);
    assert.equal(isTopicsListRequest("show me topic 2"), false);
    assert.equal(aboutTime(610), "in about 10 minutes");
    assert.equal(aboutTime(20), "in less than a minute");
  });
});
