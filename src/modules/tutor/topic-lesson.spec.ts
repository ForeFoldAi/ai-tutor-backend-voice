import assert from "node:assert/strict";
import * as L from "./topic-lesson";
import { AnswerEvaluatorService, gradeNumeric } from "./answer-evaluator.service";
import { describe, it } from "node:test";
import {
  advance,
  afterCheck,
  stepChoice,
  isChapterSummaryRequest,
  isSmallTalk,
  afterExam,
  afterExplainBack,
  afterHook,
  examQuestions,
  factPoint,
  finish,
  hookAgain,
  isBack,
  isDontKnow,
  isTopicRequest,
  jumpToStep,
  parseJumpStep,
  lessonCard,
  lessonCommand,
  lessonIntro,
  looksLikeSideQuestion,
  screenText,
  endsWithQuestion,
  dropClosingQuestion,
  splitClosingQuestion,
  isEmptyReply,
  askAgain,
  fixMisheardNames,
  lessonContextForChat,
  notesExportSpeech,
  openLead,
  stuckLead,
  partAsked,
  goToPart,
  listStepsOutcome,
  openingOutcome,
  advance as advanceStep,
  activeCheck,
  resumePrompt,
  startLesson,
  classReady,
  markWeak,
  stepFigures,
  stepSpeech,
  testAnswers,
  testRecallRequest,
  topicPick,
  toStudent,
  glossHard,
  type LessonState,
  type TopicLessonPayload,
} from "./topic-lesson";

const step = (n: number, extra: Partial<TopicLessonPayload["plan"]> = {}) => ({
  title: `Part title ${n}`,
  pages: [5 + n],
  explain: `Explanation number ${n} about Jamshedpur and iron ore deposits near Sakchi.`,
  example: n === 1 ? "Kanchipuram is famous for silk sarees." : "Sakchi became Jamshedpur near iron ore deposits.",
  connect: "It is like a shop near a main road.",
  figures: n === 1 ? ["7.8", "7.99"] : [],
  key_points: [`Key point ${n}`],
  key_terms: [{ term: "Urbanisation", meaning: "rural to urban shift" }],
  misconception: "Urbanisation is not only tall buildings.",
  check: { type: "recall" as const, question: `Question ${n}?`, answer: `Answer ${n}` },
  reteach: `Simpler explanation ${n}.`,
  ...extra,
});

const payload: TopicLessonPayload = {
  found: true,
  topic_index: 3,
  topic_title: "What Leads to Urbanisation?",
  total_topics: 7,
  next_topic_title: "Cities as Cultural Hubs",
  plan: {
    hook: "Why do some villages become big cities?",
    steps: [step(1), step(2)],
    explain_back: { prompt: "Explain the topic in your own words.", points: ["P1", "P2"] },
    summary: ["S1.", "S2."],
    exam_questions: [
      { marks: 5, question: "Long question?", answer_points: ["a", "b", "c"] },
      { marks: 1, question: "Define urbanisation.", answer_points: ["shift to cities"] },
      { marks: 3, question: "Why did Jamshedpur grow?", answer_points: ["x", "y", "z"] },
      { marks: 3, question: "Fourth?", answer_points: ["q"] },
    ],
  },
  figures: { "7.8": { url: "/img/7.8.png", figure_number: "7.8" } },
};

const begin = (): LessonState => startLesson(payload)!;

describe("topic lesson requests", () => {
  it("recognises numbered, next and title requests", () => {
    for (const t of [
      "Let's start with topic 4.",
      "start topic four",
      "teach me the fourth topic",
      "next topic",
      "Explain What Leads to Urbanisation?",
      "let's do the next topic",
      "Can you teach me cities as cultural hubs",
    ])
      assert.equal(isTopicRequest(t), true, t);
  });
  it("leaves answers and ordinary questions alone", () => {
    for (const t of ["Do you know about Jamshedpur?", "Because of iron ore", "4", "what is urbanisation?", "do it"])
      assert.equal(isTopicRequest(t), false, t);
  });
});

describe("lesson commands", () => {
  it("maps short commands", () => {
    assert.equal(lessonCommand("next please"), "next");
    assert.equal(lessonCommand("skip this"), "next");
    assert.equal(lessonCommand("explain it again"), "repeat");
    assert.equal(lessonCommand("give me an example"), "example");
    assert.equal(lessonCommand("stop the lesson"), "stop");
    assert.equal(lessonCommand("give me a hint"), "hint");
    assert.equal(lessonCommand("Because Sakchi was near iron ore"), null);
    assert.equal(lessonCommand("next to the river"), null);
  });
  it("tells don't-know and side questions from answers", () => {
    assert.equal(isDontKnow("I don't know"), true);
    assert.equal(isDontKnow("um, not sure"), true);
    assert.equal(isDontKnow("Iron ore"), false);
    assert.equal(isDontKnow("It is too hard. I can't do it."), true);
    for (const t of ["I came back. Continue.", "I'm back", "Teacher, I am back now"]) assert.equal(isBack(t), true, t);
    for (const t of ["Go back", "I came back to my answer, it is 9"]) assert.equal(isBack(t), false, t);
    assert.equal(looksLikeSideQuestion("What does BPO mean?"), true);
    assert.equal(looksLikeSideQuestion("what do you mean by megacity"), true);
    for (const ask of [
      "Still I don't understand. Could you please explain in simple words what is cm and where it used and why you are mentioning cm in the topic of n cubic.",
      "I don't understand what is cm", "Please tell me what is a layer", "explain what is a unit cube",
    ])
      assert.equal(looksLikeSideQuestion(ask), true, ask);
    for (const reply of ["Because it was near the coast", "I don't get water there so the plants die", "I can explain it, 4 layers of 16", "still closed"])
      assert.equal(looksLikeSideQuestion(reply), false, reply);
    assert.equal(looksLikeSideQuestion("Is it 1875?"), false);
    assert.equal(looksLikeSideQuestion("Is Gurugram in Haryana?"), true);
  });
});

