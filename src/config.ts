import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { loadDotEnv } from "./dotenv.ts";

export type PermissionMode = "allow" | "ask" | "deny";

/** Reasoning effort levels understood by OpenAI-compatible providers. */
export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "max"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export function isReasoningEffort(value: string): value is ReasoningEffort {
  return (REASONING_EFFORTS as readonly string[]).includes(value);
}

/** Accept "off" as an alias for "none". Returns undefined for anything else. */
export function parseReasoningEffort(value: string): ReasoningEffort | undefined {
  const normalized = value.trim().toLowerCase();
  if (normalized === "off") return "none";
  return isReasoningEffort(normalized) ? normalized : undefined;
}

/** Optional per-million-token prices, used only to estimate session cost. */
export interface Pricing {
  input: number;
  output: number;
}

/** A model to try when the active model is unavailable. */
export interface FallbackTarget {
  model: string;
  /** Defaults to the primary endpoint. */
  baseUrl?: string;
  /** Defaults to the primary key. */
  apiKey?: string;
  /** Context window in tokens, when known. Updates compaction thresholds. */
  context?: number;
}

export interface Config {
  model: string;
  baseUrl: string;
  apiKey: string | undefined;
  maxTokens: number;
  temperature: number;
  contextWindow: number;
  /** Fraction of the context window at which we compact automatically. */
  compactAt: number;
  maxRetries: number;
  yolo: boolean;
  allowOutsideWorkspace: boolean;
  showReasoning: boolean;
  reasoningEffort: ReasoningEffort | undefined;
  permissions: Record<string, PermissionMode>;
  /** Models to try, in order, on the same endpoint as the active model. */
  fallbackModels: string[];
  /** Full fallback targets, which may use a different endpoint or key. */
  fallbacks: FallbackTarget[];
  /** Also try other free models advertised by the current endpoint. */
  autoFallback: boolean;
  /** Optional token prices for the status line. Purely informational. */
  pricing?: Pricing;
}

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";
export const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
export const DEFAULT_FALLBACK_MODELS = [
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "google/gemma-4-31b-it:free",
  "baidu/ernie-5.5-flash-preview:free",
];
export const VERSION = "0.1.0";

export function configHome(): string {
  return process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config");
}

export function dataHome(): string {
  return process.env.XDG_DATA_HOME || path.join(homedir(), ".local", "share");
}

export function configDir(): string {
  return path.join(configHome(), "justcode");
}

export function dataDir(): string {
  return path.join(dataHome(), "justcode");
}

export function globalConfigPath(): string {
  return path.join(configDir(), "config.json");
}

export function projectConfigPath(cwd: string): string {
  return path.join(cwd, "justcode.json");
}

export function sessionsDbPath(): string {
  return path.join(dataDir(), "sessions.db");
}

export function historyPath(): string {
  return path.join(dataDir(), "history");
}

export function defaultConfig(): Config {
  return {
    model: DEFAULT_MODEL,
    baseUrl: DEFAULT_BASE_URL,
    apiKey: undefined,
    maxTokens: 8192,
    temperature: 0.2,
    contextWindow: 200_000,
    compactAt: 0.8,
    maxRetries: 4,
    yolo: false,
    allowOutsideWorkspace: false,
    showReasoning: false,
    reasoningEffort: undefined,
    permissions: {
      read: "allow",
      glob: "allow",
      grep: "allow",
      ls: "allow",
      todo: "allow",
      write: "ask",
      edit: "ask",
      multiedit: "ask",
      bash: "ask",
    },
    fallbackModels: [...DEFAULT_FALLBACK_MODELS],
    fallbacks: [],
    autoFallback: true,
  };
}

/** Estimate a session cost when the user configured token pricing. */
export function estimateCost(
  config: Config,
  inputTokens: number,
  outputTokens: number,
): number | undefined {
  if (!config.pricing) return undefined;
  const cost =
    (inputTokens / 1_000_000) * config.pricing.input +
    (outputTokens / 1_000_000) * config.pricing.output;
  return Number.isFinite(cost) && cost > 0 ? cost : undefined;
}

