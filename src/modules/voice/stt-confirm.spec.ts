import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { confirmReply, confirmationLine, needsConfirmation } from "./stt-confirm";

describe("confirm unsure transcripts", () => {
  it("confirms an unsure number answer, not a sure one", () => {
    assert.equal(needsConfirmation("fifteen", -1.0, { awaitingAnswer: true }), "answer");
    assert.equal(needsConfirmation("fifteen", -0.3, { awaitingAnswer: true }), null);
  });
  it("reads back an unsure question but not a short one", () => {
    assert.equal(needsConfirmation("what is the area of a trapezium", -1.3, { awaitingAnswer: false }), "question");
    assert.equal(needsConfirmation("what is it", -1.3, { awaitingAnswer: false }), null);
    assert.equal(needsConfirmation("what is the area of a trapezium", -0.4, { awaitingAnswer: false }), null);
  });
  it("words the check and reads the reply", () => {
    assert.equal(confirmationLine("15", "answer"), "Did you say 15?");
    assert.equal(confirmReply("yes"), "yes");
    assert.equal(confirmReply("yeah that's it"), "yes");
    assert.equal(confirmReply("no I said fifty"), "no");
    assert.equal(confirmReply("what is a prime number"), "other");
  });
});
