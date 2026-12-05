import type { Config } from "../config.ts";
import type { ImageAttachment } from "../types.ts";
import type { FileStateTracker } from "./file-state.ts";

export interface ToolResult {
  text: string;
  images?: ImageAttachment[];
}

export type ToolOutput = string | ToolResult;

export interface ToolServices {
  fileState?: FileStateTracker;
  jobs?: import("./background.ts").BackgroundJobs;
  registry?: import("../models/registry.ts").ModelRegistry;
  checks?: import("../checks.ts").PostEditChecks;
  subagent?: import("./task.ts").SubagentFactory;
  skills?: import("../skills.ts").SkillRegistry;
  mcp?: unknown;
  session?: import("../session.ts").Session;
  askUser?: import("./ask-user.ts").AskUser;
  onNotice?: (text: string) => void;
}

export interface ToolContext {
  cwd: string;
  config: Config;
  signal?: AbortSignal;
  services?: ToolServices;
}

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Read-only tools are allowed in plan mode. */
  readOnly: boolean;
  /** Tools that do not change the workspace may also run in plan mode. */
  planSafe?: boolean;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput>;
  summarize?(args: Record<string, unknown>): string;
}

export function stringArg(
  args: Record<string, unknown>,
  key: string,
  fallback?: string,
): string {
  const value = args[key];
  if (typeof value === "string") return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required string argument "${key}".`);
}

export function numberArg(
  args: Record<string, unknown>,
  key: string,
  fallback?: number,
): number {
  const value = args[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required numeric argument "${key}".`);
}

export function boolArg(
  args: Record<string, unknown>,
  key: string,
  fallback = false,
): boolean {
  const value = args[key];
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

export function resultText(output: ToolOutput): string {
  return typeof output === "string" ? output : output.text;
}
