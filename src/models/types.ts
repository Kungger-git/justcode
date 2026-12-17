import type { Pricing, ProviderKind } from "../config.ts";

export type ModelCapability =
  | "tools"
  | "reasoning"
  | "vision"
  | "streaming"
  | "cache"
  | "structured-output";

export interface ModelInfo {
  id: string;
  name?: string;
  contextWindow?: number;
  /** Compatibility alias used by older callers. */
  context?: number;
  maxOutputTokens?: number;
  pricing?: Pricing;
  capabilities: Partial<Record<ModelCapability, boolean>>;
  /** Protocol the endpoint speaks, when known. */
  provider?: ProviderKind;
  /** Where this record came from. */
  source?: "network" | "cache" | "fallback" | "local";
  /** Absolute path for models discovered on disk. */
  localPath?: string;
  fetchedAt?: number;
}

export function hasCapability(model: ModelInfo | undefined, capability: ModelCapability): boolean {
  return model?.capabilities[capability] === true;
}
