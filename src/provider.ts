import { isOpenRouter } from "./config.ts";
import type { Config, Pricing, ReasoningEffort } from "./config.ts";
import {
  ProviderError,
  formatDuration,
  isAbortError,
  isTimeoutError,
} from "./errors.ts";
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

  constructor(options: ProviderOptions) {
    this.options = options;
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
    this.options.model = model;
    this.adapterOptions.model = model;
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

  async stream(request: StreamRequest): Promise<StreamResult> {
    const retries = Math.max(0, this.options.maxRetries);
    let emitted = false;
    const tracked: AdapterRequest = {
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

    for (let attempt = 0; ; attempt++) {
      try {
        return await this.adapter.stream(tracked);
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
        const wait =
          error instanceof ProviderError && error.retryAfterMs !== undefined
            ? `provider asked to wait ${formatDuration(delay)}`
            : `retrying in ${formatDuration(delay)}`;
        const notice = `Request failed (${error instanceof Error ? error.message : String(error)}). ${wait}…`;
        if (this.options.onNotice) this.options.onNotice(notice);
        else process.stderr.write(`\n\x1b[33m${notice}\x1b[0m\n`);
        await sleep(delay, request.signal);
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
    return this.adapter.complete(messages, opts);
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
  });
}

/** Re-exported so callers can inspect the protocol without importing internals. */
export function providerProtocol(baseUrl: string, override?: ProviderKind): ProviderKind {
  return selectAdapterKind(baseUrl, override);
}

/** Kept for older tests that imported this helper. */
export function supportsOpenRouterCache(baseUrl: string, model: string): boolean {
  if (!isOpenRouter(baseUrl)) return false;
  const lower = model.toLowerCase();
  return (
    lower.includes("anthropic") ||
    lower.includes("claude") ||
    lower.includes("gemini") ||
    lower.includes("google")
  );
}

export type { Pricing };
