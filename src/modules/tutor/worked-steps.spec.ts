import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freshPanel } from "../voice/voice.service";
import { gradeNumeric } from "./answer-evaluator.service";
import { isOpenAsk } from "./open-ask";
import { sceneMathLesson, startLesson, stepSpeech, answeredEarlier, withSaid, yesNoFirst, type LessonSceneData, type LessonState, type TopicLessonPayload } from "./topic-lesson";

const worked = {
  given: ["m = 4", "q = -9"],
  find: "Is 4m + 2q even",
  steps: ["4m = 4 × 4 = 16", "2q = 2 × (-9) = -18", "16 + (-18) = -2"],
  answer: "-2, which is even",
};
const step = (w?: typeof worked) => ({
  title: "Breaking Even", pages: [], move: "worked_example", explain: "4m + 2q is always even.", example: "If m=4, q=-9, 16 - 18 = -2.", connect: "",
  figures: [], key_points: [], key_terms: [], misconception: "", reteach: "", worked: w,
  check: { type: "apply", question: "Is 6x + 4 always even?", answer: "Yes" },
});
const lesson = (w: typeof worked | undefined, style: "speech" | "text") =>
  startLesson(
    { found: true, topic_index: 0, topic_title: "T", total_topics: 1, pages: [], figures: {}, plan: { hook: "", steps: [step(w)], explain_back: { prompt: "", points: [] }, summary: [], exam_questions: [] } } as unknown as TopicLessonPayload,
    style,
  ) as LessonState;

