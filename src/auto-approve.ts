import { createHash } from "node:crypto";
import type { BudgetManager } from "./budget.ts";
import type { AutoApproveConfig, Config } from "./config.ts";
import type { Provider } from "./provider.ts";
import type { ChatMessage } from "./types.ts";

export type RiskLevel = "low" | "medium" | "high";

export interface RiskVerdict {
  risk: RiskLevel;
  reason: string;
  model: string;
  cached: boolean;
  automatic: boolean;
}

interface CacheEntry {
  verdict: RiskVerdict;
}

const RISK_ORDER: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2 };

const SYSTEM_PROMPT = [
  "You are a security classifier for a terminal coding agent.",
  "Decide whether a proposed tool call is safe to run without asking the user.",
  "Low risk: read-only inspection, local builds, tests, formatters, linters, and other ordinary workspace commands.",
  "Medium risk: commands that write outside the workspace, install packages, use the network to upload, or have broad but reversible effects.",
  "High risk: deletion, credential access, sudo, force pushes, publishing, system configuration, destructive database or cloud commands, or obfuscated/chained commands.",
  'Reply with exactly one JSON object: {"risk":"low|medium|high","reason":"short reason"}.',
  "Do not include Markdown or any surrounding text.",
].join("\n");

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseVerdict(text: string): { risk: RiskLevel; reason: string } | undefined {
  const trimmed = text.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const item = parsed as Record<string, unknown>;
    const risk = item.risk;
    if (risk !== "low" && risk !== "medium" && risk !== "high") return undefined;
    return {
      risk,
      reason: typeof item.reason === "string" ? item.reason.trim().slice(0, 300) : "",
    };
  } catch {
    return undefined;
  }
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stable(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Classifies ask-level tool calls for the `auto` permission mode. */
export class RiskClassifier {
  private readonly config: AutoApproveConfig;
  private readonly provider: Provider;
  private readonly fallbackModel: string;
  private readonly budget?: BudgetManager;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(config: Config, provider: Provider, budget?: BudgetManager) {
    this.config = config.autoApprove;
    this.provider = provider;
    this.budget = budget;
    this.fallbackModel = config.autoApprove.model || config.smallModel || config.model;
  }

  get model(): string {
    return this.fallbackModel;
  }

  handles(toolName: string): boolean {
    return this.config.tools.includes(toolName);
  }

  /** A verdict of `undefined` means the classifier could not decide; callers ask. */
  async classify(
    toolName: string,
    args: Record<string, unknown>,
    summary: string,
    signal?: AbortSignal,
  ): Promise<RiskVerdict | undefined> {
    if (!this.handles(toolName)) return undefined;
    const key = createHash("sha256")
      .update(`${toolName}\0${stable(args)}`)
      .digest("hex");
    const cached = this.cache.get(key);
    if (cached) return { ...cached.verdict, cached: true };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    timer.unref?.();
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const messages: ChatMessage[] = [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            `Tool: ${toolName}`,
            `Summary: ${summary || "(none)"}`,
            "Arguments:",
            JSON.stringify(args, null, 2).slice(0, 8_000),
          ].join("\n"),
        },
      ];
      const estimate = this.budget?.estimate(messages, "", [this.fallbackModel]);
      const reservation = estimate
        ? this.budget?.reserve(estimate, "risk classifier")
        : undefined;
      let reply: string;
      try {
        reply = await this.provider.complete(messages, {
          model: this.fallbackModel,
          maxTokens: 160,
          signal: controller.signal,
        });
        if (this.budget) {
          this.budget.release(reservation);
          this.budget.charge(
            this.fallbackModel,
            estimate?.inputTokens ?? 0,
            Math.max(1, Math.ceil(reply.length / 4)),
          );
        }
      } catch (error) {
        this.budget?.release(reservation);
        throw error;
      }
      const parsed = parseVerdict(reply);
      if (!parsed) return undefined;
      const verdict: RiskVerdict = {
        ...parsed,
        model: this.fallbackModel,
        cached: false,
        automatic: false,
      };
      this.cache.set(key, { verdict });
      return verdict;
    } catch {
      // Timeouts, aborts, and provider failures must fail closed.
      return undefined;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  allows(verdict: RiskVerdict | undefined): boolean {
    if (!verdict) return false;
    return RISK_ORDER[verdict.risk] <= RISK_ORDER[this.config.maxRisk];
  }

  describe(verdict: RiskVerdict): string {
    return `${verdict.risk} risk (${verdict.model}): ${verdict.reason || "no reason given"}`;
  }

  stats(): { model: string; maxRisk: RiskLevel; tools: string[]; cached: number } {
    return {
      model: this.fallbackModel,
      maxRisk: this.config.maxRisk,
      tools: [...this.config.tools],
      cached: this.cache.size,
    };
  }
}

export { messageOf as autoApproveError };
