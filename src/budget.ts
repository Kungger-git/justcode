import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataDir, estimateCostWithPricing } from "./config.ts";
import type { Config, Pricing } from "./config.ts";
import { estimateTokens } from "./session.ts";
import type { ChatMessage, ToolSchema } from "./types.ts";

export interface CostEstimate {
  usd: number | undefined;
  inputTokens: number;
  outputTokens: number;
  models: string[];
  known: boolean;
}

export interface BudgetReservation {
  id: number;
  usd: number;
  label: string;
  unknown: boolean;
}

export interface ActualUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
}

export interface BudgetSnapshot {
  spent_usd: number;
  turn_spent_usd: number;
  reserved_usd: number;
  turn_reserved_usd: number;
  daily_spent_usd: number;
  session_cap_usd: number | null;
  turn_cap_usd: number | null;
  daily_cap_usd: number | null;
  remaining_session_usd: number | null;
  remaining_turn_usd: number | null;
  remaining_daily_usd: number | null;
  models: string[];
}

export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

interface Ledger {
  date: string;
  spent_usd: number;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function ledgerPath(): string {
  return path.join(dataDir(), "budget.json");
}

function readLedger(): Ledger | undefined {
  try {
    const file = ledgerPath();
    if (!existsSync(file)) return undefined;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Ledger;
    if (parsed && parsed.date === today() && Number.isFinite(parsed.spent_usd)) {
      return parsed;
    }
  } catch {
    // A missing or corrupt ledger is a fresh day.
  }
  return undefined;
}

function writeLedger(spentUsd: number): void {
  try {
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(ledgerPath(), JSON.stringify({ date: today(), spent_usd: spentUsd }), {
      mode: 0o600,
    });
  } catch {
    // The in-memory cap still works when the ledger cannot be written.
  }
}

function maxPricing(prices: Array<Pricing | undefined>): Pricing | undefined {
  if (prices.length === 0 || prices.some((entry) => entry === undefined)) return undefined;
  const known = prices as Pricing[];
  return {
    input: Math.max(...known.map((entry) => entry.input)),
    output: Math.max(...known.map((entry) => entry.output)),
    cacheRead: Math.max(...known.map((entry) => entry.cacheRead ?? entry.input)),
    cacheWrite: Math.max(...known.map((entry) => entry.cacheWrite ?? entry.input)),
  };
}

function formatUsd(value: number): string {
  if (value === 0) return "$0";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

/**
 * Tracks actual spend, reserves worst-case estimates before each request, and
 * enforces session/turn/daily caps. Reservations make concurrent subagents
 * unable to collectively overshoot a cap.
 */
export class BudgetManager {
  private config: Config;
  private pricingFor: (model: string) => Pricing | undefined;
  private models: string[];
  private onNotice?: (text: string) => void;
  private spentUsd = 0;
  private turnSpentUsd = 0;
  private reservedUsd = 0;
  private turnReservedUsd = 0;
  private dailySpentUsd = 0;
  private nextReservation = 1;
  private warnedUnknown = false;

  constructor(
    config: Config,
    pricingFor: (model: string) => Pricing | undefined,
    models: string[] = [config.model],
    onNotice?: (text: string) => void,
  ) {
    this.config = config;
    this.pricingFor = pricingFor;
    this.models = models.length > 0 ? [...models] : [config.model];
    this.onNotice = onNotice;
    if (config.budget.dailyUsd !== undefined) {
      this.dailySpentUsd = readLedger()?.spent_usd ?? 0;
    }
  }

  setModels(models: string[]): void {
    this.models = models.length > 0 ? [...models] : [this.config.model];
  }

  /** Replace session spend when loading a saved session. */
  resetSessionSpend(usd: number): void {
    this.spentUsd = Math.max(0, usd);
    this.reservedUsd = 0;
    this.turnSpentUsd = 0;
    this.turnReservedUsd = 0;
    this.warnedUnknown = false;
  }

  /** Keep in-memory spend at least as high as the persisted total. */
  syncSessionSpend(usd: number): void {
    this.spentUsd = Math.max(this.spentUsd, Math.max(0, usd));
  }

  beginTurn(): void {
    this.turnSpentUsd = 0;
    this.turnReservedUsd = 0;
    this.warnedUnknown = false;
  }

  /** Pick up today's persisted spend when a daily cap is enabled later. */
  syncDailySpend(): void {
    if (this.config.budget.dailyUsd === undefined) return;
    this.dailySpentUsd = Math.max(this.dailySpentUsd, readLedger()?.spent_usd ?? 0);
  }

  get turnCostUsd(): number {
    return this.turnSpentUsd;
  }

  get hasCaps(): boolean {
    return (
      this.config.budget.sessionUsd !== undefined ||
      this.config.budget.turnUsd !== undefined ||
      this.config.budget.dailyUsd !== undefined
    );
  }

  estimate(
    messages: ChatMessage[],
    tools: ToolSchema[] | string = "",
    models: string[] = this.models,
  ): CostEstimate {
    const toolText = typeof tools === "string" ? tools : JSON.stringify(tools);
    const inputTokens = estimateTokens(messages) + Math.ceil(toolText.length / 4);
    const outputTokens =
      this.config.budget.estimate === "expected"
        ? (this.config.budget.expectedOutputTokens ??
          Math.min(this.config.maxTokens, 1_500))
        : this.config.maxTokens;
    const active = models.length > 0 ? models : [this.config.model];
    const prices = active.map((model) => this.pricingFor(model));
    const pricing = maxPricing(prices);
    const usd = estimateCostWithPricing(pricing, inputTokens, outputTokens);
    return {
      usd,
      inputTokens,
      outputTokens,
      models: active,
      known: usd !== undefined,
    };
  }

  describe(estimate: CostEstimate): string {
    const amount = estimate.usd === undefined ? "unknown" : `up to ${formatUsd(estimate.usd)}`;
    const caps: string[] = [];
    if (this.config.budget.sessionUsd !== undefined) {
      caps.push(`session ${formatUsd(this.spentUsd)}/${formatUsd(this.config.budget.sessionUsd)}`);
    }
    if (this.config.budget.turnUsd !== undefined) {
      caps.push(`turn ${formatUsd(this.turnSpentUsd)}/${formatUsd(this.config.budget.turnUsd)}`);
    }
    return `Estimated request cost ${amount}${caps.length > 0 ? ` · ${caps.join(" · ")}` : ""}`;
  }

  /**
   * Check the estimate against every cap and reserve it. The reservation must
   * be settled or released by the caller.
   */
  reserve(estimate: CostEstimate, label: string): BudgetReservation {
    if (!this.hasCaps) {
      return {
        id: this.nextReservation++,
        usd: 0,
        label,
        unknown: !estimate.known,
      };
    }
    if (!estimate.known) {
      if (this.config.budget.unknownPricing === "block") {
        throw new BudgetExceededError(
          `Cannot enforce the spend cap for ${label}: pricing for ${estimate.models.join(", ")} is unknown. ` +
            "Set `pricing` in the config, or use budget.unknownPricing = \"warn\".",
        );
      }
      if (!this.warnedUnknown) {
        this.warnedUnknown = true;
        this.onNotice?.(
          `Spend cap cannot be enforced for ${label} because pricing is unknown. ` +
            "Set `pricing` in the config for a hard cap.",
        );
      }
    }

    const amount = estimate.usd ?? 0;
    if (this.config.budget.sessionUsd !== undefined) {
      const projected = this.spentUsd + this.reservedUsd + amount;
      if (projected > this.config.budget.sessionUsd + 1e-9) {
        throw new BudgetExceededError(
          `Session spend cap reached: projected ${formatUsd(projected)} exceeds ` +
            `${formatUsd(this.config.budget.sessionUsd)}. Spend ${formatUsd(this.spentUsd)} so far.`,
        );
      }
    }
    if (this.config.budget.turnUsd !== undefined) {
      const projected = this.turnSpentUsd + this.turnReservedUsd + amount;
      if (projected > this.config.budget.turnUsd + 1e-9) {
        throw new BudgetExceededError(
          `Turn spend cap reached: projected ${formatUsd(projected)} exceeds ` +
            `${formatUsd(this.config.budget.turnUsd)}.`,
        );
      }
    }
    if (this.config.budget.dailyUsd !== undefined) {
      const projected = this.dailySpentUsd + this.reservedUsd + amount;
      if (projected > this.config.budget.dailyUsd + 1e-9) {
        throw new BudgetExceededError(
          `Daily spend cap reached: projected ${formatUsd(projected)} exceeds ` +
            `${formatUsd(this.config.budget.dailyUsd)}.`,
        );
      }
    }

    const reservation: BudgetReservation = {
      id: this.nextReservation++,
      usd: amount,
      label,
      unknown: !estimate.known,
    };
    if (this.config.budget.reserve) {
      this.reservedUsd += amount;
      this.turnReservedUsd += amount;
    }
    return reservation;
  }

  release(reservation: BudgetReservation | undefined): void {
    if (!reservation || !this.config.budget.reserve) return;
    this.reservedUsd = Math.max(0, this.reservedUsd - reservation.usd);
    this.turnReservedUsd = Math.max(0, this.turnReservedUsd - reservation.usd);
  }

  /** Settle a reservation with the provider's actual usage. */
  settle(
    reservation: BudgetReservation | undefined,
    usage: ActualUsage | undefined,
  ): number | undefined {
    this.release(reservation);
    if (!usage) {
      // Without reported usage the reservation is the only safe number we have.
      if (!reservation || reservation.usd <= 0) return undefined;
      this.spentUsd += reservation.usd;
      this.turnSpentUsd += reservation.usd;
      this.dailySpentUsd += reservation.usd;
      if (this.config.budget.dailyUsd !== undefined) writeLedger(this.dailySpentUsd);
      return reservation.usd;
    }
    const pricing = this.pricingFor(usage.model);
    const measured = estimateCostWithPricing(pricing, usage.inputTokens, usage.outputTokens, {
      cachedInputTokens: usage.cachedInputTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
    });
    // If pricing disappeared between the estimate and the response, charge the
    // reserved worst case so the cap cannot silently drift upward.
    const cost =
      measured === undefined && reservation && reservation.usd > 0
        ? reservation.usd
        : measured;
    if (cost === undefined) return undefined;
    this.spentUsd += cost;
    this.turnSpentUsd += cost;
    this.dailySpentUsd += cost;
    if (this.config.budget.dailyUsd !== undefined) writeLedger(this.dailySpentUsd);
    return cost;
  }

  /** Charge an approximate cost for non-streaming side calls. */
  charge(model: string, inputTokens: number, outputTokens: number): number | undefined {
    const pricing = this.pricingFor(model);
    const cost = estimateCostWithPricing(pricing, inputTokens, outputTokens);
    if (cost === undefined) return undefined;
    this.spentUsd += cost;
    this.turnSpentUsd += cost;
    this.dailySpentUsd += cost;
    if (this.config.budget.dailyUsd !== undefined) writeLedger(this.dailySpentUsd);
    return cost;
  }

  snapshot(): BudgetSnapshot {
    const remaining = (cap: number | undefined, spent: number): number | null =>
      cap === undefined ? null : Math.max(0, cap - spent - this.reservedUsd);
    return {
      spent_usd: this.spentUsd,
      turn_spent_usd: this.turnSpentUsd,
      reserved_usd: this.reservedUsd,
      turn_reserved_usd: this.turnReservedUsd,
      daily_spent_usd: this.dailySpentUsd,
      session_cap_usd: this.config.budget.sessionUsd ?? null,
      turn_cap_usd: this.config.budget.turnUsd ?? null,
      daily_cap_usd: this.config.budget.dailyUsd ?? null,
      remaining_session_usd: remaining(this.config.budget.sessionUsd, this.spentUsd),
      remaining_turn_usd: remaining(this.config.budget.turnUsd, this.turnSpentUsd),
      remaining_daily_usd: remaining(this.config.budget.dailyUsd, this.dailySpentUsd),
      models: [...this.models],
    };
  }
}
