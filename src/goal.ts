import type { BudgetManager } from "./budget.ts";
import type { Config } from "./config.ts";
import { callJsonModel, numberInRange, stringList } from "./side-model.ts";
import type { Provider } from "./provider.ts";

export type GoalStatus = "idle" | "running" | "done" | "stopped" | "failed";

export interface JudgeResult {
  done: boolean;
  score: number;
  blockers: string[];
  next: string;
  evidence: string[];
}

export interface GoalHistoryEntry {
  iteration: number;
  score: number;
  done: boolean;
  blockers: string[];
  at: number;
}

export interface GoalState {
  objective: string;
  status: GoalStatus;
  iteration: number;
  maxIterations: number;
  bestScore: number;
  lastJudge?: JudgeResult;
  startedAt: number;
  updatedAt: number;
  history: GoalHistoryEntry[];
  error?: string;
}

export interface JudgeContext {
  transcript: string;
  diff?: string;
  tests?: string;
  todos?: string[];
}

export interface JudgeOptions {
  provider: Provider;
  model: string;
  config: Config;
  budget?: BudgetManager;
  objective: string;
  iteration: number;
  context: JudgeContext;
  signal?: AbortSignal;
}

const JUDGE_SYSTEM = [
  "You are the independent judge for an autonomous coding goal.",
  "Decide whether the goal is actually complete based on evidence, not on the assistant's claims.",
  "Return ONLY a JSON object with this shape:",
  '{"done":true|false,"score":0.0,"blockers":["..."],"next":"...","evidence":["..."]}',
  "score is progress from 0 to 1. next is a concrete instruction for the next turn when done is false.",
  "If the same blockers keep appearing, say so explicitly.",
].join("\n");

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… truncated`;
}

export function createGoalState(
  objective: string,
  maxIterations: number,
): GoalState {
  const now = Date.now();
  return {
    objective,
    status: "running",
    iteration: 0,
    maxIterations,
    bestScore: 0,
    startedAt: now,
    updatedAt: now,
    history: [],
  };
}

export function goalPrompt(objective: string): string {
  return [
    `Work autonomously toward this goal:\n${objective}`,
    "",
    "Inspect the repository, make the necessary changes, and run the relevant tests or checks.",
    "Do not stop at a plan unless you are blocked. When you believe the goal is complete, summarize the evidence.",
  ].join("\n");
}

export function followUpPrompt(judge: JudgeResult): string {
  return [
    "The independent judge says the goal is not complete yet.",
    judge.blockers.length > 0
      ? `Blockers:\n${judge.blockers.map((entry) => `- ${entry}`).join("\n")}`
      : "",
    judge.next ? `Next step:\n${judge.next}` : "Continue working toward the goal.",
    "",
    "Address the blockers, verify the result, then summarize what changed.",
  ]
    .filter(Boolean)
    .join("\n");
}

export function isTestCommand(command: string): boolean {
  return /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\bpytest\b|\bpython\s+-m\s+(?:pytest|unittest)\b|\bgo\s+test\b|\bcargo\s+test\b|\bmake\s+(?:test|check)\b|\bjest\b|\bvitest\b|\bmocha\b|\brspec\b|\bphpunit\b|\bdotnet\s+test\b|\bmvn\s+test\b|\bgradle\w*\s+test\b/i.test(
    command,
  );
}

export async function judgeGoal(options: JudgeOptions): Promise<JudgeResult> {
  const context = options.context;
  const user = [
    `Objective:\n${options.objective}`,
    `Iteration: ${options.iteration}`,
    `Transcript excerpt:\n${truncate(context.transcript, 12_000)}`,
    context.diff ? `Changed files / diff:\n${truncate(context.diff, 8_000)}` : "",
    context.tests ? `Latest test output:\n${truncate(context.tests, 8_000)}` : "",
    context.todos && context.todos.length > 0
      ? `Todo list:\n${context.todos.join("\n")}`
      : "",
    "Judge whether the objective is complete. Be strict about missing tests or unverified claims.",
  ]
    .filter(Boolean)
    .join("\n\n");

  const raw = await callJsonModel({
    provider: options.provider,
    model: options.model,
    system: JUDGE_SYSTEM,
    user,
    maxTokens: Math.min(options.config.maxTokens, 2_000),
    timeoutMs: options.config.goal.judgeTimeoutMs,
    signal: options.signal,
    budget: options.budget,
    purpose: "goal judge",
  });

  const done = raw.done === true;
  const score = numberInRange(raw.score, done ? 1 : 0);
  const blockers = stringList(raw.blockers);
  const evidence = stringList(raw.evidence);
  const next = typeof raw.next === "string" ? raw.next.trim() : "";
  return {
    done,
    score,
    blockers,
    next:
      next ||
      (done ? "" : "Continue working toward the objective and verify the result."),
    evidence,
  };
}
