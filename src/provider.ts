import type { Config, Pricing, ReasoningEffort } from "./config.ts";
import {
  ProviderError,
  formatDuration,
  isAbortError,
  isTimeoutError,
} from "./errors.ts";
import { isRunaiBaseUrl } from "./models/local.ts";
import { parsePricing } from "./models/parse.ts";
import type { ModelInfo } from "./models/types.ts";
import type { ChatMessage, StreamResult, ToolSchema } from "./types.ts";
import { sleep, splitSseEvents, sseData } from "./providers/http.ts";
import { createAnthropicAdapter } from "./providers/anthropic.ts";
import { createOpenAIChatAdapter, toWireMessages } from "./providers/openai-chat.ts";
import { createOpenAIResponsesAdapter } from "./providers/openai-responses.ts";
import { selectAdapterKind } from "./providers/select.ts";
import type {
  AdapterOptions,
  AdapterRequest,
  ProviderAdapter,
  ProviderKind,
} from "./providers/types.ts";

export type { ProviderKind };
export { parsePricing as parseModelPricing, splitSseEvents, sseData, toWireMessages };

export interface ProviderOptions {
  baseUrl: string;
  /** Optional bearer token. Omit for endpoints that do not require one. */
  apiKey?: string | undefined;
  model: string;
  maxTokens: number;
  temperature: number;
  maxRetries: number;
  reasoningEffort?: ReasoningEffort | undefined;
  /** Force a protocol instead of picking one from the base URL. */
  provider?: ProviderKind | undefined;
  /** Return provider reasoning blocks on follow-up turns. */
  roundTripReasoning?: boolean;
  /** Abort a streaming request after this many milliseconds without data. */
  idleTimeoutMs?: number;
  /** Receive retry notices instead of writing them to stderr. */
  onNotice?: (text: string) => void;
  /** Stable id sent to OpenRouter so provider routing stays sticky. */
  sessionId?: string;
  /** Wait for a 429 Retry-After window and resume instead of failing. */
  autoResumeRateLimits?: boolean;
  /** Longest rate-limit reset we will wait for (default six hours). */
  maxRateLimitWaitMs?: number;
  /** Models to try after the active model, weakest to strongest. */
  fallbackChain?: string[];
  /** Try the next model when a request fails before any output is emitted. */
  fallbackOnError?: boolean;
  /** Maximum number of model switches in one provider lifetime. */
  maxFallbacks?: number;
  /** Called when the active model changes. */
  onModelSwitch?: (from: string, to: string, reason: string) => void;
}

/** Backwards-compatible shape for callers that only need model metadata. */
export interface ModelListing extends ModelInfo {
  context?: number;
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

function isRetryableStatus(status: number | undefined): boolean {
  return status === 408 || status === 409 || status === 429 || (status !== undefined && status >= 500);
}

function createAdapter(kind: ProviderKind, options: AdapterOptions): ProviderAdapter {
  switch (kind) {
    case "anthropic":
      return createAnthropicAdapter(options);
    case "openai-responses":
      return createOpenAIResponsesAdapter(options);
    default:
      return createOpenAIChatAdapter(options);
  }
}

export class Provider {
  options: ProviderOptions;
  readonly kind: ProviderKind;
  private adapterOptions: AdapterOptions;
  private adapter: ProviderAdapter;
  private baseModel: string;
  private chain: string[];
  private chainIndex = 0;
  private fallbackCount = 0;
  private readonly fallbackOnError: boolean;
  private readonly maxFallbacks: number;

  constructor(options: ProviderOptions) {
    this.options = options;
    this.baseModel = options.model;
    this.chain = [options.model, ...(options.fallbackChain ?? [])].filter(
      (model, index, all) => model.trim().length > 0 && all.indexOf(model) === index,
    );
    this.fallbackOnError = options.fallbackOnError !== false;
    this.maxFallbacks = Math.max(0, Math.floor(options.maxFallbacks ?? 3));
    this.kind = selectAdapterKind(options.baseUrl, options.provider);
    this.adapterOptions = {
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      model: options.model,
      maxTokens: options.maxTokens,
      temperature: options.temperature,
      reasoningEffort: options.reasoningEffort,
      roundTripReasoning: options.roundTripReasoning,
      sessionId: options.sessionId,
      idleTimeoutMs: options.idleTimeoutMs,
    };
    this.adapter = createAdapter(this.kind, this.adapterOptions);
  }

