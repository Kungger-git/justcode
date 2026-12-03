import {
  ProviderError,
  formatDuration,
  isAbortError,
  isTimeoutError,
  providerErrorFromResponse,
} from "./errors.ts";
import { isOpenRouter } from "./config.ts";
import type { Config, Pricing, ReasoningEffort } from "./config.ts";
import type { ChatMessage, StreamResult, ToolCall, ToolSchema, Usage } from "./types.ts";

export interface ProviderOptions {
  baseUrl: string;
  /** Optional bearer token. Omit for endpoints that do not require one. */
  apiKey?: string | undefined;
  model: string;
  maxTokens: number;
  temperature: number;
  maxRetries: number;
  reasoningEffort?: ReasoningEffort | undefined;
  /** Abort a streaming request after this many milliseconds without data. */
  idleTimeoutMs?: number;
  /** Receive retry notices instead of writing them to stderr. */
  onNotice?: (text: string) => void;
}

const DEFAULT_IDLE_TIMEOUT = 90_000;

interface IdleTimeout {
  signal: AbortSignal;
  reset(): void;
  cleanup(): void;
  readonly timedOut: boolean;
}

function idleTimeout(ms: number, parent?: AbortSignal): IdleTimeout {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parent?.reason ?? new DOMException("Aborted", "AbortError"));
  };
  const reset = () => {
    if (controller.signal.aborted) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("Stream idle timeout", "TimeoutError"));
    }, ms);
    timer.unref?.();
  };

  if (parent?.aborted) onParentAbort();
  else {
    parent?.addEventListener("abort", onParentAbort, { once: true });
    reset();
  }

  return {
    signal: controller.signal,
    reset,
    cleanup() {
      if (timer !== undefined) clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
    get timedOut() {
      return timedOut;
    },
  };
}

export interface ModelListing {
  id: string;
  name?: string;
  context?: number;
  pricing?: Pricing;
}

function finitePrice(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * Normalise pricing from an OpenAI-compatible `/models` response.
 *
 * OpenRouter reports per-token prices as `pricing.prompt` and
 * `pricing.completion`. Other endpoints may report per-million prices as
 * `pricing.input` and `pricing.output`.
 */
export function parseModelPricing(raw: unknown): Pricing | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const pricing = raw as Record<string, unknown>;

  const prompt = finitePrice(pricing.prompt);
  const completion = finitePrice(pricing.completion);
  if (prompt !== undefined || completion !== undefined) {
    return {
      input: (prompt ?? 0) * 1_000_000,
      output: (completion ?? 0) * 1_000_000,
    };
  }

  const input = finitePrice(pricing.input);
  const output = finitePrice(pricing.output);
  if (input !== undefined || output !== undefined) {
    return { input: input ?? 0, output: output ?? 0 };
  }

  return undefined;
}

export interface StreamRequest {
  messages: ChatMessage[];
  tools?: ToolSchema[];
  signal?: AbortSignal;
  model?: string;
  onText?: (text: string) => void;
  onReasoning?: (text: string) => void;
  onToolCall?: (name: string) => void;
}

interface WireMessage {
  role: string;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export function toWireMessages(messages: ChatMessage[]): WireMessage[] {
  return messages.map((message) => {
    const base: WireMessage = {
      role: message.role,
      content: message.content ?? "",
    };
    if (message.role === "assistant" && message.tool_calls?.length) {
      base.tool_calls = message.tool_calls;
    }
    if (message.role === "tool" && message.tool_call_id) {
      base.tool_call_id = message.tool_call_id;
    }
    return base;
  });
}

function isRetryableStatus(status: number | undefined): boolean {
  return status === 408 || status === 409 || status === 429 || (status !== undefined && status >= 500);
}

/** Split complete SSE blocks, accepting LF, CRLF, and CR line endings. */
export function splitSseEvents(buffer: string): { events: string[]; rest: string } {
  const events: string[] = [];
  let rest = buffer;
  for (;;) {
    const match = /\r?\n\r?\n|\r\r/.exec(rest);
    if (!match || match.index === undefined) break;
    events.push(rest.slice(0, match.index));
    rest = rest.slice(match.index + match[0].length);
  }
  return { events, rest };
}

/** Extract the `data:` payloads from one SSE block. */
export function sseData(block: string): string | undefined {
  const lines = block
    .split(/\r\n|\r|\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart());
  return lines.length > 0 ? lines.join("\n") : undefined;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class Provider {
  options: ProviderOptions;

  constructor(options: ProviderOptions) {
    this.options = options;
  }

  /** Keep the active model in sync with the rest of the app. */
  setModel(model: string): void {
    this.options.model = model;
  }

  /** Change how much reasoning the model is asked to produce, if supported. */
  setReasoningEffort(effort: ReasoningEffort | undefined): void {
    this.options.reasoningEffort = effort;
  }

  /** Route retry messages through the UI instead of stderr. */
  setNoticeHandler(handler: ((text: string) => void) | undefined): void {
    this.options.onNotice = handler;
  }

  private body(request: StreamRequest, stream: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: request.model ?? this.options.model,
      messages: toWireMessages(request.messages),
      stream,
      max_tokens: this.options.maxTokens,
      temperature: this.options.temperature,
    };
    if (stream) {
      body.stream_options = { include_usage: true };
    }
    if (request.tools?.length) {
      body.tools = request.tools;
      body.tool_choice = "auto";
    }
    if (this.options.reasoningEffort) {
      body.reasoning_effort = this.options.reasoningEffort;
    }
    return body;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "User-Agent": "justcode/0.1.0",
    };
    if (isOpenRouter(this.options.baseUrl)) headers["X-Title"] = "justcode";
    const key = this.options.apiKey?.trim();
    if (key) headers.Authorization = `Bearer ${key}`;
    return headers;
  }

