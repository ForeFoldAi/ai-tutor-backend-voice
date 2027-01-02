/**
 * Student reply intent — routing signals only; LLM writes the spoken reply.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  classifyReplyIntent,
  isBareAcknowledgement,
  isUnderstandingPraise,
  isGreetingOnly,
  ackReply,
  isPersonalIntro,
  dialogueActForUtterance,
  pendingQuestion,
  isNonAnswer,
} from "./reply-intent";

describe("pendingQuestion", () => {
  it("finds the check question even when the reply ends on 'Just guess!'", () => {
    assert.equal(
      pendingQuestion("Got it! Want to try a quick check? If 2³ = 8, what would 2⁴ be? Just guess and I'll confirm!"),
      "If 2³ = 8, what would 2⁴ be?",
    );
  });
  it("ignores offers and plain statements", () => {
    assert.equal(pendingQuestion("That's how powers work. Want me to show you step by step?"), "");
    assert.equal(pendingQuestion("Plants make food using sunlight."), "");
  });
  it("ignores mishearing checks and questions about the student", () => {
    assert.equal(pendingQuestion("I think I may have misheard — did you mean **Tapestry**?"), "");
    assert.equal(pendingQuestion("Their borders kept shifting. What part feels confusing to you right now?"), "");
    assert.equal(pendingQuestion("Krishnadevaraya expanded it. Does that give you a clear picture?"), "");
    assert.equal(pendingQuestion("You'll see them on the coast. Does that help you picture where they are?"), "");
    assert.equal(pendingQuestion("So, what part of the Mughal story interests you most?"), "");
    assert.equal(pendingQuestion("Ready to try a quick quiz, or do you want to move to the next topic?"), "");
  });
  it("ignores choices that have no right answer", () => {
    assert.equal(
      pendingQuestion("Fourth, among social groups. Which of these four forms do you want to explore first?"),
      "",
    );
    assert.equal(pendingQuestion("Shall we start with the distance formula?"), "");
    assert.equal(pendingQuestion("Which one would you like to learn next?"), "");
  });
  it("still tracks real check questions", () => {
    assert.equal(
      pendingQuestion("Akbar split the empire into provinces. Which part of the empire did Akbar call a subah?"),
      "Which part of the empire did Akbar call a subah?",
    );
    assert.equal(pendingQuestion("Where was the capital of Vijayanagara?"), "Where was the capital of Vijayanagara?");
  });
});

describe("classifyReplyIntent", () => {
  it("detects closing", () => {
    assert.equal(classifyReplyIntent("Bye bye.", false), "CLOSING");
    assert.equal(classifyReplyIntent("Thanks for your help.", false), "CLOSING");
    assert.equal(classifyReplyIntent("I have some work to do.", false), "CLOSING");
  });

  it("detects dont know before wrong-answer grading", () => {
    assert.equal(classifyReplyIntent("I don't know.", true), "DONT_KNOW");
    assert.equal(classifyReplyIntent("i cant say that", true), "DONT_KNOW");
    assert.equal(classifyReplyIntent("I didn't get what you're saying.", true), "DONT_KNOW");
  });

  it("grades substantive quiz answers as wrong-answer candidate", () => {
    assert.equal(classifyReplyIntent("kings and their armies", true), "WRONG_ANSWER");
  });

  it("never grades a request to be taught or a misheard-turn protest", () => {
    for (const ask of [
      "I am fine. Keep teaching me this lesson.",
      "I am saying please keep teaching this lesson to me.",
      "Do you play a teacher role and teach me the coordinate geometry lesson.",
      "I did not say anything yet.",
      "Continue the lesson",
      "Let's move on",
    ]) {
      assert.equal(classifyReplyIntent(ask, true), "NEW_QUESTION", ask);
      assert.equal(dialogueActForUtterance(ask, true), null, ask);
    }
  });

  it("treats affirmation as new question when quiz pending", () => {
    assert.equal(classifyReplyIntent("yes.", true), "NEW_QUESTION");
  });

  it("never grades a reaction as a wrong quiz answer", () => {
    for (const ack of ["(laughing)", "haha", "wow", "interesting", "cool"]) {
      assert.equal(classifyReplyIntent(ack, true), "UNCLEAR", `graded a reaction: ${ack}`);
    }
  });

  it("never grades spoiler complaints as quiz answers", () => {
    for (const ask of [
      "I don't, I'm not told to reveal the answer",
      "Don't reveal the answer",
      "You shouldn't tell me the answer",
      "Let me try",
    ]) {
      assert.equal(isNonAnswer(ask), true, ask);
      assert.equal(classifyReplyIntent(ask, true), "NEW_QUESTION", ask);
    }
  });
});

describe("isBareAcknowledgement", () => {
  it("treats laughter and okay as acks", () => {
    assert.equal(isBareAcknowledgement("(laughing)"), true);
    assert.equal(isBareAcknowledgement("Okay."), true);
    assert.equal(isBareAcknowledgement("wow"), true);
    assert.equal(isBareAcknowledgement("interesting"), true);
  });

  it("treats understanding praise as an ack", () => {
    assert.equal(isUnderstandingPraise("good explanation"), true);
    assert.equal(isUnderstandingPraise("I understood it very well"), true);
    assert.equal(isUnderstandingPraise("that helped a lot"), true);
    assert.equal(isBareAcknowledgement("it was very clear for me"), true);
    assert.equal(isBareAcknowledgement("makes perfect sense"), true);
  });

  it("does not treat educational follow-ups as acks", () => {
    assert.equal(isBareAcknowledgement("Tell me more about the Hoysalas."), false);
    assert.equal(isBareAcknowledgement("Did it control all of India?"), false);
    assert.equal(isBareAcknowledgement("Who established the Mughal Empire?"), false);
    assert.equal(isBareAcknowledgement("Can you tell me about India's political map?"), false);
  });

  it("treats praise of an example as an ack, not a request for one", () => {
    assert.equal(isBareAcknowledgement("Okay, a nice example."), true);
    assert.equal(isBareAcknowledgement("nice example"), true);
    assert.equal(isBareAcknowledgement("give me an example"), false);
  });

  it("detects greeting-only turns", () => {
    assert.equal(isGreetingOnly("Hi"), true);
    assert.equal(isGreetingOnly("Good morning"), true);
    assert.equal(isGreetingOnly("Hi, what is a cell?"), false);
  });

  it("returns a short spoken ack fallback", () => {
    assert.equal(ackReply("(laughing)"), "Glad you're enjoying it!");
    assert.equal(ackReply("Okay."), "Alright.");
  });
});

describe("dialogueActForUtterance", () => {
  it("routes closing thanks and intro without canned replies", () => {
    assert.equal(dialogueActForUtterance("thanks for explaining", false), "closing");
    assert.equal(dialogueActForUtterance("Okay, a nice example.", false), "ack");
    assert.equal(dialogueActForUtterance("I am Seyun, D-E-L-H-I.", false), "intro");
    assert.equal(dialogueActForUtterance("What is photosynthesis?", false), null);
    assert.equal(dialogueActForUtterance("good explanation", false), "ack");
    assert.equal(dialogueActForUtterance("I understood it very well", false), "ack");
  });
});

describe("isPersonalIntro", () => {
  it("detects name introductions", () => {
    assert.equal(isPersonalIntro("I am Seyun, D-E-L-H-I."), true);
    assert.equal(isPersonalIntro("My name is Suneel"), true);
    assert.equal(isPersonalIntro("What are natural resources?"), false);
  });
});
