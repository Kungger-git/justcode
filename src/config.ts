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
  /** Price for tokens served from a provider cache. */
  cacheRead?: number;
  /** Price for tokens written to a provider cache. */
  cacheWrite?: number;
}

export type ProviderKind = "openai-chat" | "anthropic" | "openai-responses";

/** A permission rule such as `bash(npm test*)`. */
export interface PermissionRule {
  tool: string;
  /** Glob-ish pattern matched against the tool's command or path. */
  pattern?: string;
  mode: PermissionMode;
}

export interface McpServerConfig {
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
}

export interface HookConfig {
  event:
    | "PreToolUse"
    | "PostToolUse"
    | "UserPromptSubmit"
    | "SessionStart"
    | "Stop"
    | "PreCompact";
  matcher?: string;
  command: string;
  timeoutMs?: number;
}

export interface PostEditCheckConfig {
  name: string;
  command: string;
  globs?: string[];
  timeoutMs?: number;
  failOnError?: boolean;
}

export interface WebsearchConfig {
  /** A Brave-style or Tavily-style endpoint. */
  url?: string;
  apiKey?: string;
  /** "brave" expects { q } and X-Subscription-Token; "tavily" expects { query }. */
  provider?: "brave" | "tavily";
}

export interface Config {
  model: string;
  baseUrl: string;
  apiKey: string | undefined;
  /** Force a provider protocol; otherwise it is picked from baseUrl. */
  provider?: ProviderKind;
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
  /** Return provider reasoning blocks on follow-up tool turns. */
  roundTripReasoning: boolean;
  /** Optional cheaper model for the task subagent. */
  smallModel?: string;
  permissions: Record<string, PermissionMode>;
  /** Rules parsed from keys such as `bash(npm test*)`. */
  permissionRules: PermissionRule[];
  mcpServers: Record<string, McpServerConfig>;
  mcpToolSearchThreshold: number;
  hooks: HookConfig[];
  postEditChecks: PostEditCheckConfig[];
  skillsDirs: string[];
  websearch?: WebsearchConfig;
  /** Optional token prices for the status line. Purely informational. */
  pricing?: Pricing;
}

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";
export const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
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
    roundTripReasoning: true,
    smallModel: undefined,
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
    permissionRules: [],
    mcpServers: {},
    mcpToolSearchThreshold: 20,
    hooks: [],
    postEditChecks: [],
    skillsDirs: [],
  };
}

