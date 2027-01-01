import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isLikelyEcho,
  isLowConfidenceShort,
  loudestRms,
  isNumericAnswer,
  isShortQuestionEcho,
  isMeaningfulTranscript,
  pcmSpeechRms,
  postprocessTranscript,
  stripLeadIn,
  trimTrailingHang,
} from "./stt-quality";

describe("stt postprocess", () => {
  it("fixes split science terms without touching names", () => {
    assert.equal(postprocessTranscript("photo synthesis in mito chondria"), "photosynthesis in mitochondria");
    assert.equal(postprocessTranscript("Akbar and the Mughals"), "Akbar and the Mughals");
  });

  it("only rewrites digit-into-digit in math", () => {
    assert.equal(postprocessTranscript("5 into 3", "Mathematics"), "5 * 3");
    assert.equal(postprocessTranscript("turn a fraction into a decimal", "Mathematics"), "turn a fraction into a decimal");
  });
});

describe("meaningful transcript", () => {
  it("rejects bell junk", () => {
    assert.equal(isMeaningfulTranscript("bell"), false);
  });
  it("rejects whisper bracket hallucinations", () => {
    for (const junk of [
      "(laughing)",
      "(mumbling)",
      "(chattering)",
      "[laughter]",
      "(silence)",
      "(speaking in foreign language)",
    ]) {
      assert.equal(isMeaningfulTranscript(junk), false, junk);
    }
  });
  it("rejects youtube-style whisper hallucinations", () => {
    assert.equal(isMeaningfulTranscript("and guess what?"), false);
    assert.equal(isMeaningfulTranscript("for a specific update editor."), false);
  });
  it("keeps a real chapter question", () => {
    assert.equal(isMeaningfulTranscript("What is India's political map?"), true);
  });
  it("keeps why as a follow-up", () => {
    assert.equal(isMeaningfulTranscript("why"), true);
  });
  it("keeps single-number quiz answers", () => {
    for (const a of ["5", "12", "six", "two."]) assert.equal(isMeaningfulTranscript(a), true, a);
  });
  it("keeps everyday sentences untouched", () => {
    assert.equal(isMeaningfulTranscript("My family is joint family."), true);
    assert.equal(postprocessTranscript("My family is joint family."), "My family is joint family.");
  });
  it("hears a soft word surrounded by silence", () => {
    const pcm = new Int16Array(16000);
    pcm.fill(400, 6000, 10000);
    assert.ok(pcmSpeechRms(pcm) < 0.008);
    assert.ok(loudestRms(pcm) >= 0.008);
    assert.ok(loudestRms(new Int16Array(16000).fill(100)) < 0.008);
  });
  it("trims the vad hang so soft speech passes the loudness gate", () => {
    const speech = new Int16Array(9600).fill(400); // 0.6 s, rms ~0.012
    const pcm = new Int16Array(9600 + 24000); // + 1.5 s hang silence
    pcm.set(speech);
    assert.ok(pcmSpeechRms(pcm) < 0.008);
    const trimmed = trimTrailingHang(pcm, 1500);
    assert.equal(trimmed.length, 9600 + 4800);
    assert.ok(pcmSpeechRms(trimmed) >= 0.008);
    assert.equal(trimTrailingHang(new Int16Array(1000), 1500).length, 1000);
  });
  it("rejects very quiet pcm before whisper", () => {
    const quiet = new Int16Array(8000);
    assert.ok(pcmSpeechRms(quiet) < 0.008);
  });
  it("flags tutor echo", () => {
    const last =
      "A political map shows who rules which land. Look at the map on page 4.";
    assert.equal(isLikelyEcho("Look at the map on page 4", last), true);
    assert.equal(isLikelyEcho("What is India's political map?", last), false);
  });
  it("keeps on-topic follow-ups that reuse the answer's words", () => {
    const last =
      "A quadrilateral is a closed shape with four sides, four angles and four vertices. The sum of the angles of a quadrilateral is 360 degrees. In a parallelogram, opposite sides are parallel and equal, and opposite angles are equal. The diagonals of a parallelogram bisect each other. A rectangle is a parallelogram with all angles 90 degrees. Can you tell me what the sum of the angles of a quadrilateral is?";
    for (const q of [
      "What are the properties of a parallelogram?",
      "Do the diagonals of a parallelogram bisect each other?",
      "What is the sum of the angles of a quadrilateral?",
      "The sum of the angles is 360 degrees",
      "Explain the diagonals of a rectangle",
      "Are the opposite sides of a rectangle equal?",
    ]) {
      assert.equal(isLikelyEcho(q, last), false, q);
    }
    assert.equal(isLikelyEcho("The diagonals of a parallelogram bisect each other", last), true);
  });
  it("drops short transcripts whisper was unsure of", () => {
    assert.equal(isLowConfidenceShort("Thank you.", -0.9, -0.75), true);
    assert.equal(isLowConfidenceShort("Thank you.", -0.2, -0.75), false);
    assert.equal(isLowConfidenceShort("What is the political map of India?", -0.9, -0.75), false);
    assert.equal(isLowConfidenceShort("Six", undefined, -0.75), false);
    for (const said of ["Hey, tutor!", "Okay, start.", "Go on please"]) assert.equal(isLowConfidenceShort(said, -0.79, -0.75), false, said);
    for (const noise of ["Thank you.", "I'm not sure.", "Bye bye.", "See you later"]) assert.equal(isLowConfidenceShort(noise, -0.79, -0.75), true, noise);
  });
  it("strips spoken hesitation before a question", () => {
    assert.equal(stripLeadIn("So what is political map?"), "What is political map?");
    assert.equal(stripLeadIn("Um, uh, what is a map?"), "What is a map?");
    assert.equal(stripLeadIn("So the Mughals were strong"), "So the Mughals were strong");
    assert.equal(stripLeadIn("Um"), "Um");
  });
});