  /** Keep the active model in sync with the rest of the app. */
  setModel(model: string): void {
    this.baseModel = model;
    this.chain = [model, ...(this.options.fallbackChain ?? [])].filter(
      (entry, index, all) => entry.trim().length > 0 && all.indexOf(entry) === index,
    );
    this.chainIndex = 0;
    this.fallbackCount = 0;
    this.applyModel(model);
  }

  private applyModel(model: string): void {
    this.options.model = model;
    this.adapterOptions.model = model;
  }

  /** Models that may still serve the current request. */
  chainModels(): string[] {
    return this.chain.slice(this.chainIndex);
  }

  /** The model currently serving requests. */
  get modelId(): string {
    return this.options.model;
  }

  /** Replace the fallback chain while keeping the active model. */
  setFallbackChain(chain: string[]): void {
    this.options.fallbackChain = [...chain];
    this.chain = [this.baseModel, ...chain].filter(
      (entry, index, all) => entry.trim().length > 0 && all.indexOf(entry) === index,
    );
    this.chainIndex = Math.min(this.chainIndex, this.chain.length - 1);
    this.fallbackCount = 0;
    if (this.options.model !== this.chain[this.chainIndex]) {
      this.chainIndex = 0;
      this.applyModel(this.baseModel);
    }
  }

  get fallbackEnabled(): boolean {
    return this.fallbackOnError && this.chain.length > 1;
  }

  /** A chain exists, even if provider errors should not trigger it. */
  get hasFallback(): boolean {
    return this.chain.length > 1;
  }

  /**
   * Move to the next model in the chain. Returns false when the chain is
   * exhausted or the escalation budget is spent.
   */
  escalate(reason: string): boolean {
    if (this.chainIndex >= this.chain.length - 1) return false;
    if (this.fallbackCount >= this.maxFallbacks) return false;
    const from = this.options.model;
    this.chainIndex += 1;
    this.fallbackCount += 1;
    const to = this.chain[this.chainIndex];
    this.applyModel(to);
    this.options.onModelSwitch?.(from, to, reason);
    this.options.onNotice?.(`Escalated to ${to} (${reason}).`);
    return true;
  }

  /** Restore the model that was active before this turn's escalations. */
  restoreBaseModel(): void {
    this.fallbackCount = 0;
    if (this.chainIndex === 0) return;
    this.chainIndex = 0;
    this.applyModel(this.baseModel);
  }

  get baseModelId(): string {
    return this.baseModel;
  }

  /** Keep the OpenRouter routing id in sync with the active session. */
  setSessionId(sessionId: string): void {
    this.options.sessionId = sessionId;
    this.adapterOptions.sessionId = sessionId;
  }

  /** Change how much reasoning the model is asked to produce, if supported. */
  setReasoningEffort(effort: ReasoningEffort | undefined): void {
    this.options.reasoningEffort = effort;
    this.adapterOptions.reasoningEffort = effort;
  }

  setRoundTripReasoning(enabled: boolean): void {
    this.options.roundTripReasoning = enabled;
    this.adapterOptions.roundTripReasoning = enabled;
  }

  /** Route retry messages through the UI instead of stderr. */
  setNoticeHandler(handler: ((text: string) => void) | undefined): void {
    this.options.onNotice = handler;
  }

