import type { Config, Pricing, ReasoningEffort } from "../config.ts";
import type { ModelInfo } from "../models/types.ts";
import type { ChatMessage, StreamResult, ToolSchema } from "../types.ts";

export type ProviderKind = "openai-chat" | "anthropic" | "openai-responses";

export interface AdapterOptions {
  baseUrl: string;
  apiKey?: string | undefined;
  model: string;
  maxTokens: number;
  temperature: number;
  reasoningEffort?: ReasoningEffort | undefined;
  roundTripReasoning?: boolean;
  /** Stable id sent to OpenRouter so provider routing stays sticky. */
  sessionId?: string;
  idleTimeoutMs?: number;
}

export interface AdapterRequest {
  messages: ChatMessage[];
  tools?: ToolSchema[];
  signal?: AbortSignal;
  model?: string;
  onText?: (text: string) => void;
  onReasoning?: (text: string) => void;
  onToolCall?: (name: string) => void;
}

export interface ProviderAdapter {
  kind: ProviderKind;
  stream(request: AdapterRequest): Promise<StreamResult>;
  complete(
    messages: ChatMessage[],
    options?: { signal?: AbortSignal; maxTokens?: number; model?: string },
  ): Promise<string>;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
}

export interface ProviderConfigLike {
  config: Config;
  pricing?: Pricing;
}

export function endpoint(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${suffix.replace(/^\/+/, "")}`;
}