/** True when the endpoint is OpenRouter, where `OPENROUTER_KEY` may supply the key. */
export function isOpenRouter(baseUrl: string): boolean {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl) ? baseUrl : `https://${baseUrl}`);
    return url.hostname === "openrouter.ai" || url.hostname.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

function openRouterKey(
  env: NodeJS.ProcessEnv,
  fileEnv: Record<string, string>,
): string | undefined {
  for (const value of [
    env.OPENROUTER_KEY,
    env.OPENROUTER_API_KEY,
    fileEnv.OPENROUTER_KEY,
    fileEnv.OPENROUTER_API_KEY,
  ]) {
    const key = value?.trim();
    if (key) return key;
  }
  return undefined;
}

/**
 * Built-in fallbacks are OpenRouter model ids. Do not try them against a
 * different endpoint (a local server, for example); discovery handles those.
 */
function dropForeignDefaults(config: Config): void {
  if (isOpenRouter(config.baseUrl)) return;
  if (
    config.fallbackModels.length === DEFAULT_FALLBACK_MODELS.length &&
    config.fallbackModels.every((model, index) => model === DEFAULT_FALLBACK_MODELS[index])
  ) {
    config.fallbackModels = [];
  }
}

/**
 * Fill in the OpenRouter key when the active endpoint is OpenRouter and no
 * explicit key is configured. Call this after applying command-line flags,
 * since `--base-url` can change the endpoint after config is loaded.
 */
export function applyOpenRouterKey(
  config: Config,
  options: { home?: string; cwd?: string; env?: NodeJS.ProcessEnv } = {},
): void {
  dropForeignDefaults(config);
  if (!isOpenRouter(config.baseUrl)) return;
  if (config.apiKey?.trim()) return;
  const env = options.env ?? process.env;
  const fileEnv = loadDotEnv(options.home ?? homedir(), options.cwd ?? process.cwd());
  const key = openRouterKey(env, fileEnv);
  if (key) config.apiKey = key;
}