import { freshPanel } from "./voice.service";
describe("voice panels", () => {
  it("does not resend the same panel on consecutive turns", () => {
    const live: { lastPanelKey?: string } = {};
    const quad = (shape: string) => ({ visualization: { visualizationType: "quadrilateral-morph", initialShape: shape } });
    assert.equal(freshPanel(live, "math", quad("")), true);
    assert.equal(freshPanel(live, "math", quad("")), false);
    assert.equal(freshPanel(live, "math", quad("Kite")), true);
    assert.equal(freshPanel(live, "math", quad("")), true);
    const withBoard = { ...quad(""), workedSolution: { formula: "P = 4 × s" } };
    assert.equal(freshPanel(live, "math", withBoard), true);
  });
  it("does not put the same lab under every answer", () => {
    const live: { lastPanelKey?: string } = {};
    const cube = (side: number, extra = {}) => ({
      visualization: { visualizationType: "surface-area-volume", sliders: [{ id: "a", default: side }] }, ...extra,
    });
    const board = (given: string, step: string) => ({ workedSolution: { formula: "V = s³", given: [given], steps: [step] } });
    assert.equal(freshPanel(live, "math", cube(3)), true);
    assert.equal(freshPanel(live, "math", cube(5)), false);
    assert.equal(freshPanel(live, "math", cube(3, board("s = 3", "Multiply"))), true);
    assert.equal(freshPanel(live, "math", cube(3, board("s = 3", "Times it"))), false);
    assert.equal(freshPanel(live, "math", cube(4, board("s = 4", "Multiply"))), true);
  });
});

describe("bare numeric answers", () => {
  it("keeps a single number the student says", () => {
    for (const t of ["6", "6.", "Six.", "15", "Fifteen", "ten", "minus 3", "2.5", "3/4", "twenty one"]) {
      assert.equal(isMeaningfulTranscript(t), true, t);
      assert.equal(isNumericAnswer(t), true, t);
    }
    assert.equal(isNumericAnswer("Thank you."), false);
  });
  it("keeps one-word answers of two or three letters", () => {
    for (const t of ["Red.", "Ice", "sun", "Cow.", "Air", "ox"]) assert.equal(isMeaningfulTranscript(t), true, t);
    for (const t of ["Um.", "uh", "Oh.", "Mm", "the", "K.", "hm"]) assert.equal(isMeaningfulTranscript(t), false, t);
    assert.equal(isMeaningfulTranscript("You."), false);
    assert.equal(isMeaningfulTranscript("You.", { awaitingAnswer: true }), true);
  });
  it("is less strict with a one-word answer than with a stray short line", () => {
    assert.equal(isLowConfidenceShort("Convex.", -0.9, -0.75, { awaitingAnswer: true }), false);
    assert.equal(isLowConfidenceShort("Convex.", -0.9, -0.75), true);
    assert.equal(isLowConfidenceShort("Convex.", -1.1, -0.75, { awaitingAnswer: true }), true);
    assert.equal(isLowConfidenceShort("Bye.", -0.9, -0.75, { awaitingAnswer: true }), true);
  });
  it("does not drop an unsure number when the tutor is waiting for an answer", () => {
    assert.equal(isLowConfidenceShort("Six.", -1.0, -0.75, { awaitingAnswer: true }), false);
    assert.equal(isLowConfidenceShort("Six.", -1.0, -0.75), true);
    assert.equal(isLowConfidenceShort("Thank you.", -1.0, -0.75, { awaitingAnswer: true }), true);
    assert.equal(isLowConfidenceShort("Six.", -1.6, -0.75, { awaitingAnswer: true }), true);
  });
});