describe("a worked problem is laid out step by step", () => {
  it("in speech", () => {
    const say = stepSpeech(lesson(worked, "speech"));
    assert.match(say, /Let's solve it step by step\. Given: m = 4, q = -9\. Find: Is 4m \+ 2q even\. Step 1: 4m = 4 × 4 = 16\. Step 2: .* Step 3: .* Answer: -2, which is even\./);
    assert.doesNotMatch(say, /Work through this/);
  });
  it("in text, one line each", () => {
    assert.match(stepSpeech(lesson(worked, "text")), /\*\*Given:\*\* m = 4, q = -9\n\n\*\*Find:\*\* .*\n\n\*\*Step 1:\*\* /);
  });
  it("falls back to the one-line example", () => {
    assert.match(stepSpeech(lesson(undefined, "speech")), /Work through this: If m=4/);
  });
});

describe("step pictures", () => {
  const pic = (template: string, title: string) => sceneMathLesson({ template, title, params: {}, steps: ["a"] } as unknown as LessonSceneData, "8", title);
  it("sends every new picture, not only the first of the lesson", () => {
    const live: { lastPanelKey?: string } = {};
    assert.equal(freshPanel(live, "math", pic("compare_two", "Step 4")), true);
    assert.equal(freshPanel(live, "math", pic("process_steps", "Step 5")), true);
    assert.equal(freshPanel(live, "math", pic("process_steps", "Step 5")), false);
    assert.equal(freshPanel(live, "math", pic("process_steps", "Step 6")), true);
  });
});

describe("questions with many right answers", () => {
  const q = "Write one expression using 1, 2, 3, 4 with a minus sign.";
  it("accepts any right expression", () => {
    for (const a of ["1, - 2, - 3, 4", "- 1, - 2, - 3, - 4.", "1 - 2 - 3 + 4", "one minus two minus three plus four", "1 + 2 - 3 + 4"])
      assert.equal(gradeNumeric("1 + 2 - 3 + 4", a, q), "CORRECT", a);
  });
  it("still catches a wrong one, and leaves unclear ones to the LLM", () => {
    assert.equal(gradeNumeric("1 + 2 - 3 + 4", "1 + 2 + 3 + 4", q), "INCORRECT");
    for (const a of ["1 - 2", "1 2 3 4", "no idea"]) assert.equal(gradeNumeric("1 + 2 - 3 + 4", a, q), null, a);
  });
  it("leaves ordinary questions alone", () => {
    for (const x of ["Write an expression for 5 more than x.", "What is 3 + 4?", "Find a number which when added to 5 gives 12."]) assert.equal(isOpenAsk(x), false, x);
  });
});

describe('"Yes" to a question with a second half', () => {
  const s = lesson(undefined, "speech");
  const q = "Is 6x + 4 always even? Why?";
  const a = "Yes, because it has a factor of 2.";
  it("takes the yes and asks only why", () => {
    const out = yesNoFirst(s, "Yes.", q, a);
    assert.ok(out && out !== "WRONG");
    assert.equal(out.say, "That's right. Why?");
    assert.equal(withSaid(out.state!, "it divides by 2", q), "Yes. it divides by 2");
    assert.equal(withSaid(out.state!, "Yes, it divides by 2", q), "Yes, it divides by 2");
    assert.equal(withSaid(out.state!, "it divides by 2", "Another question?"), "it divides by 2");
    const again = yesNoFirst(out.state!, "yes", q, a);
    assert.ok(again && again !== "WRONG");
    assert.equal(again.say, "Now tell me the rest: Why?");
  });
  it("marks the opposite answer wrong", () => {
    assert.equal(yesNoFirst(s, "No", q, a), "WRONG");
    assert.equal(yesNoFirst(s, "yes", "Is 93547 divisible by 9? Show your work.", "9+3+5+4+7=28. 28 is not divisible by 9, so No."), "WRONG");
  });
  it("handles the other ways these are asked", () => {
    const say = (u: string, x: string, e: string) => { const o = yesNoFirst(s, u, x, e); return o && o !== "WRONG" ? o.say : o; };
    assert.equal(say("No", "Is x^2 + 1 always even? Give a counter-example.", "No, if x=2 it is 5."), "That's right. Give a counter-example.");
    assert.equal(say("No", "Is 90 a perfect square? Why or why not?", "No, because it is not."), "That's right. Why not?");
    assert.equal(say("yes", "Is it even, and why?", "Yes, it is."), "That's right. Why?");
    assert.equal(say("yes", "Is 500 a cube? Explain using factors.", "Its factors do not group in threes."), "Okay. Explain using factors.");
    assert.equal(say("yes", "Will locker 16 stay open or closed? Why?", "Open."), null);
    assert.equal(say("yes", "Is 64 a square number?", "Yes."), null);
    assert.equal(say("okay", q, a), null);
    assert.equal(say("Yes, because 2 is a factor", q, a), null);
  });
});

describe("an answer to an earlier step's question", () => {
  const base = lesson(undefined, "speech");
  const st = (question: string, answer: string) => ({ ...base.plan.steps[0], check: { type: "do", question, answer } });
  const s = {
    ...base,
    step: 1,
    plan: { ...base.plan, steps: [st("Write one expression using 1, 2, 3, 4 with a minus sign.", "1 + 2 - 3 + 4"), st("Is x^2 + 1 always even? Give a counter-example.", "No, x = 2 gives 5.")] },
  } as LessonState;
  it("is marked against that question, then the open one is asked again", () => {
    for (const a of ["in want to give ans for expersion 1,2,3,4\n\n1+2-3-4", "I want to give the answer for the expression 1, 2, 3, 4. 1 plus 2 minus 3 minus 4."]) {
      const out = answeredEarlier(s, a)!;
      assert.match(out.say, /^Yes, 1 \+ 2 - 3 - 4 is a right answer to the question in step 1\. It equals -4\. .*Is x\^2 \+ 1 always even\?/, a);
      assert.equal(out.state, s);
    }
    assert.match(answeredEarlier(s, "my answer is 1+2+3+4")!.say, /^Not quite\. Step 1 asked/);
  });
  it("leaves answers to the open question alone", () => {
    for (const a of ["No, because 2 squared plus 1 is 5", "2^2 + 1 = 5", "4 + 1 is 5", "no"]) assert.equal(answeredEarlier(s, a), null, a);
  });
});