  private async streamModel(
    request: StreamRequest,
    onEmitted: () => void,
  ): Promise<StreamResult> {
    const retries = Math.max(0, this.options.maxRetries);
    let emitted = false;
    const tracked: AdapterRequest = {
      ...request,
      onText: (text) => {
        emitted = true;
        onEmitted();
        request.onText?.(text);
      },
      onReasoning: (text) => {
        emitted = true;
        onEmitted();
        request.onReasoning?.(text);
      },
      onToolCall: (name) => {
        emitted = true;
        onEmitted();
        request.onToolCall?.(name);
      },
    };

    const autoResume = this.options.autoResumeRateLimits !== false;
    const maxRateLimitWait = this.options.maxRateLimitWaitMs ?? 6 * 60 * 60 * 1000;
    let rateLimitResumes = 0;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.adapter.stream(tracked);
      } catch (error) {
        if (isAbortError(error) || request.signal?.aborted) throw error;
        const failure = error instanceof ProviderError ? error : undefined;
        const retryable =
          failure?.code !== "local-no-output" &&
          (failure
            ? isRetryableStatus(failure.status) || failure.status === undefined
            : error instanceof TypeError || isTimeoutError(error));

        const rateLimited =
          failure !== undefined &&
          failure.status === 429 &&
          failure.retryAfterMs !== undefined;
        if (
          rateLimited &&
          autoResume &&
          !emitted &&
          rateLimitResumes < 5 &&
          failure.retryAfterMs! <= maxRateLimitWait
        ) {
          rateLimitResumes++;
          const delay = Math.max(failure.retryAfterMs!, 500);
          const reset = new Date(Date.now() + delay).toLocaleTimeString();
          const notice =
            `Rate limited. Resuming automatically at ${reset} (${formatDuration(delay)}).`;
          if (this.options.onNotice) this.options.onNotice(notice);
          else process.stderr.write(`\n\x1b[33m${notice}\x1b[0m\n`);
          await sleep(delay, request.signal);
          continue;
        }

        if (!retryable || emitted || attempt >= retries) throw error;

        let delay: number;
        if (failure?.retryAfterMs !== undefined) {
          if (failure.retryAfterMs > maxRateLimitWait) throw error;
          delay = Math.max(failure.retryAfterMs, 500);
        } else {
          delay = Math.min(1000 * 2 ** attempt, 15_000) + Math.floor(Math.random() * 400);
        }
        const wait =
          failure?.retryAfterMs !== undefined
            ? `provider asked to wait ${formatDuration(delay)}`
            : `retrying in ${formatDuration(delay)}`;
        const notice = `Request failed (${error instanceof Error ? error.message : String(error)}). ${wait}…`;
        if (this.options.onNotice) this.options.onNotice(notice);
        else process.stderr.write(`\n\x1b[33m${notice}\x1b[0m\n`);
        await sleep(delay, request.signal);
      }
    }
  }

  async stream(request: StreamRequest): Promise<StreamResult> {
    let fallbacks = 0;
    for (;;) {
      let emitted = false;
      try {
        return await this.streamModel(request, () => {
          emitted = true;
        });
      } catch (error) {
        if (isAbortError(error) || request.signal?.aborted) throw error;
        if (emitted || !this.fallbackEnabled) throw error;
        if (fallbacks >= this.maxFallbacks) throw error;
        const reason = error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200);
        if (!this.escalate(`request failed: ${reason}`)) throw error;
        fallbacks++;
      }
    }
  }

  /** List models advertised by the endpoint. */
  async listModels(signal?: AbortSignal): Promise<ModelListing[]> {
    const models = await this.adapter.listModels(signal);
    return models.map((model) => ({
      ...model,
      context: model.contextWindow ?? model.context,
    }));
  }

  /** One-shot non-streaming completion, used for compaction and titles. */
  async complete(
    messages: ChatMessage[],
    opts: { signal?: AbortSignal; maxTokens?: number; model?: string } = {},
  ): Promise<string> {
    let fallbacks = 0;
    for (;;) {
      try {
        return await this.adapter.complete(messages, opts);
      } catch (error) {
        if (isAbortError(error) || opts.signal?.aborted) throw error;
        if (!this.fallbackEnabled || fallbacks >= this.maxFallbacks) throw error;
        const reason = error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200);
        if (!this.escalate(`completion failed: ${reason}`)) throw error;
        fallbacks++;
      }
    }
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
    provider: config.provider,
    roundTripReasoning: config.roundTripReasoning,
    fallbackChain: config.fallback.chain,
    fallbackOnError: config.fallback.onProviderError,
    maxFallbacks: config.fallback.maxEscalations,
    // runai loads GGUF weights on demand, which can exceed the default
    // 90-second first-byte timeout for large models.
    idleTimeoutMs: isRunaiBaseUrl(config.baseUrl) ? 600_000 : undefined,
  });
}

/** Re-exported so callers can inspect prices without importing config. */
export type { Pricing };
