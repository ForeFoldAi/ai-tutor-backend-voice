import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { gradeExact } from "./exact-answer";
import { gradeNumeric } from "./answer-evaluator.service";

describe("exact grading beyond whole numbers", () => {
  it("compares fractions, decimals and mixed numbers by value", () => {
    assert.equal(gradeExact("1.25", "5/4"), "CORRECT");
    assert.equal(gradeExact("1.25", "one and a quarter"), "CORRECT");
    assert.equal(gradeExact("1.25", "1 1/4"), "CORRECT");
    assert.equal(gradeExact("3/4", "three fourths"), "CORRECT");
    assert.equal(gradeExact("3/4", "0.75"), "CORRECT");
    assert.equal(gradeExact("3/4", "2/3"), "INCORRECT");
    assert.equal(gradeExact("1/3", "0.33"), "CORRECT");
  });
  it("reads solutions and algebra", () => {
    assert.equal(gradeExact("x = 4", "x equals 4"), "CORRECT");
    assert.equal(gradeExact("x = 4", "5"), "INCORRECT");
    assert.equal(gradeExact("2x + 3", "3 plus 2x"), "CORRECT");
    assert.equal(gradeExact("a^2 + 2ab + b^2", "b^2 + 2ab + a^2"), "CORRECT");
    assert.equal(gradeExact("a^2 + 2ab + b^2", "a squared plus b squared"), "INCORRECT");
  });
  it("handles negatives and leaves unreadable replies alone", () => {
    assert.equal(gradeNumeric("-3", "minus 3"), "CORRECT");
    assert.equal(gradeExact("3/4", "I don't know"), null);
    assert.equal(gradeExact("x = -2 or x = 2", "2"), null);
    assert.equal(gradeExact("photosynthesis", "sunlight"), null);
  });
});

describe("power answers (screenshot: 10^4 ÷ 10^2)", () => {
  const q = "What is 10 to the power 4 ÷ 10 to the power 2?";
  it("accepts the value said as a power", () => {
    assert.equal(gradeNumeric("100", "10 to the power 2", q), "CORRECT");
    assert.equal(gradeNumeric("100", "It's 10^2.", q), "CORRECT");
    assert.equal(gradeNumeric("100", "100", q), "CORRECT");
  });
  it("gives half credit for the right exponent by the right method", () => {
    assert.equal(gradeNumeric("100", "4 - 2. 2", q), "PARTIALLY_CORRECT");
    assert.equal(gradeNumeric("100", "4 minus 2", q), "PARTIALLY_CORRECT");
  });
  it("still marks wrong answers wrong", () => {
    assert.equal(gradeNumeric("100", "6", q), "INCORRECT");
    assert.equal(gradeNumeric("100", "10 to the power 6", q), "INCORRECT");
    assert.equal(gradeNumeric("16", "2 to the 4 is 15"), "INCORRECT");
    // Single power: saying just the exponent back is not partial credit.
    assert.equal(gradeNumeric("8", "3", "What is 2 to the power 3?"), "INCORRECT");
  });
});