function readJson(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    throw new Error("expected a JSON object");
  } catch (error) {
    throw new Error(
      `Could not read ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function merge(base: Config, override: Record<string, unknown>): Config {
  const next: Config = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    if (key === "permissions") {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const permissions: Record<string, PermissionMode> = { ...base.permissions };
      for (const [tool, mode] of Object.entries(value as Record<string, unknown>)) {
        if (mode !== "allow" && mode !== "ask" && mode !== "deny") {
          throw new Error(
            `Invalid permission "${String(mode)}" for "${tool}". Use allow, ask, or deny.`,
          );
        }
        permissions[tool] = mode;
      }
      next.permissions = permissions;
      continue;
    }
    if (key === "fallbackModels") {
      if (!Array.isArray(value)) {
        throw new Error("fallbackModels must be an array of model ids.");
      }
      next.fallbackModels = value
        .map((model) => (typeof model === "string" ? model.trim() : ""))
        .filter((model) => model.length > 0);
      continue;
    }
    if (key === "fallbacks") {
      if (!Array.isArray(value)) throw new Error("fallbacks must be an array.");
      next.fallbacks = value.map((entry, index) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          throw new Error(`fallbacks[${index}] must be an object with a model id.`);
        }
        const item = entry as Record<string, unknown>;
        if (typeof item.model !== "string" || item.model.trim().length === 0) {
          throw new Error(`fallbacks[${index}].model must be a non-empty string.`);
        }
        const target: FallbackTarget = { model: item.model.trim() };
        if (item.baseUrl !== undefined) {
          if (typeof item.baseUrl !== "string" || item.baseUrl.trim().length === 0) {
            throw new Error(`fallbacks[${index}].baseUrl must be a non-empty string.`);
          }
          target.baseUrl = item.baseUrl.trim().replace(/\/+$/, "");
        }
        if (item.apiKey !== undefined) {
          if (typeof item.apiKey !== "string") {
            throw new Error(`fallbacks[${index}].apiKey must be a string.`);
          }
          target.apiKey = item.apiKey;
        }
        if (item.context !== undefined) {
          if (typeof item.context !== "number" || !Number.isFinite(item.context) || item.context <= 0) {
            throw new Error(`fallbacks[${index}].context must be a positive number.`);
          }
          target.context = Math.floor(item.context);
        }
        return target;
      });
      continue;
    }
    if (key === "autoFallback") {
      if (typeof value !== "boolean") throw new Error("autoFallback must be true or false.");
      next.autoFallback = value;
      continue;
    }
    if (key === "pricing") {
      if (value === null) {
        next.pricing = undefined;
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("pricing must be an object with input and output prices.");
      }
      const item = value as Record<string, unknown>;
      const price = (name: "input" | "output"): number => {
        const raw = item[name];
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
          throw new Error(`pricing.${name} must be a non-negative number (per million tokens).`);
        }
        return raw;
      };
      next.pricing = { input: price("input"), output: price("output") };
      continue;
    }
    if (key === "reasoningEffort") {
      if (value === null || value === "") {
        next.reasoningEffort = undefined;
        continue;
      }
      if (typeof value !== "string") throw new Error("reasoningEffort must be a string.");
      const effort = parseReasoningEffort(value);
      if (!effort) {
        throw new Error(
          `Invalid reasoningEffort "${value}". Use ${REASONING_EFFORTS.join(", ")} (or off).`,
        );
      }
      next.reasoningEffort = effort;
      continue;
    }
    if (key in next) {
      (next as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return next;
}

export interface LoadConfigOptions {
  /** Directory that contains `.env` and `.config`; defaults to the user's home. */
  home?: string;
  /** Environment to consult; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

export function loadConfig(cwd: string, options: LoadConfigOptions = {}): Config {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const fileEnv = loadDotEnv(home, cwd);
  const lookup = (key: string): string | undefined => env[key] || fileEnv[key];

  let config = defaultConfig();

  const configRoot = env.XDG_CONFIG_HOME || path.join(home, ".config");
  const global = readJson(path.join(configRoot, "justcode", "config.json"));
  if (global) config = merge(config, global);

  const project = readJson(projectConfigPath(cwd));
  if (project) config = merge(config, project);

  const model = lookup("JUSTCODE_MODEL");
  if (model) config.model = model;
  const baseUrl = lookup("JUSTCODE_BASE_URL");
  if (baseUrl) config.baseUrl = baseUrl.replace(/\/+$/, "");
  const apiKey = lookup("JUSTCODE_API_KEY");
  if (apiKey) config.apiKey = apiKey;
  const maxTokens = lookup("JUSTCODE_MAX_TOKENS");
  if (maxTokens) {
    const value = Number(maxTokens);
    if (Number.isFinite(value) && value > 0) config.maxTokens = Math.floor(value);
  }
  if (lookup("JUSTCODE_YOLO") === "1" || lookup("JUSTCODE_YOLO") === "true") {
    config.yolo = true;
  }
  if (lookup("JUSTCODE_SHOW_REASONING") === "1") config.showReasoning = true;
  const reasoningEffort = lookup("JUSTCODE_REASONING_EFFORT");
  if (reasoningEffort && reasoningEffort.trim().length > 0) {
    const effort = parseReasoningEffort(reasoningEffort);
    if (!effort) {
      throw new Error(
        `JUSTCODE_REASONING_EFFORT must be one of ${REASONING_EFFORTS.join(", ")} (or off).`,
      );
    }
    config.reasoningEffort = effort;
  }
  const fallbackModels = lookup("JUSTCODE_FALLBACK_MODELS");
  if (fallbackModels) {
    config.fallbackModels = fallbackModels
      .split(",")
      .map((model) => model.trim())
      .filter((model) => model.length > 0);
  }
  const autoFallback = lookup("JUSTCODE_AUTO_FALLBACK");
  if (autoFallback === "0" || autoFallback === "false") config.autoFallback = false;
  if (autoFallback === "1" || autoFallback === "true") config.autoFallback = true;

  if (!config.apiKey?.trim() && isOpenRouter(config.baseUrl)) {
    const key = openRouterKey(env, fileEnv);
    if (key) config.apiKey = key;
  }

  dropForeignDefaults(config);
  return config;
}
