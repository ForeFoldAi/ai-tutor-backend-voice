import { Injectable, Logger } from "@nestjs/common";
import { config } from "../../config";

type Target = { name: "primary" | "fallback"; baseUrl: string; apiKey: string; model: string };

/** Billing / auth failures do not heal in seconds; rate limits and blips do. */
const HARD_DOWN_MS = 60_000;
const SOFT_DOWN_MS = 15_000;

class LlmHttpError extends Error {
  constructor(readonly status: number) {
    super("llm failed");
  }
}

@Injectable()
export class LlmClient {
  private readonly log = new Logger(LlmClient.name);
  /** Epoch ms until which the primary is skipped, so a dead provider is not retried on every call. */
  private primaryDownUntil = 0;

  private targets(): Target[] {
    const out: Target[] = [];
    if (config.llmApiKey) {
      out.push({ name: "primary", baseUrl: config.llmBaseUrl, apiKey: config.llmApiKey, model: config.llmModel });
    }
    if (config.llmFallbackApiKey && config.llmFallbackBaseUrl && config.llmFallbackModel) {
      out.push({
        name: "fallback",
        baseUrl: config.llmFallbackBaseUrl,
        apiKey: config.llmFallbackApiKey,
        model: config.llmFallbackModel,
      });
    }
    // Primary recently failed hard: go straight to the fallback while it cools down.
    if (out.length > 1 && Date.now() < this.primaryDownUntil) out.reverse();
    return out;
  }

  /** Always bounded: a hung call would otherwise block the session's turn queue forever. */
  async complete(
    messages: { role: string; content: string }[],
    maxTokens = 256,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<string> {
    const targets = this.targets();
    if (!targets.length) throw new Error("LLM_API_KEY missing");
    let lastErr: unknown;
    for (const target of targets) {
      // The caller cancelled (barge-in / superseded turn): a fallback would only waste a call.
      if (opts.signal?.aborted) throw lastErr ?? new Error("llm aborted");
      try {
        const text = await this.request(target, messages, maxTokens, opts);
        if (target.name === "primary") this.primaryDownUntil = 0;
        return text;
      } catch (err) {
        lastErr = err;
        if (opts.signal?.aborted) throw err;
        if (target.name === "primary") {
          const status = err instanceof LlmHttpError ? err.status : 0;
          this.primaryDownUntil =
            Date.now() + (status === 401 || status === 402 || status === 403 ? HARD_DOWN_MS : SOFT_DOWN_MS);
        }
        if (target !== targets[targets.length - 1]) {
          this.log.warn(`llm ${target.name} failed (${err instanceof LlmHttpError ? err.status : String(err)}); trying next`);
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("llm failed");
  }

  private async request(
    target: Target,
    messages: { role: string; content: string }[],
    maxTokens: number,
    opts: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<string> {
    const started = Date.now();
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? config.llmTimeoutMs);
    const res = await fetch(`${target.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${target.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: target.model,
        messages,
        max_tokens: maxTokens,
        temperature: 0.3,
        // Nemotron 3 thinks by default; keep voice replies fast unless opted in.
        ...(target.model.toLowerCase().includes("nemotron")
          ? {
              chat_template_kwargs: {
                enable_thinking: /^(1|true|yes)$/i.test(process.env.LLM_NEMOTRON_THINKING ?? "0"),
              },
            }
          : {}),
      }),
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
    });
    if (!res.ok) {
      const t = await res.text();
      this.log.warn(`llm ${target.name} ${res.status} ${t.slice(0, 200)}`);
      throw new LlmHttpError(res.status);
    }
    const json = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    this.log.debug(`llm ${target.name} ${Date.now() - started}ms`);
    return (json.choices?.[0]?.message?.content || "").trim();
  }
}
