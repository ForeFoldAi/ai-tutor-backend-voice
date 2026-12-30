import { test } from "node:test";
import assert from "node:assert/strict";
import { arithmeticAnswer, arithmeticQuestionText } from "./arithmetic-question";
import { gradeNumeric } from "./answer-evaluator.service";
import { decideAction, looksLikeAnswer } from "./tutor-orchestrator.service";

test("answer key when the sum sits in the sentence before the question", () => {
  const reply = "Nice, you're ready. Let's try adding 4 plus 5 plus 6. What do you get?";
  assert.equal(arithmeticAnswer(reply), "15");
  assert.equal(
    arithmeticQuestionText(reply, "What do you get?"),
    "Let's try adding 4 plus 5 plus 6. What do you get?",
  );
});

test("answer key for spoken and symbolic sums", () => {
  assert.equal(arithmeticAnswer("Let's try one more. What do you get if you add 7 plus 8 plus 9?"), "24");
  assert.equal(arithmeticAnswer("You're on track. Add 4, 5, and 6 together. What's your total?"), "15");
  assert.equal(arithmeticAnswer("What is 4 + 5 + 6?"), "15");
  assert.equal(arithmeticAnswer("What is 12 times 3?"), "36");
  assert.equal(arithmeticAnswer("What is 20 minus 7?"), "13");
  assert.equal(arithmeticAnswer("What is 2 + 3 × 4?"), "14");
  assert.equal(arithmeticAnswer("Subtract 4 from 10. What is left?"), "6");
});

test("no key for worked statements, non-arithmetic or fractional results", () => {
  assert.equal(arithmeticAnswer("So 4 + 5 = 9. Does that make sense?"), "");
  assert.equal(arithmeticAnswer("Chapter 3 has 4 parts. Which part do you like?"), "");
  assert.equal(arithmeticAnswer("What is 7 divided by 2?"), "");
  assert.equal(arithmeticAnswer("Let's add 4 plus 5."), "");
});

test("the student's number is graded, not the operands read back", () => {
  const q = "Let's try adding 4 plus 5 plus 6. What do you get?";
  assert.equal(gradeNumeric("15", "14. We get 14 when we add 4 + 5 + 6.", q), "INCORRECT");
  assert.equal(gradeNumeric("15", "15 because 4 + 5 + 6", q), "CORRECT");
  assert.equal(gradeNumeric("15", "4 plus 5 is 9 and 9 plus 6 is 15", q), "CORRECT");
  assert.equal(gradeNumeric("15", "15, not 14", q), "CORRECT");
  assert.equal(gradeNumeric("15", "fifteen", q), "CORRECT");
  assert.equal(gradeNumeric("15", "6", q), "INCORRECT");
});

test("a long stated answer is graded, not sent to chat", () => {
  assert.equal(looksLikeAnswer("14. We get 14 when we add 4 + 5 + 6."), true);
  assert.equal(looksLikeAnswer("I got fifteen when I added them"), true);
  assert.equal(looksLikeAnswer("What do you get when you add them?"), false);
  assert.equal(
    decideAction({ utterance: "14. We get 14 when we add 4 + 5 + 6.", awaitingAnswer: true, turnsSinceCheck: 0 }),
    "EVALUATE",
  );
});

test("never reads part of a bigger expression as a plain sum", () => {
  assert.equal(arithmeticAnswer("What is 2 + 3^2?"), "");
  assert.equal(arithmeticAnswer("What is 2 + 3²?"), "");
  assert.equal(arithmeticAnswer("What is (2 + 3) × 4?"), "");
  assert.equal(arithmeticAnswer("What is √4 + 5?"), "");
  assert.equal(arithmeticAnswer("What is 50% + 10?"), "");
});

test("a number read back from the question is not a wrong numeric claim (live voice test 2026-12-21)", () => {
  const q = "Why does locker 6 end up closed?";
  assert.equal(gradeNumeric("It has 4 factors (even number)", "Because 6 has an even number of factors.", q), null);
  // A sentence is judged by its words, right or wrong: sharing its number once passed a wrong answer.
  assert.equal(gradeNumeric("It has 4 factors (even number)", "It has 4 factors.", q), null);
  assert.equal(gradeNumeric("4", "It has 4 factors.", "How many factors does 6 have?"), "CORRECT");
  assert.equal(gradeNumeric("4", "It has 3 factors.", "How many factors does 6 have?"), "INCORRECT");
  assert.equal(gradeNumeric("6", "3", "What is 3 + 3?"), "INCORRECT");
});
