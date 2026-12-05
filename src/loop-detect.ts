import { createHash } from "node:crypto";
import type { ChatMessage } from "./types.ts";

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
    .join(",")}}`;
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, " ").slice(0, 500);
}

export interface LoopDetectorOptions {
  window: number;
  maxStall: number;
}

/** Detects repeated tool calls, repeated answers, and judge score stalls. */
export class LoopDetector {
  private window: number;
  private maxStall: number;
  private counts = new Map<string, number>();
  private order: string[] = [];
  private bestScore = -1;
  private stall = 0;
  private blockerCounts = new Map<string, number>();

  constructor(options: LoopDetectorOptions) {
    this.window = Math.max(2, Math.floor(options.window));
    this.maxStall = Math.max(1, Math.floor(options.maxStall));
  }

  reset(): void {
    this.counts.clear();
    this.order = [];
    this.bestScore = -1;
    this.stall = 0;
    this.blockerCounts.clear();
  }

  record(signature: string): number {
    const count = (this.counts.get(signature) ?? 0) + 1;
    this.counts.set(signature, count);
    this.order.push(signature);
    if (this.order.length > 200) {
      const removed = this.order.shift();
      if (removed) {
        const next = (this.counts.get(removed) ?? 1) - 1;
        if (next <= 0) this.counts.delete(removed);
        else this.counts.set(removed, next);
      }
    }
    return count;
  }

  /** Signature that reached the loop threshold, if any. */
  repeated(): string | undefined {
    for (const [signature, count] of this.counts) {
      if (count >= this.window) return signature;
    }
    return undefined;
  }

  /** Observe messages added by one agent turn. */
  observeMessages(messages: ChatMessage[]): string | undefined {
    const calls = new Map<string, { name: string; args: string }>();
    let repeated: string | undefined;
    for (const message of messages) {
      if (message.role === "assistant") {
        for (const call of message.tool_calls ?? []) {
          calls.set(call.id, { name: call.function.name, args: call.function.arguments });
        }
        if (!message.tool_calls?.length && message.content?.trim()) {
          const signature = `text:${digest(normalizeText(message.content))}`;
          if (this.record(signature) >= this.window) repeated ??= signature;
        }
      } else if (message.role === "tool" && message.tool_call_id) {
        const call = calls.get(message.tool_call_id);
        if (!call) continue;
        let args = call.args;
        try {
          args = stable(JSON.parse(call.args));
        } catch {
          // Keep the raw arguments.
        }
        const signature = `tool:${call.name}:${digest(args)}:${digest(message.content ?? "")}`;
        if (this.record(signature) >= this.window) repeated ??= signature;
      }
    }
    return repeated;
  }

  observeJudge(score: number, blockers: string[]): void {
    if (score <= this.bestScore + 0.001) this.stall++;
    else {
      this.bestScore = score;
      this.stall = 0;
    }
    for (const blocker of blockers) {
      const key = normalizeText(blocker);
      if (!key) continue;
      this.blockerCounts.set(key, (this.blockerCounts.get(key) ?? 0) + 1);
    }
  }

  get stalled(): boolean {
    return this.stall >= this.maxStall;
  }

  /** A blocker that keeps appearing with no score progress. */
  repeatingBlocker(): string | undefined {
    for (const [blocker, count] of this.blockerCounts) {
      if (count >= this.maxStall) return blocker;
    }
    return undefined;
  }

  get best(): number {
    return this.bestScore;
  }
}
