import assert from "node:assert/strict";
import { test } from "node:test";
import { fixArithmeticClaims as f } from "./arithmetic-check";
import { SentenceStream } from "./sentences";

test("wrong sums, powers and products are corrected", () => {
  assert.equal(f("check: $5^2 + 12^2 = 144 + 144 = 169$."), "check: $5^2 + 12^2 = 25 + 144 = 169$.");
  assert.equal(f("3 + 4 = 8"), "3 + 4 = 7");
  assert.equal(f("5² + 12² = 25 + 144 = 170"), "5² + 12² = 25 + 144 = 169");
  assert.equal(f("So **2⁵ = 64** candies."), "So **2⁵ = 32** candies.");
  assert.equal(f("2^5 is 64"), "2^5 is 32");
  assert.equal(f("3 × 3 × 3 = 9"), "3 × 3 × 3 = 27");
});

test("correct or ambiguous working is left alone", () => {
  for (const ok of [
    "$3^2 + 4^2 = 9 + 16 = 25$",
    "12 - 5 = 7",
    "a^2 + b^2 = c^2",
    "x = 5 + 3",
    "Area = 1/2 × 4 × (10 + 6) = 32",
    "$\\frac{1}{2} \\times 4 \\times 16 = 32$",
    "2.5 + 1 = 3.5",
    "1,000 + 200 = 1,200",
    "c^2 = 5^2 + 12^2 = 169",
    "in 2019 - 2020 = 1 year",
  ]) {
    assert.equal(f(ok), ok, ok);
  }
});

test("voice sentences are fixed before they are spoken", () => {
  const s = new SentenceStream(1, 1);
  const out = [
    ...s.push("Let's check: $5^2 + 12^2 = 144 + 144 = 169$. "),
    ...s.push("So it is a right triangle. "),
  ];
  const rest = s.flush();
  const spoken = [...out, rest].join(" ");
  assert.match(spoken, /25 \+ 144 = 169/);
  assert.doesNotMatch(spoken, /144 \+ 144/);
});

test("a result followed by more working is left alone", () => {
  for (const ok of ["45 = 3 × 3 × 5 = 3^2 × 5. 50 = 2 × 5 × 5 = 2 × 5^2.", "2 × 6 = 12^2 is not the same thing", "3 × 4 = 12 + 0"]) {
    assert.equal(f(ok), ok, ok);
  }
  assert.equal(f("3 × 4 = 11."), "3 × 4 = 12.");
});

test("a power after the equals sign is not the result", () => {
  for (const ok of ["5⁰ = 5¹ ÷ 5¹ = 1", "49³ = 7⁶", "2³ = 2¹ × 2² = 2 × 4 = 8", "6³ = 6² × 6¹ = 36 × 6 = 216"]) assert.equal(f(ok), ok, ok);
});
