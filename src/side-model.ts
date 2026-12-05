import { applyProfile } from "./config.ts";
import type { Config } from "./config.ts";
import type { BudgetManager } from "./budget.ts";
import { createProvider } from "./provider.ts";
import type { Provider } from "./provider.ts";
import type { ChatMessage } from "./types.ts";

/** Build a provider for a critic/judge model, optionally using a profile. */
export function createSideProvider(
  config: Config,
  model: string,
  profileName?: string,
): Provider {
  const sideConfig: Config = {
    ...config,
    model,
    fallback: { ...config.fallback, chain: [] },
  };
  if (profileName) applyProfile(sideConfig, profileName);
  sideConfig.model = model;
  return createProvider(sideConfig);
}

export interface SideCallOptions {
  provider: Provider;
  model: string;
  system: string;
  user: string;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  budget?: BudgetManager;
  purpose?: string;
}

function timeoutError(ms: number): Error {
  const error = new Error(`Side model call timed out after ${ms}ms.`);
  error.name = "TimeoutError";
  return error;
}

/**
 * Call a side model once and return a parsed JSON object. Side calls are
 * charged against the same budget as the main agent.
 */
export async function callJsonModel(options: SideCallOptions): Promise<Record<string, unknown>> {
  const messages: ChatMessage[] = [
    { role: "system", content: options.system },
    { role: "user", content: options.user },
  ];
  const maxTokens = options.maxTokens ?? 2_000;
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  const timer =
    options.timeoutMs && options.timeoutMs > 0
      ? setTimeout(() => controller.abort(timeoutError(options.timeoutMs!)), options.timeoutMs)
      : undefined;
  const purpose = options.purpose ?? "side model call";
  const estimate = options.budget?.estimate(messages, "", [options.model]);
  const reservation =
    estimate && options.budget ? options.budget.reserve(estimate, purpose) : undefined;

  let text = "";
  try {
    text = await options.provider.complete(messages, {
      signal: controller.signal,
      maxTokens,
      model: options.model,
    });
    if (controller.signal.aborted) throw timeoutError(options.timeoutMs ?? 0);
    const outputTokens = Math.max(1, Math.ceil(text.length / 4));
    if (options.budget) {
      options.budget.release(reservation);
      options.budget.charge(options.model, estimate?.inputTokens ?? 0, outputTokens);
    }
  } catch (error) {
    options.budget?.release(reservation);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }

  return extractJsonObject(text);
}

/** Parse a JSON object from plain text, a fenced block, or surrounded prose. */
export function extractJsonObject(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced) candidates.push(fenced[1].trim());
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(trimmed.slice(first, last + 1));

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error(`Side model did not return a JSON object: ${trimmed.slice(0, 300)}`);
}

export function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter(Boolean);
}

export function numberInRange(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}
