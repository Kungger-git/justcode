import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { loadDotEnv } from "./dotenv.ts";
import { loadPreferences } from "./preferences.ts";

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
  /** When set, only these MCP tool names are exposed. */
  enabledTools?: string[];
  /** These MCP tool names are always hidden. */
  disabledTools?: string[];
}

/** A named endpoint/key/model bundle selected with `--profile`. */
export interface ProfileConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  provider?: ProviderKind;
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

/** Small-model classifier used by the `auto` permission mode. */
export interface AutoApproveConfig {
  /** Defaults to `smallModel`, then the active model. */
  model?: string;
  timeoutMs: number;
  /** Only this risk level is auto-approved; anything higher asks. */
  maxRisk: "low" | "medium" | "high";
  /** Ask-level tools that may be classified. */
  tools: string[];
}

/** Ordered model chain used when the active model keeps failing. */
export interface FallbackConfig {
  /** Models to try after the active model, weakest to strongest. */
  chain: string[];
  /** Consecutive tool/check failures before escalating. */
  escalateAfter: number;
  onProviderError: boolean;
  onToolFailure: boolean;
  onCheckFailure: boolean;
  onCriticBlock: boolean;
  /** Keep the escalated model after the turn instead of restoring the original. */
  sticky: boolean;
  maxEscalations: number;
}

export type CriticCheckpoint = "plan" | "tests";

/** Optional independent review at plan and test checkpoints. */
export interface CriticConfig {
  enabled: boolean;
  /** A model from a different family than the active model. */
  model?: string;
  /** Optional profile that supplies the endpoint and key. */
  profile?: string;
  on: CriticCheckpoint[];
  /** Review every test checkpoint or only failures. */
  tests: "failures" | "always";
  blockSeverity: "none" | "medium" | "high";
  maxRounds: number;
  timeoutMs: number;
  allowSameFamily: boolean;
}

/** Repair tool calls that open models return as text. */
export interface ToolRepairConfig {
  enabled: boolean;
  parseTextCalls: boolean;
  validateArguments: boolean;
  nudgeRetries: number;
}

/** Hard spend limits and up-front request estimates. */
export interface BudgetConfig {
  sessionUsd?: number;
  turnUsd?: number;
  dailyUsd?: number;
  estimate: "max" | "expected";
  expectedOutputTokens?: number;
  unknownPricing: "block" | "warn" | "allow";
  reserve: boolean;
}

/** Local GGUF models managed by runai. */
export interface LocalModelsConfig {
  /** Discover models in the runai model directory and list them with remote models. */
  enabled: boolean;
  /** Start `runai serve` when a local model is selected and no server is running. */
  autoServe: boolean;
  /** Override the model directory (defaults to $RUNAI_MODEL_DIR or ~/.runai/models). */
  dir?: string;
}

/** `/goal` judge settings and loop limits. */
export interface GoalConfig {
  judgeModel?: string;
  judgeProfile?: string;
  maxIterations: number;
  maxStall: number;
  loopWindow: number;
  judgeTimeoutMs: number;
  allowSameFamily: boolean;
}

/** Registry checks before package installs and newly added imports. */
export interface PackageCheckConfig {
  enabled: boolean;
  installMode: "block" | "warn";
  importMode: "block" | "warn";
  timeoutMs: number;
  cacheTtlMs: number;
  onNetworkError: "block" | "warn";
  registries: Record<string, string>;
}

export type SandboxMode = "auto" | "required" | "off";

export interface SandboxConfig {
  /** `auto` falls back to an unsandboxed run when no helper is available. */
  mode: SandboxMode;
  /** Allow network access inside the sandbox. */
  network: boolean;
  /** Extra absolute paths (or paths relative to the workspace) writable in the sandbox. */
  writablePaths: string[];
}

export interface LspServerConfig {
  command: string;
  args?: string[];
  /** File extensions handled by this server, including the leading dot. */
  extensions?: string[];
  /** Language id sent to the server; defaults to the extension without a dot. */
  languageId?: string;
}

