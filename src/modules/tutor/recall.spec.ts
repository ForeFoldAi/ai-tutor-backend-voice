import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecallQuestion } from "./query-rewriter";

describe("recall detection", () => {
  it("catches questions about the conversation", () => {
    for (const q of [
      "What question I asked you before?",
      "What did I ask you earlier?",
      "What were we discussing before?",
      "What was the last thing you said?",
      "What did you tell me just now?",
      "Repeat that.",
      "Repeat step 2",
      "Say that again",
      "What have we covered so far?",
      // Meta forms that omit ask/say/tell — previously missed.
      "What was my last question?",
      "What is my last question?",
      "What did I ask?",
      "What did I just ask?",
      "Can you repeat my last question?",
      "What question did I ask before?",
      "what was my last question",
      "WHAT WAS MY LAST QUESTION???",
      // Screenshot regression: "first" was not a recall reference, so this went to chapter RAG.
      "What is the first question I asked?",
      "What was the first thing I asked you?",
      "What did I ask at the beginning?",
      "So, you do not have access to previous conversation.",
      "Do you remember what I asked?",
      "Don't you remember our conversation?",
    ]) {
      assert.equal(isRecallQuestion(q), true, `should be recall: ${q}`);
    }
  });

  it("leaves textbook questions alone", () => {
    // The costly failure: hijacking a real chapter question and answering it
    // from the transcript instead of the textbook.
    for (const q of [
      "What did Tenali Rama say to the king?",
      "Can you explain me about this chapter?",
      "Who told the king about the seeds before he planted them?",
      "What is wit?",
      "Tell me about wisdom",
      "Why did the courtiers laugh?",
      "Give me an example of a riddle",
      "What happened in the last chapter of the book?",
      "What is photosynthesis?",
      "Who was Akbar?",
      "Explain the Battle of Talikota.",
      "What is a chapter name?",
      "Repeat the chapter concept.",
      "Repeat the Cha concept. What is the Cha Kheri God?",
      "Do you remember the formula for area?",
      "What is the first law of motion?",
      "Who was the first king of Vijayanagara?",
      "Can you tell me the first step?",
      "Can you discuss the first example?",
      "What did we learn at the start?",
      // Screenshot 2026-12-21: a question on how to word the answer.
      "But before that, can we say rakish, rakish every time in the answer?",
    ]) {
      assert.equal(isRecallQuestion(q), false, `should NOT be recall: ${q}`);
    }
  });
});

import { recallFallback } from "./recall.service";

describe("recall fallback (no LLM)", () => {
  it("answers 'first question' from the session log, skipping greetings", () => {
    const log = ["Hello", "What is 10 to the power 3?", "Why is it 1000?", "4 - 2"];
    assert.equal(recallFallback("What is the first question I asked?", [], log), 'Your first question was: "What is 10 to the power 3?"');
    assert.equal(recallFallback("What did I just ask?", [], log), 'You asked: "4 - 2"');
  });
});
