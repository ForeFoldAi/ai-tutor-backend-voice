import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { callCommand } from "./call-commands";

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