export interface LspConfig {
  enabled: boolean;
  timeoutMs: number;
  /** Extra or overriding servers keyed by a friendly name. */
  servers: Record<string, LspServerConfig>;
}

export interface AgentsConfig {
  /** Maximum number of child agents running at once. */
  maxConcurrency: number;
  /** Extra directories that contain agent Markdown files. */
  dirs: string[];
}

export interface WorktreeConfig {
  /** Directory that holds created worktrees. Defaults under the data directory. */
  dir?: string;
  branchPrefix: string;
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
  /** Initial approval mode; defaults to plan unless overridden by a flag. */
  mode?: "plan" | "build" | "auto";
  allowOutsideWorkspace: boolean;
  showReasoning: boolean;
  reasoningEffort: ReasoningEffort | undefined;
  /** Return provider reasoning blocks on follow-up tool turns. */
  roundTripReasoning: boolean;
  /** Optional cheaper model for the task subagent. */
  smallModel?: string;
  /** Ordered model chain for provider failures and repeated tool failures. */
  fallback: FallbackConfig;
  /** Optional independent critic at plan and test checkpoints. */
  critic: CriticConfig;
  /** Repairs tool calls returned as text and validates arguments. */
  toolRepair: ToolRepairConfig;
  /** Hard spend caps and up-front estimates. */
  budget: BudgetConfig;
  /** Local runai GGUF model discovery. */
  localModels: LocalModelsConfig;
  /** `/goal` judge model and loop limits. */
  goal: GoalConfig;
  /** Package registry checks before installs and new imports. */
  packageCheck: PackageCheckConfig;
  autoApprove: AutoApproveConfig;
  sandbox: SandboxConfig;
  lsp: LspConfig;
  agents: AgentsConfig;
  worktree: WorktreeConfig;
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
  /** Named endpoint/key/model bundles selected with `--profile`. */
  profiles: Record<string, ProfileConfig>;
  /** Profile applied automatically when none is passed on the command line. */
  profile?: string;
  /** Ring the terminal bell when a notification is shown. */
  bell: boolean;
}

/** File tools that must never read or modify credential-looking paths. */
const SECRET_FILE_TOOLS = ["read", "write", "edit", "multiedit", "apply_patch"] as const;

/**
 * Default deny rules for secrets. They are ordinary permission rules so they
 * show up in `permissionRules` and can be inspected, but deny always wins.
 */
export function secretPermissionRules(): PermissionRule[] {
  const patterns = [
    ".env",
    ".env*",
    "*/.env*",
    "*.pem",
    "*/*.pem",
    ".ssh/*",
    "*/.ssh/*",
    "~/.ssh/*",
    "id_rsa",
    "*/id_rsa",
    "id_ed25519",
    "*/id_ed25519",
  ];
  const rules: PermissionRule[] = [];
  for (const tool of SECRET_FILE_TOOLS) {
    for (const pattern of patterns) {
      rules.push({ tool, pattern, mode: "deny" });
    }
  }
  return rules;
}