describe("lesson flow", () => {
  it("opens with the hook, then teaches part 1 with its figure and question", () => {
    const s = begin();
    assert.equal(s.phase, "hook");
    assert.match(lessonIntro(s), /teaching steps[\s\S]*Why do some villages/);
    const out = afterHook(s);
    assert.equal(out.state!.phase, "check");
    assert.match(out.say, /Step 1 of 2: Part title 1\. Explanation number 1/);
    assert.match(out.say, /Figure 7\.8/);
    assert.match(out.say, /For example, Kanchipuram is famous/);
    assert.match(out.say, /Now tell me: Question 1\?$/);
    // Only figures that have an image are shown.
    assert.deepEqual(
      stepFigures(out.state!).map((f) => f.figure_number),
      ["7.8"],
    );
  });

  it("skips an example the explanation already tells", () => {
    const s = { ...afterHook(begin()).state!, step: 1 };
    assert.doesNotMatch(stepSpeech(s), /For example/);
  });

  it("says the example when the step's picture is drawn from its numbers", () => {
    const ex = "Triangle with base 7 cm and height 4 cm has area 1/2 × 7 × 4 = 14 cm².";
    const scene = { template: "triangle_half_rect", steps: ["Draw it."], params: { base: 7, height: 4 } };
    const p = { ...payload, plan: { ...payload.plan, steps: [step(1, { move: "figure_read", example: ex, scene } as never)] } } as TopicLessonPayload;
    const s = { ...afterHook(startLesson(p)!).state!, step: 0 };
    assert.match(stepSpeech(s), /base 7 cm and height 4 cm/);
    const plain = { ...payload, plan: { ...payload.plan, steps: [step(1, { move: "figure_read", example: ex } as never)] } } as TopicLessonPayload;
    assert.doesNotMatch(stepSpeech({ ...afterHook(startLesson(plain)!).state!, step: 0 }), /base 7 cm/);
  });

  it("re-teaches once on a wrong answer, then gives the answer and asks whether to move on", () => {
    let s = afterHook(begin()).state!;
    const first = afterCheck(s, "INCORRECT");
    assert.equal(first.state!.step, 0);
    assert.equal(first.state!.attempts, 1);
    assert.match(first.say, /another way\. Simpler explanation 1\. Now try again: Question 1\?/);
    s = first.state!;
    const second = afterCheck(s, "INCORRECT");
    assert.deepEqual([second.state!.step, second.state!.phase], [0, "ready"]);
    assert.match(second.say, /The answer is: Answer 1\. Remember: Urbanisation is not only/);
    assert.match(second.say, /Shall we move on to step 2, .*or would you like more examples of this step\?$/);
    assert.match(advance(second.state!, "Great.").say, /Step 2 of 2/);
    assert.deepEqual(second.state!.weak, [0]);
    assert.equal(second.state!.asked, 1);
    assert.equal(second.state!.correct, 0);
  });

  it("counts a right first answer and moves to the explain-back after the last part", () => {
    let s = afterHook(begin()).state!;
    s = afterCheck(s, "CORRECT").state!;
    assert.equal(s.correct, 1);
    assert.equal(s.phase, "ready");
    s = advance(s, "Great.").state!;
    const last = advance(afterCheck(s, "CORRECT").state!, "Great.");
    assert.equal(last.state!.phase, "explain_back");
    assert.match(last.say, /whole topic.*Explain the topic in your own words/);
    assert.equal(last.state!.correct, 2);
  });

  it("asks up to five class questions, shortest first, then finishes with summary and next topic", () => {
    let s: LessonState = { ...begin(), phase: "explain_back", step: 1 };
    const eb = afterExplainBack(s, ["P2"], 1);
    assert.match(eb.say, /1 of the 2 main ideas\. You also need: P2.*Question 1, for 1 mark: Define urbanisation\./);
    s = eb.state!;
    assert.deepEqual(
      examQuestions(s).map((q) => q.marks),
      [1, 3, 3, 5],
    );
    s = afterExam(s, [], 1).state!;
    assert.equal(s.exam, 1);
    s = afterExam(s, ["y", "z"], 1).state!;
    s = afterExam(s, [], 1).state!;
    const end = afterExam(s, [], 1);
    assert.equal(end.completed, true);
    // 3 of 4 is under four in five: one idea to practise, named.
    assert.match(end.say, /You answered 3 of 4 class questions well\. Practise this idea before class: /);
    assert.equal(end.state!.phase, "done");
    assert.match(end.say, /Here is the whole topic in short: S1\. S2\./);
    assert.match(end.say, /Say "next topic" when ready/);
  });

  it("revises weak parts in the final summary", () => {
    const s: LessonState = { ...begin(), phase: "exam", exam: 3, weak: [1] };
    const end = afterExam(s, [], 1);
    assert.match(end.say, /what was tricky: Key point 2/);
  });

  it("skipping gives the answer and continues", () => {
    const s = afterHook(begin()).state!;
    const out = advance(s, "Okay. The answer is: Answer 1.");
    assert.equal(out.state!.step, 1);
    assert.match(out.say, /^Okay\. The answer is: Answer 1\. Step 2 of 2/);
  });

  it("returns to the lesson question after a side question", () => {
    const s = afterHook(begin()).state!;
    assert.equal(resumePrompt(s), "Now, back to our lesson question: Question 1?");
  });

  it("puts notes and progress on the card", () => {
    const s = afterHook(begin()).state!;
    const card = lessonCard(s);
    assert.equal(card.step, 1);
    assert.equal(card.totalSteps, 2);
    assert.deepEqual(card.keyPoints, ["Key point 1"]);
    assert.equal(card.question, "Question 1?");
    assert.equal(card.topicTitle, "What Leads to Urbanisation?");
  });

  it("shows only the opening question before part 1", () => {
    const card = lessonCard(begin());
    assert.equal(card.phase, "hook");
    assert.equal(card.title, "Getting started");
    assert.deepEqual(card.keyPoints, []);
    assert.equal(card.question, "Why do some villages become big cities?");
  });

  it("refuses an empty plan", () => {
    assert.equal(startLesson({ ...payload, plan: { ...payload.plan!, steps: [] } }), null);
    assert.equal(startLesson({ ...payload, found: false }), null);
  });
});

import { pointCovered } from "./answer-evaluator.service";
describe("offline point grading", () => {
  it("credits a point stated in other words", () => {
    assert.equal(pointCovered("Sakchi was chosen for Asia's first steel plant due to proximity to iron ore.", "Sakchi had iron ore, so Tata set up a steel plant"), true);
    assert.equal(pointCovered("Mumbai: BSE established in 1875 made it the financial capital.", "Mumbai has BSE and films"), false);
    assert.equal(pointCovered("Population shift from rural to urban areas.", "Shift of people from rural to urban areas"), true);
    assert.equal(pointCovered("Tata family developed it into a township with modern facilities.", "Sakchi had iron ore, so Tata set up a steel plant"), false);
  });
});