  private endpoint(): string {
    return `${this.options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  }

  async stream(request: StreamRequest): Promise<StreamResult> {
    const retries = Math.max(0, this.options.maxRetries);
    let emitted = false;
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await this.streamOnce(request, () => {
          emitted = true;
        });
        return result;
      } catch (error) {
        if (isAbortError(error) || request.signal?.aborted) throw error;
        const retryable =
          error instanceof ProviderError
            ? isRetryableStatus(error.status) || error.status === undefined
            : error instanceof TypeError || isTimeoutError(error);
        if (!retryable || emitted || attempt >= retries) throw error;

        let delay: number;
        if (error instanceof ProviderError && error.retryAfterMs !== undefined) {
          if (error.retryAfterMs > 120_000) throw error;
          delay = Math.max(error.retryAfterMs, 500);
        } else {
          delay = Math.min(1000 * 2 ** attempt, 15_000) + Math.floor(Math.random() * 400);
        }
        const wait = error instanceof ProviderError && error.retryAfterMs !== undefined
          ? `provider asked to wait ${formatDuration(delay)}`
          : `retrying in ${formatDuration(delay)}`;
        const notice = `Request failed (${error instanceof Error ? error.message : String(error)}). ${wait}…`;
        if (this.options.onNotice) {
          this.options.onNotice(notice);
        } else {
          process.stderr.write(`\n\x1b[33m${notice}\x1b[0m\n`);
        }
        await sleep(delay, request.signal);
      }
    }
  }

  private async streamOnce(
    request: StreamRequest,
    markEmitted: () => void,
  ): Promise<StreamResult> {
    const idleMs = this.options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT;
    const idle = idleTimeout(idleMs, request.signal);
    try {
      let response: Response;
      try {
        response = await fetch(this.endpoint(), {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify(this.body(request, true)),
          signal: idle.signal,
        });
      } catch (error) {
        if (idle.timedOut) {
          throw new ProviderError(
            `The provider did not respond within ${formatDuration(idleMs)}.`,
            { code: "timeout" },
          );
        }
        if (isAbortError(error)) throw error;
        throw new TypeError(
          `Could not reach ${this.options.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      idle.reset();

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw providerErrorFromResponse(
          response.status,
          text,
          response.headers.get("retry-after"),
        );
      }

      if (!response.body) {
        throw new ProviderError("Provider returned an empty response body");
      }

      const result: StreamResult = {
        content: "",
        reasoning: "",
        toolCalls: [],
        usage: undefined,
        finishReason: undefined,
      };

      const calls: ToolCall[] = [];
      const activeByIndex = new Map<number, ToolCall>();
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      let buffer = "";

      const handleEvent = (payload: string) => {
        if (payload === "[DONE]") return;
        let json: unknown;
        try {
          json = JSON.parse(payload);
        } catch {
          return;
        }
        const chunk = json as {
          choices?: Array<{
            delta?: {
              content?: string | Array<{ type?: string; text?: string }>;
              reasoning_content?: string;
              reasoning?: string;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                type?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
            finish_reason?: string | null;
          }>;
          usage?: Usage;
          error?: { message?: string; type?: string };
        };

        if (chunk.error) {
          throw new ProviderError(chunk.error.message ?? "Provider returned an error", {
            code: chunk.error.type,
          });
        }
        if (chunk.usage) result.usage = chunk.usage;

        const choice = chunk.choices?.[0];
        if (!choice) return;
        if (choice.finish_reason) result.finishReason = choice.finish_reason;

        const delta = choice.delta;
        if (!delta) return;

        const content = delta.content;
        if (typeof content === "string" && content.length > 0) {
          markEmitted();
          result.content += content;
          request.onText?.(content);
        } else if (Array.isArray(content)) {
          for (const part of content) {
            if (typeof part.text === "string" && part.text.length > 0) {
              markEmitted();
              result.content += part.text;
              request.onText?.(part.text);
            }
          }
        }

        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === "string" && reasoning.length > 0) {
          markEmitted();
          result.reasoning += reasoning;
          request.onReasoning?.(reasoning);
        }

        if (delta.tool_calls) {
          markEmitted();
          for (const fragment of delta.tool_calls) {
            const index = fragment.index ?? 0;
            let call = activeByIndex.get(index);
            // Some providers reuse an index for a second call; a new id starts a new call.
            if (call && fragment.id && call.id !== fragment.id && call.function.arguments.length > 0) {
              call = undefined;
            }
            if (!call) {
              call = {
                id: fragment.id ?? `call_${index}_${Math.random().toString(36).slice(2, 10)}`,
                type: "function",
                function: { name: "", arguments: "" },
              };
              activeByIndex.set(index, call);
              calls.push(call);
            }
            if (fragment.id) call.id = fragment.id;
            if (fragment.function?.name) call.function.name = fragment.function.name;
            if (fragment.function?.arguments) {
              call.function.arguments += fragment.function.arguments;
            }
          }
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          idle.reset();
          buffer += decoder.decode(value, { stream: true });
          const parsed = splitSseEvents(buffer);
          buffer = parsed.rest;
          for (const block of parsed.events) {
            const payload = sseData(block);
            if (payload !== undefined) handleEvent(payload);
          }
        }
        buffer += decoder.decode();
        const payload = sseData(buffer);
        if (payload !== undefined) handleEvent(payload);
      } catch (error) {
        if (idle.timedOut) {
          throw new ProviderError(
            `The provider stream was idle for ${formatDuration(idleMs)}.`,
            { code: "timeout" },
          );
        }
        throw error;
      } finally {
        reader.releaseLock();
      }

      result.toolCalls = calls.filter((call) => call.function.name.length > 0);

      return result;
    } finally {
      idle.cleanup();
    }
  }

  /** List models advertised by the endpoint. */
  async listModels(signal?: AbortSignal): Promise<ModelListing[]> {
    const url = `${this.options.baseUrl.replace(/\/+$/, "")}/models`;
    let response: Response;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "justcode/0.1.0",
    };
    if (isOpenRouter(this.options.baseUrl)) headers["X-Title"] = "justcode";
    const key = this.options.apiKey?.trim();
    if (key) headers.Authorization = `Bearer ${key}`;
    try {
      response = await fetch(url, {
        headers,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new ProviderError(
        `Could not reach ${this.options.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw providerErrorFromResponse(response.status, text, response.headers.get("retry-after"));
    }
    interface RawModel {
      id?: string;
      name?: string;
      context_length?: number;
      limit?: { context?: number };
      pricing?: unknown;
    }
    const json = (await response.json()) as {
      data?: RawModel[];
    } | RawModel[];
    const list = Array.isArray(json) ? json : json.data ?? [];
    return list
      .filter((model): model is RawModel & { id: string } => typeof model.id === "string")
      .map((model) => ({
        id: model.id,
        name: model.name,
        context: model.context_length ?? model.limit?.context,
        pricing: parseModelPricing(model.pricing),
      }));
  }

  /** One-shot non-streaming completion, used for compaction and titles. */  async complete(
    messages: ChatMessage[],
    opts: { signal?: AbortSignal; maxTokens?: number; model?: string } = {},
  ): Promise<string> {
    const body = this.body({ messages, model: opts.model }, false);
    body.max_tokens = opts.maxTokens ?? this.options.maxTokens;
    body.stream = false;

    let response: Response;
    try {
      response = await fetch(this.endpoint(), {
        method: "POST",
        headers: { ...this.headers(), Accept: "application/json" },
        body: JSON.stringify(body),
        signal: opts.signal
          ? AbortSignal.any([opts.signal, AbortSignal.timeout(5 * 60_000)])
          : AbortSignal.timeout(5 * 60_000),
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new ProviderError(
        `Could not reach ${this.options.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw providerErrorFromResponse(response.status, text, response.headers.get("retry-after"));
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    return json.choices?.[0]?.message?.content ?? "";
  }
}

/** Build the provider justcode uses. */
export function createProvider(config: Config): Provider {
  return new Provider({
    baseUrl: config.baseUrl.replace(/\/+$/, ""),
    apiKey: config.apiKey,
    model: config.model,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
    maxRetries: config.maxRetries,
    reasoningEffort: config.reasoningEffort,
  });
}
