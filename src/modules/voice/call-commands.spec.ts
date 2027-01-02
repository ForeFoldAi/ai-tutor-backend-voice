import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { callCommand, stripTrailingStop } from "./call-commands";

describe("call commands", () => {
  it("changes speaking speed", () => {
    assert.deepEqual(callCommand("slower please")?.kind, "rate");
    assert.equal((callCommand("can you speak a bit slower") as { offset: number }).offset, -15);
    assert.equal((callCommand("too fast", -15) as { offset: number }).offset, -30);
    assert.equal((callCommand("slow down", -30) as { offset: number }).offset, -30);
    assert.equal((callCommand("faster") as { offset: number }).offset, 10);
    assert.equal((callCommand("normal speed", -15) as { offset: number }).offset, 0);
  });
  it("repeats only on a plain request", () => {
    assert.equal(callCommand("repeat that")?.kind, "repeat");
    assert.equal(callCommand("sorry, can you say that again?")?.kind, "repeat");
    assert.equal(callCommand("pardon")?.kind, "repeat");
    assert.equal(callCommand("repeat step 2"), null);
    assert.equal(callCommand("why does the speed of light slow down in glass"), null);
    assert.equal(callCommand("explain it again more simply"), null);
  });
});

describe("stop commands (live voice test 2026-12-21)", () => {
  it("stops on a short halt, alone or doubled", () => {
    for (const t of ["Stop.", "Wait.", "Hold on.", "Stop, please.", "Okay stop", "wait wait", "one second", "No, stop.", "hang on"]) {
      assert.equal(callCommand(t)?.kind, "stop", t);
    }
  });
  it("lets a child take a break", () => {
    for (const t of ["Wait, I want to drink water.", "Teacher, can I go to the toilet?", "I need a break", "May I drink some water?"]) {
      assert.match(callCommand(t)?.kind === "stop" ? (callCommand(t) as { line: string }).line : "", /take your time/, t);
    }
    for (const t of ["Why do I need to drink water?", "I want to know about water", "Do fish drink water?"]) assert.equal(callCommand(t), null, t);
  });
  it("leaves questions that start or end with those words alone", () => {
    for (const t of ["Wait, what is focal length?", "What makes a bus stop?", "Hold on, what is a cube number?", "stop the car at a red light"]) {
      assert.equal(callCommand(t), null, t);
    }
  });
  it("drops a stop merged onto the end of a question", () => {
    assert.equal(stripTrailingStop("Is the focal length of a plane mirror, stop."), "Is the focal length of a plane mirror?");
    assert.equal(stripTrailingStop("Tell me about lenses. Wait."), "Tell me about lenses.");
    assert.equal(stripTrailingStop("What makes a bus stop?"), "What makes a bus stop?");
    assert.equal(stripTrailingStop("OK, stop."), "OK, stop.");
  });
});