/** Estimate a cost from per-million-token prices. */
export function estimateCostWithPricing(
  pricing: Pricing | undefined,
  inputTokens: number,
  outputTokens: number,
  cache: { cachedInputTokens?: number; cacheWriteTokens?: number } = {},
): number | undefined {
  if (!pricing) return undefined;
  const cached = Math.max(0, Math.min(inputTokens, cache.cachedInputTokens ?? 0));
  const cacheWrites = Math.max(0, cache.cacheWriteTokens ?? 0);
  const fresh = Math.max(0, inputTokens - cached);
  const cost =
    (fresh / 1_000_000) * pricing.input +
    (cached / 1_000_000) * (pricing.cacheRead ?? pricing.input) +
    (cacheWrites / 1_000_000) * (pricing.cacheWrite ?? pricing.input) +
    (outputTokens / 1_000_000) * pricing.output;
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

/** Estimate a session cost when the user configured token pricing. */
export function estimateCost(
  config: Config,
  inputTokens: number,
  outputTokens: number,
): number | undefined {
  return estimateCostWithPricing(config.pricing, inputTokens, outputTokens);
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
 * Fill in the OpenRouter key when the active endpoint is OpenRouter and no
 * explicit key is configured. Call this after applying command-line flags,
 * since `--base-url` can change the endpoint after config is loaded.
 */
export function applyOpenRouterKey(
  config: Config,
  options: { home?: string; cwd?: string; env?: NodeJS.ProcessEnv } = {},
): void {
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
      const rules: PermissionRule[] = [...base.permissionRules];
      const parseMode = (mode: unknown, tool: string): PermissionMode => {
        if (mode !== "allow" && mode !== "ask" && mode !== "deny") {
          throw new Error(
            `Invalid permission "${String(mode)}" for "${tool}". Use allow, ask, or deny.`,
          );
        }
        return mode;
      };
      for (const [tool, mode] of Object.entries(value as Record<string, unknown>)) {
        const pattern = /^([A-Za-z0-9_.-]+)\((.*)\)$/.exec(tool);
        if (pattern) {
          rules.push({
            tool: pattern[1],
            pattern: pattern[2],
            mode: parseMode(mode, tool),
          });
          continue;
        }
        permissions[tool] = parseMode(mode, tool);
      }
      next.permissions = permissions;
      next.permissionRules = rules;
      continue;
    }
    if (key === "permissionRules") {
      if (!Array.isArray(value)) throw new Error("permissionRules must be an array.");
      next.permissionRules = value.map((raw, index) => {
        if (!raw || typeof raw !== "object") {
          throw new Error(`permissionRules[${index}] must be an object.`);
        }
        const item = raw as Record<string, unknown>;
        if (typeof item.tool !== "string" || item.tool.length === 0) {
          throw new Error(`permissionRules[${index}].tool must be a non-empty string.`);
        }
        const mode = item.mode;
        if (mode !== "allow" && mode !== "ask" && mode !== "deny") {
          throw new Error(`permissionRules[${index}].mode must be allow, ask, or deny.`);
        }
        return {
          tool: item.tool,
          pattern: typeof item.pattern === "string" ? item.pattern : undefined,
          mode,
        };
      });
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
      const optionalPrice = (name: "cacheRead" | "cacheWrite"): number | undefined => {
        const raw = item[name];
        if (raw === undefined || raw === null) return undefined;
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
          throw new Error(`pricing.${name} must be a non-negative number (per million tokens).`);
        }
        return raw;
      };
      next.pricing = { input: price("input"), output: price("output") };
      const cacheRead = optionalPrice("cacheRead");
      const cacheWrite = optionalPrice("cacheWrite");
      if (cacheRead !== undefined) next.pricing.cacheRead = cacheRead;
      if (cacheWrite !== undefined) next.pricing.cacheWrite = cacheWrite;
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
    if (key === "provider") {
      if (value === null || value === undefined || value === "") {
        next.provider = undefined;
        continue;
      }
      if (
        value !== "openai-chat" &&
        value !== "anthropic" &&
        value !== "openai-responses"
      ) {
        throw new Error(
          'provider must be "openai-chat", "anthropic", or "openai-responses".',
        );
      }
      next.provider = value;
      continue;
    }
    if (key === "smallModel") {
      if (value === null || value === "") {
        next.smallModel = undefined;
        continue;
      }
      if (typeof value !== "string") throw new Error("smallModel must be a string.");
      next.smallModel = value;
      continue;
    }
    if (key === "skillsDirs") {
      if (!Array.isArray(value)) throw new Error("skillsDirs must be an array.");
      next.skillsDirs = value.map((raw, index) => {
        if (typeof raw !== "string" || raw.trim().length === 0) {
          throw new Error(`skillsDirs[${index}] must be a non-empty string.`);
        }
        return raw;
      });
      continue;
    }
    if (key === "mcpToolSearchThreshold") {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
        throw new Error("mcpToolSearchThreshold must be a number of at least 1.");
      }
      next.mcpToolSearchThreshold = Math.floor(value);
      continue;
    }
    if (key === "mcpServers") {
      if (value === null) {
        next.mcpServers = {};
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("mcpServers must be an object keyed by server name.");
      }
      const servers: Record<string, McpServerConfig> = {};
      for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error(`mcpServers.${name} must be an object.`);
        }
        const item = raw as Record<string, unknown>;
        const transport = item.transport ?? (item.url ? "http" : "stdio");
        if (transport !== "stdio" && transport !== "http") {
          throw new Error(`mcpServers.${name}.transport must be "stdio" or "http".`);
        }
        const strings = (field: unknown, label: string): string[] | undefined => {
          if (field === undefined || field === null) return undefined;
          if (!Array.isArray(field) || field.some((entry) => typeof entry !== "string")) {
            throw new Error(`mcpServers.${name}.${label} must be an array of strings.`);
          }
          return field as string[];
        };
        const record = (field: unknown, label: string): Record<string, string> | undefined => {
          if (field === undefined || field === null) return undefined;
          if (!field || typeof field !== "object" || Array.isArray(field)) {
            throw new Error(`mcpServers.${name}.${label} must be an object.`);
          }
          const result: Record<string, string> = {};
          for (const [key, entry] of Object.entries(field as Record<string, unknown>)) {
            if (typeof entry !== "string") {
              throw new Error(`mcpServers.${name}.${label}.${key} must be a string.`);
            }
            result[key] = entry;
          }
          return result;
        };
        if (transport === "stdio" && typeof item.command !== "string") {
          throw new Error(`mcpServers.${name}.command is required for stdio transport.`);
        }
        if (transport === "http" && typeof item.url !== "string") {
          throw new Error(`mcpServers.${name}.url is required for http transport.`);
        }
        servers[name] = {
          transport,
          command: typeof item.command === "string" ? item.command : undefined,
          args: strings(item.args, "args"),
          env: record(item.env, "env"),
          cwd: typeof item.cwd === "string" ? item.cwd : undefined,
          url: typeof item.url === "string" ? item.url : undefined,
          headers: record(item.headers, "headers"),
        };
      }
      next.mcpServers = servers;
      continue;
    }
    if (key === "hooks") {
      if (value === null) {
        next.hooks = [];
        continue;
      }
      if (!Array.isArray(value)) throw new Error("hooks must be an array.");
      next.hooks = value.map((raw, index) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error(`hooks[${index}] must be an object.`);
        }
        const item = raw as Record<string, unknown>;
        const events = [
          "PreToolUse",
          "PostToolUse",
          "UserPromptSubmit",
          "SessionStart",
          "Stop",
          "PreCompact",
        ];
        if (typeof item.event !== "string" || !events.includes(item.event)) {
          throw new Error(`hooks[${index}].event must be one of ${events.join(", ")}.`);
        }
        if (typeof item.command !== "string" || item.command.trim().length === 0) {
          throw new Error(`hooks[${index}].command must be a non-empty string.`);
        }
        return {
          event: item.event as HookConfig["event"],
          matcher: typeof item.matcher === "string" ? item.matcher : undefined,
          command: item.command,
          timeoutMs:
            typeof item.timeoutMs === "number" && item.timeoutMs > 0
              ? item.timeoutMs
              : undefined,
        };
      });
      continue;
    }
    if (key === "postEditChecks") {
      if (value === null) {
        next.postEditChecks = [];
        continue;
      }
      if (!Array.isArray(value)) throw new Error("postEditChecks must be an array.");
      next.postEditChecks = value.map((raw, index) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error(`postEditChecks[${index}] must be an object.`);
        }
        const item = raw as Record<string, unknown>;
        if (typeof item.command !== "string" || item.command.trim().length === 0) {
          throw new Error(`postEditChecks[${index}].command must be a non-empty string.`);
        }
        if (
          item.globs !== undefined &&
          (!Array.isArray(item.globs) || item.globs.some((glob) => typeof glob !== "string"))
        ) {
          throw new Error(`postEditChecks[${index}].globs must be an array of strings.`);
        }
        return {
          name:
            typeof item.name === "string" && item.name.trim().length > 0
              ? item.name
              : item.command.split(/\s+/)[0],
          command: item.command,
          globs:
            item.globs === undefined ? undefined : (item.globs as string[]),
          timeoutMs:
            typeof item.timeoutMs === "number" && item.timeoutMs > 0
              ? item.timeoutMs
              : undefined,
          failOnError: item.failOnError !== false,
        };
      });
      continue;
    }
    if (key === "websearch") {
      if (value === null) {
        next.websearch = undefined;
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("websearch must be an object.");
      }
      const item = value as Record<string, unknown>;
      if (
        item.provider !== undefined &&
        item.provider !== "brave" &&
        item.provider !== "tavily"
      ) {
        throw new Error('websearch.provider must be "brave" or "tavily".');
      }
      next.websearch = {
        provider: item.provider as WebsearchConfig["provider"],
        url: typeof item.url === "string" ? item.url : undefined,
        apiKey: typeof item.apiKey === "string" ? item.apiKey : undefined,
      };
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
  if (!config.apiKey?.trim() && isOpenRouter(config.baseUrl)) {
    const key = openRouterKey(env, fileEnv);
    if (key) config.apiKey = key;
  }

  return config;
}