describe("short echo of the tutor's question", () => {
  const tutor = "Nice, you're ready. Let's try adding 4 plus 5 plus 6. What do you get?";
  it("drops a clipped copy of the question", () => {
    assert.equal(isShortQuestionEcho("What do you?", tutor), true);
    assert.equal(isShortQuestionEcho("What do you get?", tutor), true);
  });
  it("keeps real replies", () => {
    assert.equal(isShortQuestionEcho("What do you mean?", tutor), false);
    assert.equal(isShortQuestionEcho("Is it 15?", tutor), false);
    assert.equal(isShortQuestionEcho("I don't know", tutor), false);
    assert.equal(isShortQuestionEcho("What do you get?", "Photosynthesis makes food."), false);
  });
});

import { expectsNumericAnswer, fixNumberHomophones, padShortClip } from "./stt-quality";

describe("number sound-alikes while a numeric answer is expected", () => {
  it("repairs the screenshot cases", () => {
    assert.equal(fixNumberHomophones("Do!", true), "2!");
    assert.equal(fixNumberHomophones("4 - 2. Do!", true), "4 - 2. 2!");
    assert.equal(fixNumberHomophones("Do do do do do do do do do.", true), "2");
    assert.equal(fixNumberHomophones("Ten to the power do", true), "10 to the power 2");
    assert.equal(fixNumberHomophones("The answer is for", true), "The answer is 4");
    assert.equal(fixNumberHomophones("WANNU.", true), "1.");
    assert.equal(fixNumberHomophones("WANNU.", false), "WANNU.");
  });
  it("never touches real sentences or non-numeric turns", () => {
    assert.equal(fixNumberHomophones("Do you mean 10 to the power 2?", true), "Do you mean 10 to the power 2?");
    assert.equal(fixNumberHomophones("Do it again", true), "Do it again");
    assert.equal(fixNumberHomophones("I don't know", true), "I don't know");
    assert.equal(fixNumberHomophones("Do!", false), "Do!");
  });
  it("detects a numeric question", () => {
    assert.equal(expectsNumericAnswer("What is 10 to the power 4 ÷ 10 to the power 2?", "Mathematics"), true);
    assert.equal(expectsNumericAnswer("Ready to try one?", "Mathematics"), false);
    assert.equal(expectsNumericAnswer("What did the king say?", "English", true), false);
  });
  it("pads only short clips", () => {
    assert.equal(padShortClip(new Int16Array(8000)).length, 8000 + 8000);
    assert.equal(padShortClip(new Int16Array(32000)).length, 32000);
  });
});

describe("Whisper prompt leak (live voice test 2026-12-21)", () => {
  it("drops the tutor's last question written back before the student's words", async () => {
    const { stripPromptLeak } = await import("./stt-quality");
    const last = "Dentists also use them. Which use sounds most interesting to you?";
    assert.equal(
      stripPromptLeak("Which use sounds most interesting to you? Tell me about the uses of concave mirrors.", last),
      "Tell me about the uses of concave mirrors.",
    );
    assert.equal(stripPromptLeak("Tell me about the uses of concave mirrors.", last), "Tell me about the uses of concave mirrors.");
    // The whole transcript being the question is left to the echo check.
    assert.equal(stripPromptLeak("Which use sounds most interesting to you?", last), "Which use sounds most interesting to you?");
    assert.equal(stripPromptLeak("Which one is it?", "So, why?"), "Which one is it?");
  });
});