/** Apply a named profile to a config in place. */
export function applyProfile(config: Config, name: string): void {
  const profile = config.profiles[name];
  if (!profile) {
    const names = Object.keys(config.profiles);
    throw new Error(
      `Unknown profile "${name}".` +
        (names.length > 0 ? ` Available: ${names.join(", ")}.` : " No profiles are configured."),
    );
  }
  if (profile.baseUrl !== undefined) {
    config.baseUrl = profile.baseUrl.replace(/\/+$/, "");
  }
  if (profile.apiKey !== undefined) config.apiKey = profile.apiKey;
  if (profile.model !== undefined) config.model = profile.model;
  if (profile.provider !== undefined) config.provider = profile.provider;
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
    mode: undefined,
    allowOutsideWorkspace: false,
    showReasoning: false,
    reasoningEffort: undefined,
    roundTripReasoning: true,
    smallModel: undefined,
    fallback: {
      chain: [],
      escalateAfter: 2,
      onProviderError: true,
      onToolFailure: true,
      onCheckFailure: true,
      onCriticBlock: true,
      sticky: false,
      maxEscalations: 3,
    },
    critic: {
      enabled: false,
      model: undefined,
      profile: undefined,
      on: ["plan", "tests"],
      tests: "failures",
      blockSeverity: "high",
      maxRounds: 1,
      timeoutMs: 60_000,
      allowSameFamily: false,
    },
    toolRepair: {
      enabled: true,
      parseTextCalls: true,
      validateArguments: true,
      nudgeRetries: 2,
    },
    budget: {
      sessionUsd: undefined,
      turnUsd: undefined,
      dailyUsd: undefined,
      estimate: "max",
      expectedOutputTokens: undefined,
      unknownPricing: "block",
      reserve: true,
    },
    localModels: {
      enabled: true,
      autoServe: true,
      dir: undefined,
    },
    goal: {
      judgeModel: undefined,
      judgeProfile: undefined,
      maxIterations: 8,
      maxStall: 3,
      loopWindow: 4,
      judgeTimeoutMs: 60_000,
      allowSameFamily: false,
    },
    packageCheck: {
      enabled: true,
      installMode: "block",
      importMode: "warn",
      timeoutMs: 5_000,
      cacheTtlMs: 24 * 60 * 60 * 1000,
      onNetworkError: "warn",
      registries: {},
    },
    autoApprove: {
      model: undefined,
      timeoutMs: 4_000,
      maxRisk: "low",
      tools: ["bash"],
    },
    sandbox: {
      mode: "auto",
      network: true,
      writablePaths: [],
    },
    lsp: {
      enabled: true,
      timeoutMs: 1_500,
      servers: {},
    },
    agents: {
      maxConcurrency: 4,
      dirs: [],
    },
    worktree: {
      dir: undefined,
      branchPrefix: "justcode/",
    },
    permissions: {
      read: "allow",
      glob: "allow",
      grep: "allow",
      ls: "allow",
      todo: "allow",
      bash_output: "allow",
      webfetch: "allow",
      websearch: "allow",
      skill: "allow",
      task: "allow",
      write: "ask",
      edit: "ask",
      multiedit: "ask",
      bash: "ask",
    },
    permissionRules: secretPermissionRules(),
    mcpServers: {},
    mcpToolSearchThreshold: 20,
    hooks: [],
    postEditChecks: [],
    skillsDirs: [],
    profiles: {},
    profile: undefined,
    bell: false,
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
  const cacheWrites = Math.max(0, Math.min(inputTokens - cached, cache.cacheWriteTokens ?? 0));
  const fresh = Math.max(0, inputTokens - cached - cacheWrites);
  const cost =
    (fresh / 1_000_000) * pricing.input +
    (cached / 1_000_000) * (pricing.cacheRead ?? pricing.input) +
    (cacheWrites / 1_000_000) * (pricing.cacheWrite ?? pricing.input) +
    (outputTokens / 1_000_000) * pricing.output;
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined;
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

function optionalNonNegative(value: unknown, label: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative number.`);
  }
  return value;
}

function optionalPositiveInteger(value: unknown, label: string): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    throw new Error(`${label} must be a number of at least 1.`);
  }
  return Math.floor(value);
}

function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
    throw new Error(`${label} must be an array of non-empty strings.`);
  }
  return (value as string[]).map((entry) => entry.trim());
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value !== "string") throw new Error(`${label} must be a string.`);
  return value;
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
      const rules: PermissionRule[] = [...base.permissionRules];
      for (const [index, raw] of value.entries()) {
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
        rules.push({
          tool: item.tool,
          pattern: typeof item.pattern === "string" ? item.pattern : undefined,
          mode,
        });
      }
      next.permissionRules = rules;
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
    if (key === "mode") {
      if (value === null || value === "") {
        next.mode = undefined;
        continue;
      }
      if (
        value !== "plan" &&
        value !== "build" &&
        value !== "auto"
      ) {
        throw new Error('Invalid mode. Use "plan", "build", or "auto".');
      }
      next.mode = value;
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
    if (key === "fallback") {
      if (value === null) {
        next.fallback = { ...base.fallback, chain: [] };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("fallback must be an object.");
      }
      const item = value as Record<string, unknown>;
      const fallback = { ...base.fallback, chain: [...base.fallback.chain] };
      if (item.chain !== undefined) fallback.chain = stringArray(item.chain, "fallback.chain");
      if (item.escalateAfter !== undefined) {
        fallback.escalateAfter =
          optionalPositiveInteger(item.escalateAfter, "fallback.escalateAfter") ?? 2;
      }
      for (const field of [
        "onProviderError",
        "onToolFailure",
        "onCheckFailure",
        "onCriticBlock",
        "sticky",
      ] as const) {
        if (item[field] !== undefined) {
          if (typeof item[field] !== "boolean") {
            throw new Error(`fallback.${field} must be true or false.`);
          }
          fallback[field] = item[field] as boolean;
        }
      }
      if (item.maxEscalations !== undefined) {
        fallback.maxEscalations =
          optionalPositiveInteger(item.maxEscalations, "fallback.maxEscalations") ?? 3;
      }
      next.fallback = fallback;
      continue;
    }
    if (key === "critic") {
      if (value === null) {
        next.critic = { ...base.critic, enabled: false, model: undefined, profile: undefined };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("critic must be an object.");
      }
      const item = value as Record<string, unknown>;
      const critic = { ...base.critic, on: [...base.critic.on] };
      if (item.enabled !== undefined) {
        if (typeof item.enabled !== "boolean") throw new Error("critic.enabled must be true or false.");
        critic.enabled = item.enabled;
      }
      if (item.model !== undefined) critic.model = optionalString(item.model, "critic.model");
      if (item.profile !== undefined) critic.profile = optionalString(item.profile, "critic.profile");
      if (item.on !== undefined) {
        const on = stringArray(item.on, "critic.on");
        if (on.some((entry) => entry !== "plan" && entry !== "tests")) {
          throw new Error('critic.on must contain only "plan" and "tests".');
        }
        critic.on = on as CriticCheckpoint[];
      }
      if (item.tests !== undefined) {
        if (item.tests !== "failures" && item.tests !== "always") {
          throw new Error('critic.tests must be "failures" or "always".');
        }
        critic.tests = item.tests;
      }
      if (item.blockSeverity !== undefined) {
        if (item.blockSeverity !== "none" && item.blockSeverity !== "medium" && item.blockSeverity !== "high") {
          throw new Error('critic.blockSeverity must be "none", "medium", or "high".');
        }
        critic.blockSeverity = item.blockSeverity;
      }
      if (item.maxRounds !== undefined) {
        critic.maxRounds = optionalPositiveInteger(item.maxRounds, "critic.maxRounds") ?? 1;
      }
      if (item.timeoutMs !== undefined) {
        critic.timeoutMs = optionalPositiveInteger(item.timeoutMs, "critic.timeoutMs") ?? 60_000;
      }
      if (item.allowSameFamily !== undefined) {
        if (typeof item.allowSameFamily !== "boolean") {
          throw new Error("critic.allowSameFamily must be true or false.");
        }
        critic.allowSameFamily = item.allowSameFamily;
      }
      next.critic = critic;
      continue;
    }
    if (key === "toolRepair") {
      if (value === null) {
        next.toolRepair = { ...base.toolRepair, enabled: false };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("toolRepair must be an object.");
      }
      const item = value as Record<string, unknown>;
      const repair = { ...base.toolRepair };
      for (const field of ["enabled", "parseTextCalls", "validateArguments"] as const) {
        if (item[field] !== undefined) {
          if (typeof item[field] !== "boolean") {
            throw new Error(`toolRepair.${field} must be true or false.`);
          }
          repair[field] = item[field] as boolean;
        }
      }
      if (item.nudgeRetries !== undefined) {
        repair.nudgeRetries =
          optionalNonNegative(item.nudgeRetries, "toolRepair.nudgeRetries") ?? 2;
        repair.nudgeRetries = Math.floor(repair.nudgeRetries);
      }
      next.toolRepair = repair;
      continue;
    }
    if (key === "budget") {
      if (value === null) {
        next.budget = { ...base.budget, sessionUsd: undefined, turnUsd: undefined, dailyUsd: undefined };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("budget must be an object.");
      }
      const item = value as Record<string, unknown>;
      const budget = { ...base.budget };
      for (const field of ["sessionUsd", "turnUsd", "dailyUsd"] as const) {
        if (item[field] !== undefined) {
          budget[field] = optionalNonNegative(item[field], `budget.${field}`);
        }
      }
      if (item.estimate !== undefined) {
        if (item.estimate !== "max" && item.estimate !== "expected") {
          throw new Error('budget.estimate must be "max" or "expected".');
        }
        budget.estimate = item.estimate;
      }
      if (item.expectedOutputTokens !== undefined) {
        budget.expectedOutputTokens =
          optionalPositiveInteger(item.expectedOutputTokens, "budget.expectedOutputTokens");
      }
      if (item.unknownPricing !== undefined) {
        if (item.unknownPricing !== "block" && item.unknownPricing !== "warn" && item.unknownPricing !== "allow") {
          throw new Error('budget.unknownPricing must be "block", "warn", or "allow".');
        }
        budget.unknownPricing = item.unknownPricing;
      }
      if (item.reserve !== undefined) {
        if (typeof item.reserve !== "boolean") throw new Error("budget.reserve must be true or false.");
        budget.reserve = item.reserve;
      }
      next.budget = budget;
      continue;
    }
    if (key === "goal") {
      if (value === null) {
        next.goal = { ...base.goal, judgeModel: undefined, judgeProfile: undefined };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("goal must be an object.");
      }
      const item = value as Record<string, unknown>;
      const goal = { ...base.goal };
      if (item.judgeModel !== undefined) {
        goal.judgeModel = optionalString(item.judgeModel, "goal.judgeModel");
      }
      if (item.judgeProfile !== undefined) {
        goal.judgeProfile = optionalString(item.judgeProfile, "goal.judgeProfile");
      }
      for (const field of ["maxIterations", "maxStall", "loopWindow", "judgeTimeoutMs"] as const) {
        if (item[field] !== undefined) {
          goal[field] = optionalPositiveInteger(item[field], `goal.${field}`) ?? goal[field];
        }
      }
      if (item.allowSameFamily !== undefined) {
        if (typeof item.allowSameFamily !== "boolean") {
          throw new Error("goal.allowSameFamily must be true or false.");
        }
        goal.allowSameFamily = item.allowSameFamily;
      }
      next.goal = goal;
      continue;
    }
    if (key === "packageCheck") {
      if (value === null) {
        next.packageCheck = { ...base.packageCheck, enabled: false };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("packageCheck must be an object.");
      }
      const item = value as Record<string, unknown>;
      const packageCheck = { ...base.packageCheck, registries: { ...base.packageCheck.registries } };
      if (item.enabled !== undefined) {
        if (typeof item.enabled !== "boolean") {
          throw new Error("packageCheck.enabled must be true or false.");
        }
        packageCheck.enabled = item.enabled;
      }
      for (const field of ["installMode", "importMode"] as const) {
        if (item[field] !== undefined) {
          if (item[field] !== "block" && item[field] !== "warn") {
            throw new Error(`packageCheck.${field} must be "block" or "warn".`);
          }
          packageCheck[field] = item[field] as "block" | "warn";
        }
      }
      if (item.timeoutMs !== undefined) {
        packageCheck.timeoutMs =
          optionalPositiveInteger(item.timeoutMs, "packageCheck.timeoutMs") ?? 5_000;
      }
      if (item.cacheTtlMs !== undefined) {
        packageCheck.cacheTtlMs =
          optionalNonNegative(item.cacheTtlMs, "packageCheck.cacheTtlMs") ??
          packageCheck.cacheTtlMs;
      }
      if (item.onNetworkError !== undefined) {
        if (item.onNetworkError !== "block" && item.onNetworkError !== "warn") {
          throw new Error('packageCheck.onNetworkError must be "block" or "warn".');
        }
        packageCheck.onNetworkError = item.onNetworkError;
      }
      if (item.registries !== undefined) {
        if (!item.registries || typeof item.registries !== "object" || Array.isArray(item.registries)) {
          throw new Error("packageCheck.registries must be an object of base URLs.");
        }
        const registries: Record<string, string> = {};
        for (const [name, url] of Object.entries(item.registries as Record<string, unknown>)) {
          if (typeof url !== "string" || url.trim() === "") {
            throw new Error(`packageCheck.registries.${name} must be a non-empty string.`);
          }
          registries[name] = url.trim().replace(/\/+$/, "");
        }
        packageCheck.registries = registries;
      }
      next.packageCheck = packageCheck;
      continue;
    }
    if (key === "autoApprove") {
      if (value === null) {
        next.autoApprove = { ...base.autoApprove };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("autoApprove must be an object.");
      }
      const item = value as Record<string, unknown>;
      const auto = { ...base.autoApprove };
      if (item.model === null || item.model === "") auto.model = undefined;
      else if (item.model !== undefined) {
        if (typeof item.model !== "string") throw new Error("autoApprove.model must be a string.");
        auto.model = item.model;
      }
      if (item.timeoutMs !== undefined) {
        if (typeof item.timeoutMs !== "number" || !Number.isFinite(item.timeoutMs) || item.timeoutMs < 100) {
          throw new Error("autoApprove.timeoutMs must be a number of at least 100.");
        }
        auto.timeoutMs = Math.floor(item.timeoutMs);
      }
      if (item.maxRisk !== undefined) {
        if (item.maxRisk !== "low" && item.maxRisk !== "medium" && item.maxRisk !== "high") {
          throw new Error('autoApprove.maxRisk must be "low", "medium", or "high".');
        }
        auto.maxRisk = item.maxRisk;
      }
      if (item.tools !== undefined) {
        if (!Array.isArray(item.tools) || item.tools.some((tool) => typeof tool !== "string")) {
          throw new Error("autoApprove.tools must be an array of tool names.");
        }
        auto.tools = (item.tools as string[]).map((tool) => tool.trim()).filter(Boolean);
      }
      next.autoApprove = auto;
      continue;
    }
    if (key === "sandbox") {
      if (value === null) {
        next.sandbox = { ...base.sandbox };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("sandbox must be an object.");
      }
      const item = value as Record<string, unknown>;
      const sandbox = { ...base.sandbox, writablePaths: [...base.sandbox.writablePaths] };
      if (item.mode !== undefined) {
        if (item.mode !== "auto" && item.mode !== "required" && item.mode !== "off") {
          throw new Error('sandbox.mode must be "auto", "required", or "off".');
        }
        sandbox.mode = item.mode;
      }
      if (item.network !== undefined) {
        if (typeof item.network !== "boolean") throw new Error("sandbox.network must be true or false.");
        sandbox.network = item.network;
      }
      if (item.writablePaths !== undefined) {
        if (
          !Array.isArray(item.writablePaths) ||
          item.writablePaths.some((entry) => typeof entry !== "string" || entry.trim() === "")
        ) {
          throw new Error("sandbox.writablePaths must be an array of non-empty strings.");
        }
        sandbox.writablePaths = (item.writablePaths as string[]).map((entry) => entry.trim());
      }
      next.sandbox = sandbox;
      continue;
    }
    if (key === "lsp") {
      if (value === null) {
        next.lsp = { ...base.lsp, servers: {} };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("lsp must be an object.");
      }
      const item = value as Record<string, unknown>;
      const lsp = { ...base.lsp, servers: { ...base.lsp.servers } };
      if (item.enabled !== undefined) {
        if (typeof item.enabled !== "boolean") throw new Error("lsp.enabled must be true or false.");
        lsp.enabled = item.enabled;
      }
      if (item.timeoutMs !== undefined) {
        if (typeof item.timeoutMs !== "number" || !Number.isFinite(item.timeoutMs) || item.timeoutMs < 100) {
          throw new Error("lsp.timeoutMs must be a number of at least 100.");
        }
        lsp.timeoutMs = Math.floor(item.timeoutMs);
      }
      if (item.servers !== undefined) {
        if (!item.servers || typeof item.servers !== "object" || Array.isArray(item.servers)) {
          throw new Error("lsp.servers must be an object keyed by server name.");
        }
        for (const [name, raw] of Object.entries(item.servers as Record<string, unknown>)) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            throw new Error(`lsp.servers.${name} must be an object.`);
          }
          const server = raw as Record<string, unknown>;
          if (typeof server.command !== "string" || server.command.trim() === "") {
            throw new Error(`lsp.servers.${name}.command must be a non-empty string.`);
          }
          if (
            server.args !== undefined &&
            (!Array.isArray(server.args) || server.args.some((arg) => typeof arg !== "string"))
          ) {
            throw new Error(`lsp.servers.${name}.args must be an array of strings.`);
          }
          if (
            server.extensions !== undefined &&
            (!Array.isArray(server.extensions) ||
              server.extensions.some((extension) => typeof extension !== "string"))
          ) {
            throw new Error(`lsp.servers.${name}.extensions must be an array of strings.`);
          }
          if (server.languageId !== undefined && typeof server.languageId !== "string") {
            throw new Error(`lsp.servers.${name}.languageId must be a string.`);
          }
          lsp.servers[name] = {
            command: server.command,
            args: server.args as string[] | undefined,
            extensions: (server.extensions as string[] | undefined)?.map((extension) =>
              extension.startsWith(".") ? extension : `.${extension}`,
            ),
            languageId: server.languageId as string | undefined,
          };
        }
      }
      next.lsp = lsp;
      continue;
    }
    if (key === "agents") {
      if (value === null) {
        next.agents = { ...base.agents, dirs: [] };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("agents must be an object.");
      }
      const item = value as Record<string, unknown>;
      const agents = { ...base.agents, dirs: [...base.agents.dirs] };
      if (item.maxConcurrency !== undefined) {
        if (
          typeof item.maxConcurrency !== "number" ||
          !Number.isFinite(item.maxConcurrency) ||
          item.maxConcurrency < 1
        ) {
          throw new Error("agents.maxConcurrency must be at least 1.");
        }
        agents.maxConcurrency = Math.floor(item.maxConcurrency);
      }
      if (item.dirs !== undefined) {
        if (
          !Array.isArray(item.dirs) ||
          item.dirs.some((dir) => typeof dir !== "string" || dir.trim() === "")
        ) {
          throw new Error("agents.dirs must be an array of non-empty strings.");
        }
        agents.dirs = (item.dirs as string[]).map((dir) => dir.trim());
      }
      next.agents = agents;
      continue;
    }
    if (key === "localModels") {
      if (value === null) {
        next.localModels = { ...base.localModels, enabled: false };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("localModels must be an object.");
      }
      const item = value as Record<string, unknown>;
      if (item.enabled !== undefined && typeof item.enabled !== "boolean") {
        throw new Error("localModels.enabled must be true or false.");
      }
      if (item.autoServe !== undefined && typeof item.autoServe !== "boolean") {
        throw new Error("localModels.autoServe must be true or false.");
      }
      next.localModels = {
        enabled: item.enabled ?? base.localModels.enabled,
        autoServe: item.autoServe ?? base.localModels.autoServe,
        dir: optionalString(item.dir, "localModels.dir") ?? base.localModels.dir,
      };
      continue;
    }
    if (key === "worktree") {
      if (value === null) {
        next.worktree = { ...base.worktree };
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("worktree must be an object.");
      }
      const item = value as Record<string, unknown>;
      const worktree = { ...base.worktree };
      if (item.dir === null || item.dir === "") worktree.dir = undefined;
      else if (item.dir !== undefined) {
        if (typeof item.dir !== "string") throw new Error("worktree.dir must be a string.");
        worktree.dir = item.dir;
      }
      if (item.branchPrefix !== undefined) {
        if (typeof item.branchPrefix !== "string") {
          throw new Error("worktree.branchPrefix must be a string.");
        }
        worktree.branchPrefix = item.branchPrefix;
      }
      next.worktree = worktree;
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
          enabledTools: strings(item.enabledTools, "enabledTools"),
          disabledTools: strings(item.disabledTools, "disabledTools"),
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
    if (key === "profiles") {
      if (value === null) {
        next.profiles = {};
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("profiles must be an object keyed by profile name.");
      }
      const profiles: Record<string, ProfileConfig> = {};
      for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new Error(`profiles.${name} must be an object.`);
        }
        const item = raw as Record<string, unknown>;
        if (
          item.provider !== undefined &&
          item.provider !== "openai-chat" &&
          item.provider !== "anthropic" &&
          item.provider !== "openai-responses"
        ) {
          throw new Error(
            `profiles.${name}.provider must be "openai-chat", "anthropic", or "openai-responses".`,
          );
        }
        profiles[name] = {
          baseUrl: typeof item.baseUrl === "string" ? item.baseUrl : undefined,
          apiKey: typeof item.apiKey === "string" ? item.apiKey : undefined,
          model: typeof item.model === "string" ? item.model : undefined,
          provider: item.provider as ProviderKind | undefined,
        };
      }
      next.profiles = profiles;
      continue;
    }
    if (key === "profile") {
      if (value === null || value === "") {
        next.profile = undefined;
        continue;
      }
      if (typeof value !== "string") throw new Error("profile must be a string.");
      next.profile = value;
      continue;
    }
    if (key === "bell") {
      if (typeof value !== "boolean") throw new Error("bell must be true or false.");
      next.bell = value;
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

  // Remembered runtime choices beat static config defaults, but stay below
  // profiles, environment variables, and command-line flags.
  const preferences = loadPreferences({ home, env });
  if (preferences.model !== undefined) config.model = preferences.model;
  if (preferences.reasoningEffort !== undefined) {
    config.reasoningEffort = preferences.reasoningEffort ?? undefined;
  }
  if (preferences.mode !== undefined) config.mode = preferences.mode;
  if (preferences.showReasoning !== undefined) {
    config.showReasoning = preferences.showReasoning;
  }

  const profile = lookup("JUSTCODE_PROFILE") ?? config.profile;
  if (profile) applyProfile(config, profile);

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
  if (lookup("JUSTCODE_BELL") === "1" || lookup("JUSTCODE_BELL") === "true") {
    config.bell = true;
  }
  const localModels = lookup("JUSTCODE_LOCAL_MODELS");
  if (localModels !== undefined) {
    config.localModels.enabled = localModels !== "0" && localModels.toLowerCase() !== "false";
  }
  const localAutoServe = lookup("JUSTCODE_LOCAL_AUTOSERVE");
  if (localAutoServe !== undefined) {
    config.localModels.autoServe = localAutoServe !== "0" && localAutoServe.toLowerCase() !== "false";
  }
  const localModelDir = lookup("JUSTCODE_LOCAL_MODEL_DIR");
  if (localModelDir) config.localModels.dir = localModelDir;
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
