import { ProviderError, formatDuration, isAbortError, providerErrorFromResponse } from "./errors.ts";
import { isOpenRouter } from "./config.ts";
import type { Config, FallbackTarget, ReasoningEffort } from "./config.ts";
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

  private body(request: StreamRequest, stream: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: request.model ?? this.options.model,
      messages: toWireMessages(request.messages),
      stream,
      max_tokens: this.options.maxTokens,
      temperature: this.options.temperature,
    };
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
            ? isRetryableStatus(error.status)
            : error instanceof TypeError;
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
        process.stderr.write(`\n\x1b[33mRequest failed (${error instanceof Error ? error.message : String(error)}). ${wait}…\x1b[0m\n`);
        await sleep(delay, request.signal);
      }
    }
  }

  private async streamOnce(
    request: StreamRequest,
    markEmitted: () => void,
  ): Promise<StreamResult> {
    const timeout = AbortSignal.timeout(10 * 60_000);
    const signal = request.signal
      ? AbortSignal.any([request.signal, timeout])
      : timeout;

    let response: Response;
    try {
      response = await fetch(this.endpoint(), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(this.body(request, true)),
        signal,
      });
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new TypeError(
        `Could not reach ${this.options.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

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
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const dataLines = block
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart());
          if (dataLines.length > 0) handleEvent(dataLines.join("\n"));
          boundary = buffer.indexOf("\n\n");
        }
      }
      buffer += decoder.decode();
      if (buffer.trim().length > 0) {
        const dataLines = buffer
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart());
        if (dataLines.length > 0) handleEvent(dataLines.join("\n"));
      }
    } finally {
      reader.releaseLock();
    }

    result.toolCalls = calls.filter((call) => call.function.name.length > 0);

    return result;
  }

  /** List models advertised by the endpoint. */
  async listModels(signal?: AbortSignal): Promise<Array<{ id: string; name?: string; context?: number }>> {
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
    const json = (await response.json()) as {
      data?: Array<{ id?: string; name?: string; limit?: { context?: number } }>;
    } | Array<{ id?: string; name?: string; limit?: { context?: number } }>;
    const list = Array.isArray(json) ? json : json.data ?? [];
    return list
      .filter((model): model is { id: string; name?: string; limit?: { context?: number } } => typeof model.id === "string")
      .map((model) => ({ id: model.id, name: model.name, context: model.limit?.context }));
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

type ResolvedTarget = {
  model: string;
  baseUrl: string;
  apiKey: string | undefined;
  context?: number;
};

export type FallbackSwitchHandler = (
  target: ResolvedTarget,
  previousModel: string,
  error: unknown,
) => void;

export interface FallbackProviderOptions extends ProviderOptions {
  /** Explicit targets tried after the primary model. */
  fallbacks?: FallbackTarget[];
  /** Try other free models advertised by the primary endpoint. */
  autoFallback?: boolean;
  /** Lazy model discovery, usually `GET /models` on the primary endpoint. */
  discover?: () => Promise<FallbackTarget[]>;
  onSwitch?: FallbackSwitchHandler;
}

function fallbackMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isFallbackError(error: unknown): boolean {
  if (error instanceof ProviderError) {
    if (error.code === "FreeUsageLimitError") return true;
    if (error.status === undefined) return true;
    return (
      error.status === 400 ||
      error.status === 401 ||
      error.status === 402 ||
      error.status === 403 ||
      error.status === 404 ||
      error.status === 408 ||
      error.status === 409 ||
      error.status === 422 ||
      error.status === 429 ||
      error.status >= 500
    );
  }
  // Network-level failures are worth trying on another endpoint.
  return error instanceof TypeError;
}

const NON_CHAT_MODEL = /(embed|whisper|tts|speech|transcri|image|video|moderation|rerank|decision)/i;

/**
 * A Provider that keeps a list of candidate models and moves to the next one
 * when the active model is unavailable (403/404/429/5xx, network errors).
 *
 * Output is never duplicated: if a model already streamed text or tool calls,
 * the error is re-thrown instead of switching mid-answer.
 */
export class FallbackProvider extends Provider {
  onSwitch: FallbackSwitchHandler | undefined;
  private base: ProviderOptions;
  private targets: ResolvedTarget[] = [];
  private active = 0;
  private autoFallback: boolean;
  private discoverTargets: (() => Promise<FallbackTarget[]>) | undefined;
  private discovered = false;
  private failures: Array<{ model: string; error: unknown }> = [];

  constructor(options: FallbackProviderOptions) {
    super(options);
    this.base = { ...options };
    this.autoFallback = options.autoFallback ?? true;
    this.discoverTargets = options.discover;
    this.onSwitch = options.onSwitch;
    this.targets.push(this.resolve({ model: options.model }));
    for (const target of options.fallbacks ?? []) this.addTarget(target);
  }

  override setModel(model: string): void {
    this.syncOptions(0);
    this.targets[0] = { ...this.targets[0], model };
    this.targets = this.dedupe(this.targets);
    this.active = 0;
    this.options.model = model;
    this.discovered = false;
  }

  override setReasoningEffort(effort: ReasoningEffort | undefined): void {
    super.setReasoningEffort(effort);
    this.base.reasoningEffort = effort;
  }

  override async stream(request: StreamRequest): Promise<StreamResult> {
    this.failures = [];
    const start = this.active;
    let lastError: unknown;

    for (let i = start; i < this.targets.length; i++) {
      const target = this.targets[i];
      const provider = this.providerFor(target);
      let emitted = false;

      const wrapped: StreamRequest = {
        ...request,
        onText: (text) => {
          emitted = true;
          request.onText?.(text);
        },
        onReasoning: (text) => {
          emitted = true;
          request.onReasoning?.(text);
        },
        onToolCall: (name) => {
          emitted = true;
          request.onToolCall?.(name);
        },
      };

      try {
        const result = await provider.stream(wrapped);
        if (i !== this.active) {
          const previous = this.options.model;
          this.syncOptions(i);
          this.onSwitch?.(target, previous, lastError);
        }
        return result;
      } catch (error) {
        if (isAbortError(error) || emitted || !isFallbackError(error)) throw error;
        lastError = error;
        this.failures.push({ model: target.model, error });
        if (i === this.targets.length - 1 && (await this.extend())) continue;
      }
    }

    this.syncOptions(0);
    throw this.aggregate(lastError);
  }

  override async complete(
    messages: ChatMessage[],
    opts: { signal?: AbortSignal; maxTokens?: number; model?: string } = {},
  ): Promise<string> {
    this.failures = [];
    const start = this.active;
    let lastError: unknown;

    for (let i = start; i < this.targets.length; i++) {
      const target = this.targets[i];
      const provider = this.providerFor(target);
      try {
        const result = await provider.complete(messages, opts);
        if (i !== this.active) {
          const previous = this.options.model;
          this.syncOptions(i);
          this.onSwitch?.(target, previous, lastError);
        }
        return result;
      } catch (error) {
        if (isAbortError(error) || !isFallbackError(error)) throw error;
        lastError = error;
        this.failures.push({ model: target.model, error });
        if (i === this.targets.length - 1 && (await this.extend())) continue;
      }
    }

    this.syncOptions(0);
    throw this.aggregate(lastError);
  }

  private resolve(target: FallbackTarget): ResolvedTarget {
    const resolved: ResolvedTarget = {
      model: target.model,
      baseUrl: (target.baseUrl ?? this.base.baseUrl).replace(/\/+$/, ""),
      apiKey: target.apiKey ?? this.base.apiKey,
    };
    if (target.context !== undefined) resolved.context = target.context;
    return resolved;
  }

  private addTarget(target: FallbackTarget): boolean {
    const resolved = this.resolve(target);
    if (resolved.model.trim().length === 0) return false;
    if (this.targets.some((candidate) => this.sameTarget(candidate, resolved))) return false;
    this.targets.push(resolved);
    return true;
  }

  private sameTarget(a: ResolvedTarget, b: ResolvedTarget): boolean {
    return a.model === b.model && a.baseUrl === b.baseUrl;
  }

  private dedupe(targets: ResolvedTarget[]): ResolvedTarget[] {
    const seen = new Set<string>();
    const result: ResolvedTarget[] = [];
    for (const target of targets) {
      const key = `${target.baseUrl}\u0000${target.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(target);
    }
    return result;
  }

  private providerFor(target: ResolvedTarget): Provider {
    return new Provider({
      ...this.base,
      model: target.model,
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
    });
  }

  private syncOptions(index: number): void {
    const target = this.targets[index];
    if (!target) return;
    this.active = index;
    this.options.model = target.model;
    this.options.baseUrl = target.baseUrl;
    this.options.apiKey = target.apiKey;
  }

  private async extend(): Promise<boolean> {
    if (!this.autoFallback || this.discovered || !this.discoverTargets) return false;
    this.discovered = true;
    let candidates: FallbackTarget[] = [];
    try {
      candidates = await this.discoverTargets();
    } catch {
      return false;
    }
    let added = false;
    for (const candidate of candidates) {
      if (this.addTarget(candidate)) added = true;
    }
    return added;
  }

  private aggregate(lastError: unknown): Error {
    if (this.failures.length <= 1) {
      return lastError instanceof Error
        ? lastError
        : new Error(String(lastError ?? "All models failed."));
    }
    const detail = this.failures
      .map(({ model, error }) => `${model}: ${fallbackMessage(error).slice(0, 160)}`)
      .join("; ");
    const message = `No model worked. Tried ${this.failures.length}: ${detail}`;
    if (lastError instanceof ProviderError) {
      return new ProviderError(message, {
        status: lastError.status,
        code: lastError.code,
        retryAfterMs: lastError.retryAfterMs,
        body: lastError.body,
      });
    }
    return new Error(message);
  }
}

