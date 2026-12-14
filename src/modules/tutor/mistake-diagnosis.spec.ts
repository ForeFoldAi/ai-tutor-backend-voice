import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { diagnoseMistake as d } from "./mistake-diagnosis";

const sum = "Let's try adding 4 plus 5 plus 6. What do you get?";
describe("mistake diagnosis", () => {
  it("names the slip without giving the answer", () => {
    assert.match(d(sum, "15", "9") || "", /left out/);
    assert.match(d(sum, "15", "14") || "", /one away/);
    assert.match(d("What is 3 times 4?", "12", "7") || "", /multiply/);
    assert.match(d("What is 47 + 38?", "85", "75") || "", /carrying/);
    assert.match(d("What is 3/4 + 1/2?", "5/4", "4/6") || "", /bottom numbers/);
    for (const s of ["9", "14", "7", "75"]) assert.doesNotMatch(d(sum, "15", s) || "", /15/);
  });
  it("says nothing when there is no clear slip or the answer is right", () => {
    assert.equal(d("What is 12 + 7?", "19", "19"), null);
    assert.equal(d("What is 12 + 7?", "19", "40"), null);
    assert.equal(d("Name the gas plants give out", "oxygen", "carbon dioxide"), null);
  });
});