describe("written lesson (text chat)", () => {
  const text = (): LessonState => startLesson(payload, "text")!;
  it("formats a part with heading, notes, terms and the question", () => {
    const out = afterHook(text());
    assert.match(out.say, /^Okay, let's find out\.\n\n### Step 1 of 2: Part title 1\nExplanation number 1/);
    assert.match(out.say, /\*See Figure 7\.8 below\.\*/);
    assert.match(out.say, /\*\*Write in your notes:\*\*\n- Key point 1/);
    assert.match(out.say, /\*\*Word to know:\*\* \*\*Urbanisation\*\*: rural to urban shift/);
    assert.match(out.say, /Urbanisation is not only/);
    assert.doesNotMatch(out.say, /Everyday link/);
    assert.match(out.say, /\*\*Your turn:\*\* Question 1\?$/);
  });
  it("lists missed exam points and ends with a summary", () => {
    const s: LessonState = { ...text(), phase: "exam", exam: 3 };
    const end = afterExam(s, ["x", "z"], 1);
    assert.match(end.say, /complete, add: \n- x\n- z/);
    assert.match(end.say, /### Topic summary\n- S1\.\n- S2\./);
    assert.match(end.say, /Type \*\*next topic\*\*/);
  });
  it("keeps the spoken style by default", () => {
    assert.equal(begin().style, "speech");
    assert.doesNotMatch(afterHook(begin()).say, /\n|\*\*/);
  });
});

describe("test practice feedback", () => {
  const atExam = (): LessonState => ({ ...begin(), phase: "exam", exam: 0, attempts: 0 });

  it("says a wrong test answer is wrong and gives one more try", () => {
    const first = afterExam(atExam(), ["shift to cities"], 0);
    assert.match(first.say, /^Not quite\. That's not the answer\. .*Try once more: Define urbanisation\./);
    assert.equal(first.state!.exam, 0);
    const second = afterExam(first.state!, ["shift to cities"], 0);
    assert.match(second.say, /^That's still not it\. A full answer says: shift to cities\. Question 2, for 3 marks:/);
    assert.equal(second.state!.exam, 1);
    assert.equal(second.state!.asked, 1);
    assert.equal(second.state!.correct, 0);
  });

  it("gives the answer at once on a skip, and scores half marks or more as right", () => {
    const skipped = afterExam(atExam(), ["shift to cities"], 0, { reveal: true });
    assert.match(skipped.say, /^Okay\. A full answer says: shift to cities\./);
    const s = afterExam(skipped.state!, ["z"], 2).state!;
    assert.equal(s.asked, 2);
    assert.equal(s.correct, 1);
  });

  it("speaks each point as its own sentence", () => {
    const out = afterExam({ ...atExam(), exam: 1 }, ["x", "y."], 0, { reveal: true });
    assert.match(out.say, /A full answer says: x\. y\. Question 3/);
  });
});

describe("marking notes become facts", () => {
  it("drops 'Mentions' / 'Explains that' from points", () => {
    assert.equal(factPoint("Mentions the 'paradox of plenty' or 'resource curse'."), "The 'paradox of plenty' or 'resource curse'.");
    assert.equal(factPoint("Explains that lack of industry prevents value addition."), "Lack of industry prevents value addition.");
    assert.equal(factPoint("States that India invests in industries."), "India invests in industries.");
    assert.equal(factPoint("Natural resource curse"), "Natural resource curse");
    const s = startLesson({
      ...payload,
      plan: { ...payload.plan!, explain_back: { prompt: "Explain.", points: ["Notes that governance matters."] } },
    })!;
    assert.deepEqual(s.plan.explain_back.points, ["Governance matters."]);
  });
});

describe("after the topic: test questions on request", () => {
  it("recognises requests about the test", () => {
    assert.equal(testRecallRequest("Can you tell me the answers of 3 questions?"), "all");
    assert.equal(testRecallRequest("I mean first question.."), 0);
    assert.equal(testRecallRequest("Master question."), "all");
    assert.equal(testRecallRequest("I need a question and an answer"), "all");
    assert.equal(testRecallRequest("what was question 2"), 1);
    assert.equal(testRecallRequest("tell me the answer to the third question"), 2);
    assert.equal(testRecallRequest("next topic"), null);
    assert.equal(testRecallRequest("quiz me"), null);
    assert.equal(testRecallRequest("what is the answer to why cities grow"), null);
  });

  it("repeats the questions with their answers and offers the next topic", () => {
    const done = finish({ ...begin(), phase: "exam", exam: 3 }).state!;
    const all = testAnswers(done, "all");
    assert.match(all.say, /Question 1, for 1 mark: Define urbanisation\. Answer: shift to cities\. Question 2, for 3 marks: Why did Jamshedpur grow\? Answer: x\. y\. z\./);
    assert.match(all.say, /say "next topic" to start Cities as Cultural Hubs|Say "next topic" when ready/);
    const one = testAnswers(done, 1);
    assert.match(one.say, /^Sure, here is question 2 with its answer\. Question 2, for 3 marks/);
    assert.doesNotMatch(one.say, /Define urbanisation/);
  });
});

describe("student did not follow", () => {
  it("treats 'I didn't get what you said' as asking again, not as an answer", () => {
    for (const u of [
      "I didn't get what you have said.",
      "I didn't understand",
      "i didn't understood",
      "i dont get u",
      "not understood",
      "I still don't understand",
      "I'm confused",
      "pardon?",
      "what did you say",
      "Sorry, I didn't catch that",
      "can you repeat the question",
    ])
      assert.equal(lessonCommand(u), "repeat", u);
    assert.equal(lessonCommand("I didn't get any petrol"), null);
  });

  it("asks the opening question again instead of praising", () => {
    const out = hookAgain(begin());
    assert.equal(out.state!.phase, "hook");
    assert.match(out.say, /^No problem, let me ask again\. Why do some villages become big cities\? .*say "skip"/);
    assert.doesNotMatch(out.say, /Good thinking/);
  });
});

describe("examples are not doubled", () => {
  const withText = (explain: string, example: string): LessonState => ({
    ...begin(),
    phase: "check",
    plan: { ...begin().plan, steps: [step(1, { explain, example, connect: "" } as never), step(2)] },
  });

  it("skips a textbook example the explanation already gives in other words", () => {
    const s = withText(
      "Restoration means returning to a healthy state, like a cut healing or a forest recovering after a wildfire.",
      "A cut on your skin normally heals, and a forest recovers after a wildfire.",
    );
    assert.doesNotMatch(stepSpeech(s), /cut on your skin/);
    assert.doesNotMatch(stepSpeech({ ...s, style: "text" }), /Example from your textbook/);
  });

  it("says 'Another example' when the explanation already has a 'For example'", () => {
    const s = withText(
      "Regeneration creates new life. For example, planting original trees restores food for birds.",
      "A cut on your skin normally heals.",
    );
    const say = stepSpeech(s);
    assert.match(say, /Another example from your textbook: A cut on your skin normally heals\./);
    assert.equal(say.match(/For example/g)?.length, 1);
  });
});

describe("picking a topic from the list", () => {
  const asked = "6. Responsible and Wise Use of Natural Resources: Stewardship. Which topic would you like to learn first?";
  it("reads a bare number or ordinal after the tutor asked which topic", () => {
    assert.equal(topicPick("3", asked), "start topic 3");
    assert.equal(topicPick("3.", asked), "start topic 3");
    assert.equal(topicPick("the third one", asked), "start topic 3");
    assert.equal(topicPick("Number two please", asked), "start topic 2");
    assert.equal(topicPick("3rd", asked), "start topic 3");
    assert.equal(topicPick("first", "Which topic should we start with?"), "start topic 1");
  });
  it("ignores numbers when the tutor did not ask for a topic", () => {
    assert.equal(topicPick("3", "What is 1 + 2?"), null);
    assert.equal(topicPick("3 resources are renewable", asked), null);
  });
});

describe("lesson text speaks to the student", () => {
  it("turns teacher notes about students into advice", () => {
    assert.equal(
      toStudent("Students often think restoration and regeneration are the same; restoration fixes damage, while regeneration creates new life."),
      "Don't think restoration and regeneration are the same. In fact, restoration fixes damage, while regeneration creates new life.",
    );
    assert.equal(toStudent("Students may confuse renewable with unlimited."), "Don't confuse renewable with unlimited.");
    assert.equal(toStudent("Don't mix them up."), "Don't mix them up.");
    assert.equal(toStudent(""), "");
  });
});

describe("hard words get a plain meaning", () => {
  it("adds the meaning once, in brackets for text and spoken for voice", () => {
    const text = { ...begin(), style: "text" as const };
    assert.equal(
      glossHard("Most of India has abundant sunshine. Abundant rain too.", text),
      "Most of India has abundant (plenty of) sunshine. Abundant rain too.",
    );
    assert.equal(glossHard("Soil replenishes naturally.", begin()), "Soil replenishes, meaning fills up again, naturally.");
    assert.equal(glossHard("Forests deplete.", begin()), "Forests deplete, meaning uses up.");
  });
  it("skips words a key term or the sentence already explains", () => {
    const text = { ...begin(), style: "text" as const };
    assert.equal(glossHard("An ecosystem is a community.", text, ["Ecosystem"]), "An ecosystem is a community.");
    assert.equal(glossHard("An ecosystem (a community) works.", text), "An ecosystem (a community) works.");
    assert.equal(glossHard("Plain words only.", text), "Plain words only.");
    assert.equal(
      glossHard("If we cut trees too fast, we deplete them. Deplete means use up completely.", text),
      "If we cut trees too fast, we deplete them. Deplete means use up completely.",
    );
  });
});

describe("tutor review fixes", () => {
  it("matches the opener to the student's reply to the hook", () => {
    assert.equal(openLead("no"), "No problem, let's imagine it together.");
    assert.equal(openLead("nope, never"), "No problem, let's imagine it together.");
    assert.equal(openLead("yes I did"), "Nice, so you've seen it yourself. Let's look closer.");
    assert.equal(openLead("it would tear into pieces"), "Interesting thought. Let's check it.");
    assert.equal(openLead("ok"), "Okay, let's find out.");
    assert.doesNotMatch(afterHook(begin(), openLead("no")).say, /Good thinking/);
  });

  it("shows no Idea counter in the step heading, card or intro", () => {
    const s = { ...begin(), phase: "check" as const };
    assert.doesNotMatch(stepSpeech(s), /Idea \d+ of/);
    assert.doesNotMatch(lessonIntro(begin()), /big idea/);
    assert.equal((lessonCard(s) as Record<string, unknown>).ideaIndex, undefined);
  });

  it("names a multi-panel figure once and shows every panel", () => {
    const p: TopicLessonPayload = {
      ...payload,
      plan: { ...payload.plan, steps: [step(1, { figures: ["7.8", "7.8(2)"] }), step(2)] },
      figures: {
        "7.8": { url: "/img/7.8.png", figure_number: "7.8" },
        "7.8(2)": { url: "/img/7.8_p2.png", figure_number: "7.8" },
      },
    };
    const s = { ...startLesson(p, "text")!, phase: "check" as const };
    assert.match(stepSpeech(s), /See Figure 7\.8 below/);
    assert.doesNotMatch(stepSpeech(s), /7\.8\(2\)/);
    assert.equal(stepFigures(s).length, 2);
  });

  it("does not promise a sort widget that does not exist", () => {
    const p = { ...payload, plan: { ...payload.plan, steps: [step(1, { move: "sort" }), step(2)] } };
    const s = { ...startLesson(p, "text")!, phase: "check" as const };
    assert.doesNotMatch(stepSpeech(s), /Sort or match/);
  });

  it("echoes a short partly-right answer", () => {
    const s = { ...begin(), phase: "check" as const };
    const out = afterCheck(s, "PARTIALLY_CORRECT", "tricks of maps");
    assert.match(out.say, /right track with "tricks of maps"\. To make it complete: Answer 1\./);
    const long = afterCheck(s, "PARTIALLY_CORRECT", "one two three four five six seven eight nine ten eleven");
    assert.match(long.say, /Good, you have the main idea/);
  });

  it("asks the easier question after a wrong first try, and grades against it", () => {
    const easier = { question: "Who draws maps?", answer: "A cartographer" };
    const p = {
      ...payload,
      plan: {
        ...payload.plan,
        steps: [step(1, { check: { type: "understand", question: "Why do maps disagree?", answer: "Each keeps different things true", easier } }), step(2)],
      },
    };
    const s = { ...startLesson(p, "text")!, phase: "check" as const };
    const wrong = afterCheck(s, "INCORRECT");
    assert.match(wrong.say, /Let's try an easier one:.*Who draws maps\?/s);
    assert.deepEqual(activeCheck(wrong.state), easier);
    const final = afterCheck(wrong.state, "INCORRECT");
    assert.match(final.say, /The answer is: A cartographer\./);
  });

  it("asks the same question again when there is no easier one", () => {
    const s = { ...begin(), phase: "check" as const };
    assert.match(afterCheck(s, "INCORRECT").say, /try again:.*Question 1\?/is);
  });
});

it("reads how students text the next-step choice", () => {
  const says: [string, string[]][] = [
    ["next", ["next", "nxt", "k nxt", "ok", "okkk", "kk", "s", "yesss", "ya", "yes pls", "next step", "nxt stp plz", "lets go to next step", "move on", "mov to next", "continue", "got it", "understood", "i undrstood", "ok i understood this well now move to the next step please", "no need", "no more examples", "enough examples, next", "i dont need more examples", "no thanks", "skip", "done sir", "what next?", "👍"]],
    ["more", ["more", "1 more", "one more plz", "more examples", "more exmples pls", "need more egs", "i want one more example", "can u give me another example?", "gimme 2 more exampls", "example", "yes more", "next example", "anothr one", "some more examples of square numbers", "didnt understand, give more examples", "practice more"]],
    ["repeat", ["explain again", "expln agn", "i didnt understand", "not clear", "didnt get it", "once more", "repeat", "confused", "no i dont understand"]],
    ["stop", ["stop", "stop the lesson", "pause"]],
    ["unclear", ["no", "nope", "wait", "not yet", "hmm"]],
  ];
  for (const [want, msgs] of says) for (const m of msgs) assert.equal(stepChoice(m), want, m);
  for (const m of ["why is 4 a square number?", "what is an example of erosion?", "next topic", "nxt topic", "start topic 3", "go to step 3", "list steps", "summarize the chapter", "photosynthesis", "i have a doubt in this", "Leaves make food"])
    assert.equal(stepChoice(m), null, m);
});

it("knows small talk from questions and answers", () => {
  for (const m of ["can you hear me?", "can u hear me", "hello", "hi sir", "hiii", "are you there?", "how are you?", "who are you", "what's your name?", "thx", "thank you so much", "tell me a joke", "i'm bored", "good morning teacher", "am i audible"])
    assert.equal(isSmallTalk(m), true, m);
  for (const m of ["what is urbanisation?", "how are you able to find the area?", "hello world is a program", "can you hear sound in space?", "start topic 2", "yes", "Leaves", "who made the constitution?", "tell me the story of Birsa Munda"])
    assert.equal(isSmallTalk(m), false, m);
  assert.equal(lessonCommand("bye"), "stop");
});

it("knows a question about the whole chapter", () => {
  for (const m of ["Can you summarize the chapters topics present under this chapter?", "summarize this chapter", "sumarize the chaptr plz", "give me a summary of all topics", "chapter summary pls", "what is this chapter about?", "explain the whole chapter"])
    assert.equal(isChapterSummaryRequest(m), true, m);
  for (const m of ["summarize topic 2", "summarize", "what is urbanisation?", "start topic 4", "explain square numbers", "in short, cities grew"])
    assert.equal(isChapterSummaryRequest(m), false, m);
});

describe("asking for a step again (voice call 2026-12-22)", () => {
  const at = (n: number): LessonState => ({ ...begin(), phase: "check" as const, step: n });

  it("understands how students say it", () => {
    for (const t of ["Can you explain me the step one?", "Can you repeat the step one again?", "repeat step 1", "explain the first step", "step one again", "go to step 1"])
      assert.equal(parseJumpStep(t), 0, t);
    for (const t of ["repeat the step", "explain this step again", "Can you explain the step one more time?"]) {
      assert.equal(parseJumpStep(t), null, t);
      assert.equal(lessonCommand(t), "repeat", t);
    }
    for (const t of ["Explain photosynthesis", "what is step one of digestion?", "show me an example", "tell me the answer"])
      assert.equal(parseJumpStep(t), null, t);
  });

  it("teaches the same step again and keeps the score", () => {
    const s = { ...at(0), attempts: 1, asked: 1 };
    const out = jumpToStep(s, 0);
    assert.match(out.say, /^Sure, let's go over step 1 again\./);
    assert.deepEqual([out.state!.attempts, out.state!.asked], [1, 1]);
    assert.match(jumpToStep(at(1), 0).say, /^Sure, let's go back to step 1\./);
  });

  it("recognises a student who is stuck, and does not call it an interesting thought", () => {
    for (const m of ["i cant say that", "I can't say that.", "I can\u2019t answer this", "i cannot explain it", "cant say", "i cant tell", "I am not able to answer", "this is hard", "difficult for me", "its too hard sir", "I give up", "i'm stuck", "help me", "Sorry, I can't say."])
      assert.equal(isDontKnow(m), true, m);
    for (const m of ["I can't say, maybe 5", "it is very hard", "hard", "you can't do that with water", "I can't tell a lie", "the metal is hard", "it would tear into pieces", "plants can't make food", "We cannot say all squares are cubes"])
      assert.equal(isDontKnow(m), false, m);
    assert.match(afterHook(begin(), stuckLead(begin())).say, /^That's okay! You don't need to know the answer yet\. Let's understand it together\./);
    const s = begin();
    const withExample = (example: string, move: string) => ({ ...s, plan: { ...s.plan, steps: s.plan.steps.map((x) => ({ ...x, board: undefined, worked: undefined, clear: true, explain: "Plants make food.", example, move })) } }) as LessonState;
    assert.match(stuckLead(withExample("A mango leaf makes sugar.", "explain")), /I'll show you one example\.$/);
    assert.doesNotMatch(stuckLead(withExample("", "explain")), /example/);
    assert.doesNotMatch(stuckLead(withExample("A mango leaf makes sugar.", "ask_first")), /example/);
  });

  it("'I don't know' is not called wrong", () => {
    assert.equal(isDontKnow("I don't know how it will be calculated."), true);
    assert.match(afterCheck(at(0), "INCORRECT").say, /^No problem\. Let me explain/);
    assert.match(afterCheck(at(0), "INCORRECT", "seven").say, /^Not quite\./);
  });
});

describe("a question during the practice test (Cherry Tree, 2026-12-21)", () => {
  const third =
    "Hello, hold on. I said Rakesh only. In the second question you said Rakesh, Rakesh every time. Is it good to say Rakesh every time or can we refer Rakesh as he?";
  const cherry = (): LessonState => {
    const s = begin();
    return {
      ...s,
      phase: "exam",
      exam: 1,
      plan: {
        ...s.plan,
        exam_questions: [
          { marks: 3, question: "How did it start?", answer_points: ["One day Rakesh kept one seed."] },
          { marks: 5, question: "What challenges did the tree face?", answer_points: ["A goat ate all its leaves."] },
        ],
      },
    };
  };

  it("sees the question behind an opener, but not in an answer or a guess", () => {
    assert.equal(looksLikeSideQuestion("But before that, can we say rakish, rakish every time in the answer?"), true);
    assert.equal(looksLikeSideQuestion("Is it good to say Rakesh every time?"), true);
    assert.equal(endsWithQuestion(third), true);
    for (const a of ["Hmm, is it 1875?", "So the goat ate its leaves", "Yeah, the tree grew back", "A goat ate it. Is that right?"]) {
      assert.equal(looksLikeSideQuestion(a), false, a);
      assert.equal(endsWithQuestion(a), false, a);
    }
  });

  it("does not grade a question or remark as an answer, but a right point still counts", async () => {
    const grader = (raw: string) => new AnswerEvaluatorService({ complete: async () => raw } as never);
    const pts = ["A goat ate all its leaves."];
    assert.equal((await grader('{"attempt":false,"covered":[]}').gradePoints("Q", pts, "Yeah, I'm saying Rakesh only.")).notAnswer, true);
    assert.equal((await grader('{"attempt":true,"covered":[]}').gradePoints("Q", pts, "It was hot")).notAnswer, false);
    assert.equal((await grader('{"attempt":false,"covered":[1]}').gradePoints("Q", pts, "A goat ate it. Can I add more?")).notAnswer, false);
    // Grader down: the wording alone still protects the student.
    const down = new AnswerEvaluatorService({ complete: async () => { throw new Error("429"); } } as never);
    assert.equal((await down.gradePoints("Q", pts, third)).notAnswer, true);
  });

  it("repairs a misheard story name only", () => {
    assert.equal(fixMisheardNames("Yeah, I'm saying rakish only.", cherry()), "Yeah, I'm saying Rakesh only.");
    assert.equal(fixMisheardNames("The leaves were eaten in winter", cherry()), "The leaves were eaten in winter");
  });

  it("gives the chat the finished questions without the open one's answer", () => {
    const ctx = lessonContextForChat(cherry());
    assert.match(ctx, /Rakesh kept one seed/);
    assert.doesNotMatch(ctx, /goat ate/);
  });

  it("reads facts without exercises or double full stops", () => {
    const s = cherry();
    s.plan.content_checklist = [
      { id: "c1", kind: "case", text: "Rakesh is six.", required: true },
      { id: "c2", kind: "activity", text: "Arrange 10 events of the story in correct order.", required: true },
    ];
    const say = notesExportSpeech(s);
    assert.match(say, /Must-know facts: Rakesh is six\.$/);
  });
});

describe("one question per turn after a side question (Harvest Hymn, 2026-12-21)", () => {
  it("drops the chat's own closing question", () => {
    assert.equal(
      dropClosingQuestion("You need \"thou\" to understand who the farmers are praising. Ready to try one word?"),
      "You need \"thou\" to understand who the farmers are praising.",
    );
    assert.equal(dropClosingQuestion("It is an old word. Can you guess what \"thou\" means? Just guess!"), "It is an old word.");
    assert.equal(dropClosingQuestion("It is old.\n\n**Want to try one?** 😊"), "It is old.");
    assert.equal(dropClosingQuestion("It is old. Ready? Shall we start?"), "It is old.");
  });
  it("keeps statements, mid-answer and quoted questions, and clarifications", () => {
    for (const t of [
      "Why learn them? Because they unlock the poem.",
      "The poet asks, \"Who art thou?\"",
      "I didn't catch that. Did you mean the word hymn?",
      "Which word?",
      "",
    ])
      assert.equal(dropClosingQuestion(t), t);
    assert.deepEqual(splitClosingQuestion("Which word?"), { body: "", closing: "Which word?" });
  });
  it("asks again on a bare yes, unless the question is a yes/no one", () => {
    const q = "What does the archaic word 'thou' mean?";
    assert.equal(isEmptyReply("Yes.", q), true);
    assert.equal(isEmptyReply("okay", q), true);
    assert.equal(isEmptyReply("You", q), false);
    assert.equal(isEmptyReply("Yes", "Is 64 a square number?"), false);
    assert.equal(isEmptyReply("No", "A locker is toggled twice. Does it stay open?"), false);
    const s = afterHook(begin()).state!;
    const out = askAgain(s);
    assert.equal(out.state, s);
    assert.match(out.say, /^Okay, here is the question: Question 1\?$/);
  });
});

describe("clear steps and unchecked answers", () => {
  const base = payload.plan.steps[0];
  const step = { ...base, clear: true, move: "socratic" as const, explain: "Every locker starts closed.", example: "Follow locker 4. Person 2 closes it.",
    key_terms: [{ term: "toggle", meaning: "change open to closed" }], check: { ...base.check, question: "Is locker 4 open, and why?", answer: "Closed, because Person 2 closed it." } };
  const s = { ...startLesson({ ...payload, plan: { ...payload.plan, steps: [step] } })!, phase: "check" as const };

  it("says the new word, the idea, one case, then the question", () => {
    assert.match(
      stepSpeech(s),
      /a new word: toggle\. It means change open to closed\..*Every locker starts closed\..*Let's follow one example\. Follow locker 4\..*Now your turn\. Is locker 4 open, and why\?$/,
    );
  });

  it("does not pass a sentence because it shares a number", () => {
    const q = "What does Person 2 do to the lockers?";
    assert.equal(gradeNumeric("Toggles every 2nd locker.", "Person 2 opens all lockers.", q), null);
    assert.equal(gradeNumeric("The answer is 49.", "49", "What is 7 squared?"), "CORRECT");
    assert.equal(gradeNumeric("49", "48", "What is 7 squared?"), "INCORRECT");
  });

  it("never praises an answer it could not check", async () => {
    const out = afterCheck(s, "UNCERTAIN", "Person 2 opens all lockers");
    assert.match(out.say, /^Let's check it together\. The answer is: Closed, because Person 2 closed it\./);
    assert.equal(out.state!.correct, s.correct);
    const down = new AnswerEvaluatorService({ complete: async () => { throw new Error("429"); } } as never);
    assert.equal(await down.grade("Toggles every 2nd locker.", "toggles every 2nd person", "What does Person 2 do?", { spokenCheck: true }), "UNCERTAIN");
    const clash = new AnswerEvaluatorService({ complete: async () => '{"says":"opens all","conflict":true,"grade":"CORRECT"}' } as never);
    assert.equal(await clash.grade("Toggles every 2nd locker.", "Person 2 opens all lockers", "What does Person 2 do?", { spokenCheck: true }), "INCORRECT");
  });
});

describe("understood, not only finished", () => {
  const again = { explain: "Take a smaller town first.", question: "New question?", answer: "New answer" };

  it("says what was wrong, then teaches another way and asks a new question", () => {
    const s = afterHook(begin()).state!;
    const one = afterCheck(s, "INCORRECT", "tall buildings", { why: "You named what a city looks like, not why it grows." });
    assert.match(one.say, /^Not quite\. You named what a city looks like, not why it grows\. Let me explain it another way\./);
    const two = afterCheck(one.state!, "INCORRECT", "buildings", { why: "", again });
    assert.match(two.say, /Let's try a smaller example together\. Take a smaller town first\. Now this one: New question\?/);
    assert.equal(two.state!.phase, "check");
    assert.deepEqual(activeCheck(two.state!), again);
    // Right on the third try: moves on, and the first question still comes back at the end.
    const three = afterCheck(two.state!, "CORRECT", "New answer");
    assert.equal(three.state!.phase, "ready");
    assert.deepEqual(three.state!.weak, [0]);
    // Wrong again: the answer to the question that was open, never a fourth try.
    const stuck = afterCheck(two.state!, "INCORRECT", "no idea", { again });
    assert.match(stuck.say, /The answer is: New answer\..*come back to this at the end/);
    assert.equal(stuck.state!.phase, "ready");
    // The next step starts with its own question.
    assert.equal(activeCheck(advance(three.state!, "").state!).question, "Question 2?");
  });

  it("asks a weak step again in class practice; a right answer clears it", () => {
    const s: LessonState = { ...begin(), phase: "explain_back", step: 1, weak: [0] };
    const start = afterExplainBack(s, [], 2);
    assert.match(start.say, /First, the ideas that were tricky.*Question 1, for 1 mark: Question 1\?/);
    let now = afterExam(start.state!, [], 1).state!;
    assert.deepEqual(now.weak, []);
    // The list does not move when a weak step is cleared.
    assert.equal(examQuestions(now)[1].question, "Define urbanisation.");
    assert.equal(examQuestions(now).length, 5);
    for (let i = 0; i < 3; i++) now = afterExam(now, [], 1).state!;
    const end = afterExam(now, [], 1);
    assert.match(end.say, /You answered 5 of 5 class questions well\. You are class-ready/);
    assert.equal(classReady(end.state!)!.ready, true);
  });

  it("is never class-ready with a weak or skipped step left", () => {
    let now = afterExplainBack({ ...markWeak(begin()), phase: "explain_back", step: 1 }, [], 2).state!;
    now = afterExam(now, ["Answer 1"], 0, { reveal: true }).state!;
    for (let i = 0; i < 4; i++) now = afterExam(now, [], 1).state!;
    // An answer nobody could mark counts neither way.
    assert.equal(afterExam({ ...now, exam: 0 }, ["x"], 0, { reveal: true, unchecked: true }).state!.practice!.asked, 5);
    const r = classReady(now)!;
    assert.deepEqual([r.ready, r.asked, r.right, r.practise], [false, 5, 4, ["Part title 1"]]);
  });
});

describe("screen board", () => {
  const board = "We count blocks.\n\n**Side 2 cm**\n1. One layer: 2 × 2 = 4\n\n**Rule:** side × side × side";
  const withBoard = { ...payload, plan: { ...payload.plan, steps: [{ ...payload.plan.steps[0], clear: true, board }, payload.plan.steps[1]] } } as TopicLessonPayload;
  it("is shown while the plain words are spoken, and is the text chat's own step", () => {
    const out = afterHook(startLesson(withBoard)!, "Okay, let's start.");
    assert.ok(!out.say.includes("2 × 2"), "speech keeps its own words");
    const shown = screenText(out.state!, out.say)!;
    assert.ok(shown.startsWith("Okay, let's start.") && shown.includes(board) && shown.includes("**Your turn:** Question 1?"), shown);
    assert.ok(!shown.includes("Explanation number 1"), shown);
    const text = afterHook(startLesson(withBoard, "text")!, "");
    assert.ok(text.say.includes(board));
    assert.equal(screenText(out.state!, "Not quite. Try again."), undefined);
    assert.equal(screenText(afterHook(startLesson(payload)!, "").state!, "x"), undefined);
  });
});

describe("cubes lesson on the website, 2027-01-01", () => {
  const step = {
    title: "Building Cubes", pages: [10], move: "explain", figures: [], connect: "", example: "",
    explain: "To make a 2 cm cube, you need two layers. So one layer has 4 blocks. For a 3 cm cube, you need three layers. This gives 27 blocks.",
    key_points: ["Cube sides are equal and meet at 90 degrees."], key_terms: [], misconception: "",
    reteach: "Look at a 2 cm cube. It has two layers. That is 4 blocks in one layer. Total is 8. Now look at a 3 cm cube. There are three layers. 9 plus 9 plus 9 is 27.",
    check: { question: "How many 1 cm cubes make a 4 cm cube, and why is the number 64?", answer: "It takes 64 cubes because each of the 4 layers has 16 cubes.",
      easier: { question: "How many 1 cm cubes are in one layer of a 3 cm cube?", answer: "There are 9 cubes in one layer." } },
  } as any;
  const s = { plan: { steps: [step, step] }, step: 0, attempts: 1, phase: "check", asked: 1, correct: 0, weak: [], style: "text", topics: [], topicIndex: 0 } as any;
  it("the question does not hold its answer", () => assert.equal(L.checkQuestion(step), "How many 1 cm cubes make a 4 cm cube? How do you know?"));
  it("the first question answered late is right", () => {
    assert.ok(L.mainAnswered(s, "64 becos 16 and 16 and 16 and 16"));
    for (const no of ["9", "is it 64?", "not 64", "27"]) assert.ok(!L.mainAnswered(s, no), no);
    assert.ok(!L.mainAnswered({ ...s, attempts: 0 }, "64"));
  });
  it("a hint is about the open question and keeps the answer back", () => {
    assert.match(L.hintFor(s).say, /For a 3 cm cube, you need three layers\./);
  });
  it("understood, next moves on", () => {
    for (const t of ["I understood.. next..", "I understood. Next.", "Yes, next step.", "got it next", "I understand, go to next"]) assert.equal(L.lessonCommand(t), "next", t);
    for (const t of ["I understood", "yes 4", "the next number is 8"]) assert.notEqual(L.lessonCommand(t), "next", t);
  });
  it("explain again is another way, say that again the same words", () => {
    const first = { ...s, attempts: 0, style: undefined };
    assert.match(L.repeatStep(first, "explain again please").say, /^Sure\. Look at a 2 cm cube/);
    assert.match(L.repeatStep(first, "can you say that again").say, /^Sure\. To make a 2 cm cube/);
  });
  it("explain again is laid out", () => {
    const say = L.repeatStep(s).say;
    assert.match(say, /^\*\*Look at a 2 cm cube\.\*\*\n- It has two layers\./);
    assert.match(say, /\n\n\*\*Now look at a 3 cm cube\.\*\*\n- There are three layers\. 9 \+ 9 \+ 9 = 27\./);
    assert.ok(!/\*\*/.test(L.repeatStep({ ...s, style: undefined }).say));
  });
});

describe("named parts of a topic (2027-01-02)", () => {
  const divided = (style: "speech" | "text"): LessonState => {
    const p = {
      ...payload,
      plan: {
        ...payload.plan!,
        hook: "Which lockers stay open?",
        hook_setup: "There are 100 closed lockers.",
        steps: [step(1), step(2), step(3), step(4)],
        parts: [
          { title: "The locker puzzle", key: "t::a", first: 0, count: 2, remember: "Open lockers have an odd count" },
          { title: "What is a square root?", key: "t::b", first: 2, count: 2, remember: "" },
        ],
      },
    } as TopicLessonPayload;
    return startLesson(p, style)!;
  };

  it("opens with the parts, only the first one spread out, and tells the story before asking", () => {
    const say = openingOutcome(divided("text"), null).say;
    assert.match(say, /\*\*Part 1: The locker puzzle\*\*\n- 1\. /);
    assert.match(say, /\*\*Part 2: What is a square root\?\*\* · 2 steps/);
    assert.ok(say.indexOf("There are 100 closed lockers.") < say.indexOf("Which lockers stay open?"));
    const spoken = openingOutcome(divided("speech"), null).say;
    assert.match(spoken, /The parts are: 1\. The locker puzzle\. 2\. What is a square root\./);
    assert.doesNotMatch(spoken, /\*|👉|✅/);
  });

  it("says when a part is done and saves it once; a missed part needs practice", () => {
    let s: LessonState = { ...afterHook(divided("text")).state!, askFirstPending: false };
    let out = afterCheck(s, "CORRECT", "x");
    assert.equal(out.parts, undefined);
    s = { ...advanceStep(out.state!, "").state!, askFirstPending: false };
    out = afterCheck(s, "CORRECT", "x");
    assert.match(out.say, /\*\*Part 1 is done: The locker puzzle\.\*\* Remember: Open lockers have an odd count\./);
    assert.match(out.say, /Shall we start part 2, What is a square root, or/);
    assert.deepEqual(out.parts, [{ key: "t::a", weak: false }]);
    const on = advanceStep(out.state!, "Great.");
    assert.equal(on.parts, undefined); // already saved
    assert.match(on.say, /Part 2: \*\*What is a square root\?\*\*\n\n### Step 3 of 4/);
    const missed = advanceStep({ ...s, weak: [s.step] }, "Okay.");
    assert.deepEqual(missed.parts, [{ key: "t::a", weak: true }]);
    assert.match(missed.say, /practise this part once more/);
  });

  it("goes to a part by number or name, and leaves steps and questions alone", () => {
    const s = divided("text");
    for (const m of ["go to part 2", "part two", "teach me what is a square root", "explain square root", "explain part 2 please"]) assert.equal(partAsked(s, m), 2, m);
    for (const m of ["go to step 2", "what is a square root?", "start topic 2", "part 9", "I can't say that"]) assert.equal(partAsked(s, m), null, m);
    const at = goToPart(s, 2);
    assert.deepEqual([at.state!.step, at.state!.phase], [2, "check"]);
    assert.match(at.say, /^Okay, let's go to part 2\./);
    assert.equal(openingOutcome(s, null, 2).state!.step, 2);
    // Parts jumped over are not reported as done.
    assert.equal(afterCheck({ ...at.state!, askFirstPending: false }, "CORRECT", "x").parts, undefined);
  });

  it("lists every step of every part, and where the student is", () => {
    const s: LessonState = { ...afterHook(divided("text")).state!, step: 2, finished: [0, 1] };
    const say = listStepsOutcome(s).say;
    assert.match(say, /Part 1: The locker puzzle\*\* \(done\)/);
    assert.match(say, /- \*\*3\. .*\(you are here\)/);
    assert.match(say, /- 4\. /);
  });

  it("a lesson without parts reads as before", () => {
    assert.match(openingOutcome(startLesson(payload, "text")!, null).say, /Teaching steps/);
    assert.equal(lessonCard(startLesson(payload)!).part, undefined);
  });
});
