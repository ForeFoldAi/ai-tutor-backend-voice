import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../config";
import { LlmClient } from "./llm.client";

type Call = { url: string; model: string };
const realFetch = globalThis.fetch;
const saved = { ...config };

function mockFetch(handler: (url: string) => { status: number; body?: unknown }, calls: Call[]) {
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    calls.push({ url, model: JSON.parse(init.body).model });
    const { status, body } = handler(url);
    return new Response(JSON.stringify(body ?? {}), { status });
  }) as unknown as typeof fetch;
}

const ok = (text: string) => ({ status: 200, body: { choices: [{ message: { content: text } }] } });
const msgs = [{ role: "user", content: "hi" }];

describe("llm client fallback", () => {
  beforeEach(() => {
    Object.assign(config, {
      llmBaseUrl: "https://primary.test/v1",
      llmApiKey: "p-key",
      llmModel: "primary-model",
      llmFallbackBaseUrl: "https://fallback.test/v1",
      llmFallbackApiKey: "f-key",
      llmFallbackModel: "nvidia/nemotron-3-ultra-550b-a55b",
    });
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    Object.assign(config, saved);
  });

  it("uses the primary when it works", async () => {
    const calls: Call[] = [];
    mockFetch(() => ok("primary says hi"), calls);
    assert.equal(await new LlmClient().complete(msgs), "primary says hi");
    assert.deepEqual(calls.map((c) => c.model), ["primary-model"]);
  });

  it("falls back when the primary has no billing (402)", async () => {
    const calls: Call[] = [];
    mockFetch((url) => (url.includes("primary") ? { status: 402, body: { message: "subscription" } } : ok("from nemotron")), calls);
    assert.equal(await new LlmClient().complete(msgs), "from nemotron");
    assert.deepEqual(calls.map((c) => c.model), ["primary-model", "nvidia/nemotron-3-ultra-550b-a55b"]);
  });

  it("skips a hard-down primary on the next call instead of retrying it", async () => {
    const calls: Call[] = [];
    mockFetch((url) => (url.includes("primary") ? { status: 402 } : ok("fb")), calls);
    const llm = new LlmClient();
    await llm.complete(msgs);
    calls.length = 0;
    assert.equal(await llm.complete(msgs), "fb");
    assert.deepEqual(calls.map((c) => c.model), ["nvidia/nemotron-3-ultra-550b-a55b"]);
  });

  it("goes back to the primary if the fallback is the one that fails", async () => {
    const calls: Call[] = [];
    mockFetch((url) => (url.includes("primary") ? { status: 402 } : { status: 500 }), calls);
    const llm = new LlmClient();
    await assert.rejects(llm.complete(msgs), /llm failed/);
    calls.length = 0;
    await assert.rejects(llm.complete(msgs), /llm failed/);
    assert.equal(calls.length, 2, "both providers are still tried when both are failing");
  });

  it("works with only a fallback configured", async () => {
    Object.assign(config, { llmApiKey: "" });
    const calls: Call[] = [];
    mockFetch(() => ok("only fb"), calls);
    assert.equal(await new LlmClient().complete(msgs), "only fb");
    assert.equal(calls.length, 1);
  });

  it("behaves as before with no fallback configured", async () => {
    Object.assign(config, { llmFallbackApiKey: "", llmFallbackBaseUrl: "", llmFallbackModel: "" });
    const calls: Call[] = [];
    mockFetch(() => ({ status: 402 }), calls);
    await assert.rejects(new LlmClient().complete(msgs), /llm failed/);
    assert.equal(calls.length, 1);
  });

  it("does not spend a fallback call once the caller has cancelled", async () => {
    const calls: Call[] = [];
    const ctrl = new AbortController();
    mockFetch(() => {
      ctrl.abort();
      return { status: 500 };
    }, calls);
    await assert.rejects(new LlmClient().complete(msgs, 64, { signal: ctrl.signal }));
    assert.equal(calls.length, 1);
  });

  it("throws when nothing is configured", async () => {
    Object.assign(config, { llmApiKey: "", llmFallbackApiKey: "" });
    await assert.rejects(new LlmClient().complete(msgs), /LLM_API_KEY missing/);
  });
});