/** Build the provider justcode uses, including configured and discovered fallbacks. */
export function createProvider(config: Config, onSwitch?: FallbackSwitchHandler): FallbackProvider {
  const primary: ProviderOptions = {
    baseUrl: config.baseUrl.replace(/\/+$/, ""),
    apiKey: config.apiKey,
    model: config.model,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
    maxRetries: config.maxRetries,
    reasoningEffort: config.reasoningEffort,
  };

  const fallbacks: FallbackTarget[] = [
    ...config.fallbackModels.map((model) => ({
      model,
      baseUrl: primary.baseUrl,
      apiKey: primary.apiKey,
    })),
    ...config.fallbacks,
  ];

  const discover = config.autoFallback
    ? async (): Promise<FallbackTarget[]> => {
        const probe = new Provider(primary);
        const models = await probe.listModels();
        const seen = new Set<string>([config.model, ...fallbacks.map((target) => target.model)]);
        // With a key, discovery only considers models that advertise themselves
        // as free, so a fallback never silently starts charging a paid model.
        // A keyless endpoint is normally local, where every model is free.
        const freeOnly = Boolean(primary.apiKey);
        return models
          .filter((model) => !seen.has(model.id))
          .filter((model) => !NON_CHAT_MODEL.test(model.id))
          .filter((model) => !freeOnly || /free/i.test(model.id))
          .slice(0, 6)
          .map((model) => ({
            model: model.id,
            baseUrl: primary.baseUrl,
            apiKey: primary.apiKey,
            context: model.context,
          }));
      }
    : undefined;

  return new FallbackProvider({
    ...primary,
    fallbacks,
    autoFallback: config.autoFallback,
    discover,
    onSwitch,
  });
}
