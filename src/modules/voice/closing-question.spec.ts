import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { VoiceService } from "./voice.service";

/** Streams `sentences` through streamRag and returns what was spoken and kept as the answer. */
async function run(sentences: string[], dropClosing: boolean) {
  const spoken: string[] = [];
  const svc = Object.create(VoiceService.prototype);
  Object.assign(svc, {
    log: { warn() {} },
    streaming: () => true,
    ragNestIntent: () => undefined,
    streamSay: (_l: unknown, _s: unknown, _sp: unknown, chunk: string) => spoken.push(chunk),
    rag: {
      askStream: async (_ask: unknown, on: { onSentence: (s: string) => void }) => {
        sentences.forEach((s) => on.onSentence(s));
        return { answer: sentences.join(" "), images: [], retrievedIds: [], pages: [], ms: 0 };
      },
    },
  });
  const session = { recentMessages: [], tutor: {}, scope: { chapterNames: [] }, explainedPoints: [] };
  const speech = { dispatched: 0, turnId: 1 };
  const out = await svc.streamRag({ session, live: {}, speech, query: "q", guardNotFound: true, dropClosing });
  return { spoken: spoken.join(" "), answer: out.answer };
}

describe("side answer during a lesson is spoken without its own closing question", () => {
  const body = "These words unlock the poem.";
  it("drops it from the audio and the transcript, alone or merged into a chunk", async () => {
    for (const s of [[body, "Ready to try one word?"], [`${body} Ready to try one word?`], [body, "Can you guess it?", "Just guess!"]])
      assert.deepEqual(await run(s, true), { spoken: body, answer: body });
  });
  it("still speaks a question that more text follows, or that is the whole reply", async () => {
    const mid = ["Why learn them?", body];
    assert.deepEqual(await run(mid, true), { spoken: mid.join(" "), answer: mid.join(" ") });
    assert.deepEqual(await run(["Which word?"], true), { spoken: "Which word?", answer: "Which word?" });
  });
  it("leaves answers outside a lesson alone", async () => {
    assert.match((await run([body, "Want an example?"], false)).spoken, /Want an example\?$/);
  });
});
