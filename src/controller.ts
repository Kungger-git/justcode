import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Agent } from "./agent.ts";
import type { AgentUI, PermissionAnswer } from "./agent.ts";
import {
  AuditLog,
  auditEnabled,
  formatAuditEvent,
  redact,
  summarizeArgs,
} from "./audit.ts";
import { applyArgsToConfig } from "./args.ts";
import type { CommonArgs } from "./args.ts";
import { RiskClassifier } from "./auto-approve.ts";
import { BudgetManager } from "./budget.ts";
import { CheckpointManager, formatCheckpoint, formatRewind } from "./checkpoints.ts";
import { PostEditChecks } from "./checks.ts";
import {
  REASONING_EFFORTS,
  applyOpenRouterKey,
  applyProfile,
  estimateCostWithPricing,
  loadConfig,
  parseReasoningEffort,
} from "./config.ts";
import type { Config, ReasoningEffort } from "./config.ts";
import { discoverCommands, expandCommand, findCommand } from "./commands.ts";
import { Critic } from "./critic.ts";
import { ProviderError, isAbortError } from "./errors.ts";
import {
  createGoalState,
  followUpPrompt,
  goalPrompt,
  judgeGoal,
} from "./goal.ts";
import type { GoalState } from "./goal.ts";
import { LoopDetector } from "./loop-detect.ts";
import { sameModelFamily } from "./model-family.ts";
import { readGitInfo, refreshGitInfo } from "./git.ts";
import { HookRunner } from "./hooks.ts";
import { LspManager } from "./lsp/manager.ts";
import { McpManager } from "./mcp/manager.ts";
import { expandMentions, listFiles } from "./mentions.ts";
import type { ModelInfo } from "./models/types.ts";
import {
  discoverLocalModels,
  mergeModelLists,
  runaiApiKey,
  runaiBaseUrl,
  runaiContextSize,
  runaiMaxTokens,
} from "./models/local.ts";
import { ModelRegistry } from "./models/registry.ts";
import { ensureRunaiServer } from "./runai-server.ts";
import { PermissionManager } from "./permissions.ts";
import { updatePreferences } from "./preferences.ts";
import type { Preferences } from "./preferences.ts";
import { PricingResolver } from "./pricing.ts";
import { createProvider } from "./provider.ts";
import { collectReview, inGitRepository, reviewPrompt } from "./review.ts";
import { createSideProvider } from "./side-model.ts";
import { Session, estimateTokens } from "./session.ts";
import { SkillRegistry } from "./skills.ts";
import {
  ConcurrencyLimiter,
  discoverAgents,
  findAgent,
  summarizeAgent,
} from "./subagents.ts";
import type { SubagentDefinition } from "./subagents.ts";
import {
  createWorktree,
  findWorktree,
  listWorktrees,
  removeWorktree,
} from "./worktree.ts";
import { BackgroundJobs, formatJob } from "./tools/background.ts";
import { bashTool } from "./tools/bash.ts";
import { applyEdit } from "./tools/edit.ts";
import { FileStateTracker } from "./tools/file-state.ts";
import { createTools, toolSchemas } from "./tools/index.ts";
import type { Tool } from "./tools/index.ts";
import { resolveWorkspacePath } from "./tools/paths.ts";
import type { SubagentFactory, SubagentRequest, SubagentResult } from "./tools/task.ts";
import type { ChatMessage } from "./types.ts";

export interface ControllerEvents {
  onState?(): void;
  onUsage?(): void;
  onHistory?(): void;
  onSession?(): void;
  onModel?(model: string): void;
  onQueue?(queued: string[], steering: string[]): void;
  onTurnStart?(): void;
  onTurnEnd?(cancelled: boolean, failed: boolean): void;
  onNotice?(text: string): void;
  onStatus?(text: string): void;
  onConnection?(state: string, message?: string, models?: number): void;
}

export interface ControllerOptions {
  cwd: string;
  args: CommonArgs;
  ui: AgentUI;
  events?: ControllerEvents;
  /** Persist runtime setting changes for the next launch. */
  persistPreferences?: boolean;
}

export type PromptMode = "run" | "queue" | "steer";

export interface PromptOptions {
  mode?: PromptMode;
  model?: string;
  signal?: AbortSignal;
}

interface PrimaryEndpoint {
  baseUrl: string;
  apiKey: string | undefined;
  provider: Config["provider"];
  maxTokens: number;
  contextWindow: number;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseArgsObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw new Error(`${key} must be a string.`);
  return value;
}

/** Shared runtime used by the terminal CLI and the JSON-RPC backend. */
export class Controller {
  cwd: string;
  readonly args: CommonArgs;
  config: Config;
  provider: ReturnType<typeof createProvider>;
  session: Session;
  audit: AuditLog;
  checkpoints: CheckpointManager;
  permissions: PermissionManager;
  classifier: RiskClassifier;
  pricingResolver: PricingResolver;
  budget: BudgetManager;
  critic: Critic;
  tools: Tool[];
  fileState = new FileStateTracker();
  jobs = new BackgroundJobs();
  checks: PostEditChecks;
  hooks: HookRunner;
  skills: SkillRegistry;
  agents: SubagentDefinition[];
  lsp: LspManager;
  mcp: McpManager;
  registry: ModelRegistry;
  agent: Agent;
  ui: AgentUI;
  events: ControllerEvents;
  queued: string[] = [];
  running = false;
  private currentController: AbortController | undefined;
  private shuttingDown = false;
  private subagent: SubagentFactory;
  private subagentLimiter: ConcurrencyLimiter;
  private agentLimiters = new Map<string, ConcurrencyLimiter>();
  private primaryEndpoint: PrimaryEndpoint;
  private activeLocal: ModelInfo | undefined;
  private persistPreferences: boolean;

  constructor(options: ControllerOptions) {
    this.cwd = options.cwd;
    this.persistPreferences = options.persistPreferences === true;
    if (options.args.worktree) {
      const baseConfig = loadConfig(options.cwd);
      const worktree = findWorktree(options.cwd, baseConfig.worktree, options.args.worktree);
      if (!worktree) {
        const names = listWorktrees(options.cwd, baseConfig.worktree)
          .filter((entry) => !entry.main)
          .map((entry) => entry.name);
        throw new Error(
          names.length > 0
            ? `Unknown worktree "${options.args.worktree}". Available: ${names.join(", ")}.`
            : `Unknown worktree "${options.args.worktree}". Create one with /worktree new <name>.`,
        );
      }
      this.cwd = worktree.path;
    }
    this.args = options.args;
    this.ui = options.ui;
    this.events = options.events ?? {};
    this.config = loadConfig(this.cwd);
    if (options.args.profile) applyProfile(this.config, options.args.profile);
    applyArgsToConfig(this.config, options.args);
    applyOpenRouterKey(this.config, { cwd: this.cwd });

    const configuredModel = this.config.model;
    this.session = this.createSession(options.args);
    if (options.args.model) this.session.model = this.config.model;
    else if (this.session.model !== this.config.model) this.config.model = this.session.model;
    if (!options.args.model && this.config.model !== configuredModel) {
      this.rememberPreferences({ model: this.config.model });
    }

    this.primaryEndpoint = {
      baseUrl: this.config.baseUrl,
      apiKey: this.config.apiKey,
      provider: this.config.provider,
      maxTokens: this.config.maxTokens,
      contextWindow: this.config.contextWindow,
    };
    this.applyEndpointForModel(this.config.model);

    this.provider = createProvider(this.config);
    this.provider.setModel(this.config.model);
    this.provider.setSessionId(this.session.id);
    this.provider.setNoticeHandler((text) => this.ui.onNotice?.(text));

    this.registry = new ModelRegistry({
      baseUrl: this.config.baseUrl,
      provider: this.provider.kind,
      fallbackContext: this.config.contextWindow,
      fetch: async (signal) => this.provider.listModels(signal),
    });
    this.pricingResolver = new PricingResolver(this.config, this.provider);
    const cachedModels = this.registry.list();
    if (cachedModels.length > 0) this.pricingResolver.setModels(cachedModels);
    this.applyModelContext(cachedModels);

    this.budget = new BudgetManager(
      this.config,
      (model) => this.pricingResolver.cached(model),
      this.modelChain(),
      (text) => this.ui.onNotice?.(text),
    );
    this.budget.resetSessionSpend(this.session.totalCostUsd());
    this.critic = new Critic(this.config, this.budget, (text) => this.ui.onNotice?.(text));

    const initialMode =
      this.config.mode ?? (options.args.auto ? "auto" : options.args.plan ? "plan" : "build");
    this.permissions = new PermissionManager(
      this.config,
      initialMode === "plan",
      initialMode,
    );
    this.classifier = new RiskClassifier(this.config, this.provider, this.budget);
    this.audit = new AuditLog(this.session.id, { enabled: auditEnabled() });
    this.checkpoints = new CheckpointManager(this.session);
    this.skills = new SkillRegistry(this.cwd, this.config);
    this.agents = discoverAgents(this.cwd, this.config);
    this.subagentLimiter = new ConcurrencyLimiter(this.config.agents.maxConcurrency);
    this.checks = new PostEditChecks(this.config.postEditChecks);
    this.lsp = new LspManager(this.config.lsp);
    this.hooks = new HookRunner(this.config.hooks);
    this.mcp = new McpManager(this.config.mcpServers);
    this.subagent = {
      run: (request) => this.runSubagent(request),
    };
    this.tools = createTools({
      websearch: this.config.websearch,
      subagent: this.subagent,
      agents: this.agents.map((agent) => ({
        name: agent.name,
        description: agent.description,
      })),
    });
    this.agent = this.buildAgent();
    void this.pricingResolver.load();
  }

  /** Local GGUF files currently on disk (re-read so new downloads appear). */
  private localCatalog(): ModelInfo[] {
    if (!this.config.localModels.enabled) return [];
    return discoverLocalModels({ dir: this.config.localModels.dir });
  }

  private findLocalModel(id: string): ModelInfo | undefined {
    return this.localCatalog().find((model) => model.id === id);
  }

  private applyLocalConfig(local: ModelInfo): void {
    const env = process.env;
    this.config.baseUrl = runaiBaseUrl({ env });
    this.config.provider = "openai-chat";
    this.config.apiKey = runaiApiKey({ env });
    this.config.contextWindow = local.contextWindow ?? runaiContextSize({ env });
    const localMax = local.maxOutputTokens ?? runaiMaxTokens({ env });
    this.config.maxTokens = Math.max(
      1,
      Math.min(this.primaryEndpoint.maxTokens, localMax, this.config.contextWindow),
    );
  }

  private applyPrimaryConfig(): void {
    this.config.baseUrl = this.primaryEndpoint.baseUrl;
    this.config.apiKey = this.primaryEndpoint.apiKey;
    this.config.provider = this.primaryEndpoint.provider;
    this.config.maxTokens = this.primaryEndpoint.maxTokens;
    this.config.contextWindow = this.primaryEndpoint.contextWindow;
  }

  /** Point config at the endpoint that owns the model id. Returns true when it changed. */
  private applyEndpointForModel(model: string): boolean {
    const previousBaseUrl = this.config.baseUrl;
    const previousLocal = this.activeLocal?.id;
    const local = this.findLocalModel(model);
    if (local) {
      this.activeLocal = local;
      this.applyLocalConfig(local);
      this.config.model = model;
      return previousLocal !== local.id || previousBaseUrl !== this.config.baseUrl;
    }
    if (this.activeLocal) {
      this.activeLocal = undefined;
      this.applyPrimaryConfig();
      this.config.model = model;
      return true;
    }
    this.config.model = model;
    return false;
  }

  private async ensureLocalServer(local: ModelInfo): Promise<void> {
    if (!local.localPath) {
      throw new Error(`Local model "${local.id}" has no file path.`);
    }
    await ensureRunaiServer({
      env: process.env,
      modelPath: local.localPath,
      autoServe: this.config.localModels.autoServe,
    });
  }

  /** Replace provider-bound collaborators after an endpoint switch. */
  private rebuildProviderRuntime(): void {
    this.provider = createProvider(this.config);
    this.provider.setModel(this.config.model);
    this.provider.setSessionId(this.session.id);
    this.provider.setNoticeHandler((text) => this.ui.onNotice?.(text));
    this.registry = new ModelRegistry({
      baseUrl: this.config.baseUrl,
      provider: this.provider.kind,
      fallbackContext: this.config.contextWindow,
      fetch: async (signal) => this.provider.listModels(signal),
    });
    this.pricingResolver = new PricingResolver(this.config, this.provider);
    const cached = this.registry.list();
    const local = this.localCatalog();
    if (cached.length > 0 || local.length > 0) {
      this.pricingResolver.setModels([...local, ...cached]);
    }
    this.classifier = new RiskClassifier(this.config, this.provider, this.budget);
    this.agent = this.buildAgent();
  }

  /** The active model followed by its fallback chain, without duplicates. */
  private modelChain(): string[] {
    return [this.config.model, ...this.config.fallback.chain].filter(
      (model, index, all) => model.trim().length > 0 && all.indexOf(model) === index,
    );
  }

  private createSession(args: CommonArgs): Session {
    if (args.resume === true) {
      return Session.latest(this.cwd) ?? Session.create(this.cwd, this.config.model);
    }
    if (typeof args.resume === "string") return Session.load(args.resume);
    return Session.create(this.cwd, this.config.model);
  }

  private buildAgent(): Agent {
    return new Agent({
      provider: this.provider,
      tools: this.tools,
      permissions: this.permissions,
      session: this.session,
      config: this.config,
      ui: this.ui,
      audit: this.audit,
      checkpoints: this.checkpoints,
      pricing: this.pricingResolver.cached(this.config.model),
      fileState: this.fileState,
      checks: this.checks,
      lsp: this.lsp,
      hooks: this.hooks,
      skills: this.skills,
      mcp: this.mcp,
      jobs: this.jobs,
      registry: this.registry,
      classifier: this.classifier,
      budget: this.budget,
      critic: this.critic,
    });
  }

  /** Run SessionStart hooks once the runtime is assembled. */
  async start(): Promise<void> {
    if (!this.hooks.enabled) return;
    try {
      const outcome = await this.hooks.run("SessionStart", {
        cwd: this.cwd,
        sessionId: this.session.id,
        messages: this.session.messages.length,
      });
      if (outcome.output) this.ui.onNotice?.(outcome.output);
    } catch (error) {
      this.ui.onNotice?.(`SessionStart hook failed: ${messageOf(error)}`);
    }
  }

  /** Install a persisted session and refresh everything that mirrors it. */
  private activateSession(
    session: Session,
    audit: { action: string; id: string; forked_from?: string },
  ): void {
    this.session = session;
    this.audit.setSession(session.id);
    this.audit.event("session", audit);
    const endpointChanged = this.applyEndpointForModel(session.model);
    this.rememberPreferences({ model: this.config.model });
    if (endpointChanged) {
      this.rebuildProviderRuntime();
    } else {
      this.provider.setModel(this.config.model);
    }
    this.provider.setSessionId(session.id);
    this.budget.resetSessionSpend(session.totalCostUsd());
    this.budget.setModels(this.modelChain());
    this.checkpoints.setSession(session);
    this.rebuildAgent();
    this.events.onSession?.();
    this.emitState();
    this.emitUsage();
    this.emitHistory();
  }

  sessionValue(): Record<string, unknown> {
    return {
      id: this.session.id,
      title: this.session.title,
      cwd: this.session.cwd,
      model: this.session.model,
      messages: this.session.messages.length,
      estimated_tokens: this.session.contextTokens(),
      input_tokens: this.session.inputTokens,
      output_tokens: this.session.outputTokens,
    };
  }

  gitFields(): Record<string, unknown> {
    const info = readGitInfo(this.cwd);
    return { git_branch: info.branch ?? null, git_dirty: info.dirty };
  }

  /** Project and global Markdown commands available in this workspace. */
  commands(): ReturnType<typeof discoverCommands> {
    return discoverCommands(this.cwd);
  }

  stateValue(): Record<string, unknown> {
    return {
      session: this.sessionValue(),
      model: this.config.model,
      endpoint: this.config.baseUrl,
      api_key: Boolean(this.config.apiKey),
      plan: this.permissions.isPlanMode(),
      mode: this.permissions.mode(),
      yolo: this.config.yolo,
      reasoning: this.config.showReasoning,
      reasoning_effort: this.config.reasoningEffort ?? null,
      bell: this.config.bell,
      ...this.gitFields(),
    };
  }

  usageValue(): Record<string, unknown> {
    const cost = estimateCostWithPricing(
      this.pricingResolver.cached(this.config.model),
      this.session.inputTokens,
      this.session.outputTokens,
      {
        cachedInputTokens: this.session.cacheReadTokens,
        cacheWriteTokens: this.session.cacheWriteTokens,
      },
    );
    return {
      input_tokens: this.session.inputTokens,
      output_tokens: this.session.outputTokens,
      estimated: this.session.contextTokens(),
      context_window: this.config.contextWindow,
      messages: this.session.messages.length,
      cost: cost ?? 0,
      cost_known: cost !== undefined,
      cached_tokens: this.session.lastCacheReadTokens,
      cache_hit:
        this.session.lastPromptTokens > 0
          ? this.session.lastCacheReadTokens / this.session.lastPromptTokens
          : null,
      budget: this.budget.snapshot(),
    };
  }

  emitState(): void {
    this.events.onState?.();
  }

  emitUsage(): void {
    this.events.onUsage?.();
  }

  emitHistory(): void {
    this.events.onHistory?.();
  }

  emitQueue(): void {
    this.events.onQueue?.(this.queued, this.agent.takeSteeringPreview());
  }

  async runPrompt(
    input: string,
    options: PromptOptions = {},
  ): Promise<{ queued: boolean; cancelled?: boolean }> {
    const text = input.trim();
    if (!text) return { queued: false };
    const mode = options.mode ?? "run";
    if (this.running) {
      if (mode === "steer" && this.agent.steer(text)) {
        this.emitQueue();
        return { queued: true };
      }
      if (mode === "run") throw new Error("A request is already running.");
      this.queued.push(text);
      this.emitQueue();
      return { queued: true };
    }

    if (this.activeLocal) await this.ensureLocalServer(this.activeLocal);
    const controller = new AbortController();
    this.currentController = controller;
    this.running = true;
    const previousModel = this.config.model;
    if (options.model) {
      this.agent.setModel(options.model);
    }
    this.agent.setPricing(this.pricingResolver.cached(this.config.model));
    this.budget.setModels(this.modelChain());
    let cancelled = false;
    let failed = false;
    this.events.onTurnStart?.();
    try {
      await this.agent.run(expandMentions(text, this.cwd), controller.signal);
    } catch (error) {
      if (isAbortError(error)) {
        cancelled = true;
        this.ui.onNotice?.("Cancelled.");
      } else {
        failed = true;
        throw error;
      }
    } finally {
      this.running = false;
      this.currentController = undefined;
      for (const remainder of this.agent.takeSteering()) this.queued.unshift(remainder);
      try {
        this.session.save();
      } catch {
        // A failed save should not hide the turn result.
      }
      if (options.model) {
        this.agent.setModel(previousModel);
        this.agent.setPricing(this.pricingResolver.cached(previousModel));
      }
      this.events.onTurnEnd?.(cancelled, failed);
      this.emitState();
      this.emitUsage();
      this.emitQueue();
      void refreshGitInfo(this.cwd, { force: true })
        .then(() => this.emitState())
        .catch(() => {
          // Non-git workspaces keep their last state.
        });
      this.drainQueue();
    }
    return { queued: false, cancelled };
  }

  private drainQueue(): void {
    if (this.running || this.queued.length === 0 || this.shuttingDown) return;
    const next = this.queued.shift() as string;
    this.emitQueue();
    void this.runPrompt(next).catch((error) => this.ui.onNotice?.(messageOf(error)));
  }

  steer(text: string): boolean {
    if (!this.running) return false;
    const accepted = this.agent.steer(text);
    if (accepted) this.emitQueue();
    return accepted;
  }

  cancel(): void {
    this.currentController?.abort();
  }

  async checkConnection(): Promise<void> {
    this.events.onConnection?.("checking");
    try {
      if (this.activeLocal) await this.ensureLocalServer(this.activeLocal);
      const models = await this.loadModels();
      this.applyModelContext(models);
      this.agent.setPricing(this.pricingResolver.cached(this.config.model));
      this.events.onConnection?.("online", undefined, models.length);
      this.emitUsage();
    } catch (error) {
      if (error instanceof ProviderError && error.status === 404) {
        this.events.onConnection?.("online", undefined, 0);
      } else {
        this.events.onConnection?.("offline", messageOf(error));
      }
    }
  }

  async loadModels(force = false): Promise<ModelInfo[]> {
    const local = this.localCatalog();
    let remote: ModelInfo[] = [];
    try {
      remote = await this.registry.load({ force });
    } catch (error) {
      if (local.length === 0) throw error;
      remote = this.registry.list();
    }
    const models = mergeModelLists(remote, local);
    this.pricingResolver.setModels(models);
    this.applyModelContext(models);
    return models;
  }

  applyModelContext(models: ModelInfo[]): void {
    const active = models.find((model) => model.id === this.config.model);
    const context = active?.contextWindow ?? active?.context;
    if (context !== undefined && Number.isFinite(context) && context > 0) {
      this.config.contextWindow = Math.floor(context);
    }
  }

  rebuildAgent(): void {
    this.agent = this.buildAgent();
  }

  /** Rebuild workspace-scoped registries after changing the working directory. */
  private rebuildWorkspace(): void {
    this.skills = new SkillRegistry(this.cwd, this.config);
    this.agents = discoverAgents(this.cwd, this.config);
    this.tools = createTools({
      websearch: this.config.websearch,
      subagent: this.subagent,
      agents: this.agents.map((agent) => ({
        name: agent.name,
        description: agent.description,
      })),
    });
    this.agent = this.buildAgent();
  }

  private rememberPreferences(patch: Preferences): void {
    if (!this.persistPreferences) return;
    try {
      updatePreferences(patch);
    } catch (error) {
      this.ui.onNotice?.(`Could not save setting: ${messageOf(error)}`);
    }
  }

  async command(name: string, rawArgs: unknown = {}): Promise<unknown> {
    const args = parseArgsObject(rawArgs);
    switch (name) {
      case "model.set": {
        const model = stringArg(args, "model").trim();
        if (!model) throw new Error("model is required.");
        const local = this.findLocalModel(model);
        if (local) await this.ensureLocalServer(local);
        const endpointChanged = this.applyEndpointForModel(model);
        this.session.model = model;
        if (endpointChanged) {
          this.session.save();
          this.rebuildProviderRuntime();
        } else {
          this.agent.setModel(model);
        }
        this.agent.setPricing(this.pricingResolver.cached(this.config.model));
        this.budget.setModels(this.modelChain());
        void this.loadModels()
          .then(() => {
            this.agent.setPricing(this.pricingResolver.cached(this.config.model));
            this.emitUsage();
          })
          .catch(() => {
            // Context length and pricing are optional.
          });
        this.rememberPreferences({ model: this.config.model });
        this.events.onModel?.(this.config.model);
        this.emitState();
        return { model: this.config.model };
      }
      case "model.get":
        return { model: this.config.model };
      case "models.list":
        return this.loadModels();
      case "sessions.list":
        return Session.list(50);
      case "session.load": {
        const id = stringArg(args, "id").trim();
        this.activateSession(Session.load(id), { action: "load", id });
        return this.sessionValue();
      }
      case "session.fork": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const id = stringArg(args, "id").trim();
        this.activateSession(Session.fork(id), { action: "fork", id, forked_from: id });
        return { ...this.sessionValue(), forked_from: id };
      }
      case "session.clear":
        this.session.reset();
        this.audit.event("session", { action: "clear" });
        this.checkpoints.setSession(this.session);
        this.events.onSession?.();
        this.emitState();
        this.emitUsage();
        this.emitHistory();
        return this.sessionValue();
      case "session.rename": {
        const title = stringArg(args, "title").trim().slice(0, 200);
        if (!title) throw new Error("title is required.");
        const id =
          typeof args.id === "string" && args.id.trim() ? args.id.trim() : this.session.id;
        if (id === this.session.id) {
          this.session.title = title;
          this.session.save();
          this.events.onSession?.();
          this.emitState();
        } else {
          Session.rename(id, title);
        }
        this.audit.event("session", { action: "rename", id, title });
        return { id, title };
      }
      case "session.delete": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const id =
          typeof args.id === "string" && args.id.trim() ? args.id.trim() : this.session.id;
        const wasCurrent = id === this.session.id;
        if (!Session.delete(id)) throw new Error(`Session not found: ${id}`);
        this.audit.event("session", { action: "delete", id });
        if (wasCurrent) {
          const next = Session.create(this.cwd, this.config.model);
          this.activateSession(next, { action: "delete", id });
        } else {
          this.events.onSession?.();
        }
        return { deleted: id, current: wasCurrent };
      }
      case "session.export": {
        const id =
          typeof args.id === "string" && args.id.trim() ? args.id.trim() : this.session.id;
        if (id === this.session.id) this.session.save();
        const markdown =
          id === this.session.id ? this.session.markdown() : Session.exportMarkdown(id);
        const requested = typeof args.path === "string" ? args.path.trim() : "";
        const target = requested
          ? path.resolve(this.cwd, requested)
          : path.join(this.cwd, `justcode-${id}.md`);
        writeFileSync(target, markdown, "utf8");
        this.audit.event("session", { action: "export", id, path: target });
        return { id, path: target, bytes: Buffer.byteLength(markdown) };
      }
      case "btw.ask": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const question = stringArg(args, "question").trim();
        if (!question) throw new Error("question is required.");
        const messages: ChatMessage[] = [
          { role: "system", content: this.agent.systemPrompt },
          ...this.session.messages,
          { role: "user", content: question },
        ];
        const estimate = this.budget.estimate(messages, "", [this.config.model]);
        const reservation = this.budget.reserve(estimate, "side question");
        let answer: string;
        try {
          answer = await this.provider.complete(messages, {
            maxTokens: Math.min(this.config.maxTokens, 2000),
          });
          this.budget.release(reservation);
          this.budget.charge(
            this.config.model,
            estimate.inputTokens,
            Math.max(1, Math.ceil(answer.length / 4)),
          );
        } catch (error) {
          this.budget.release(reservation);
          throw error;
        }
        return { answer: answer.trim(), model: this.config.model };
      }
      case "context.get": {
        const system = estimateTokens([{ role: "system", content: this.agent.systemPrompt }]);
        const messages = this.session.estimatedTokens();
        const mcpTools = this.mcp.configured ? this.mcp.allTools() : [];
        const tools = Math.ceil(
          JSON.stringify(toolSchemas([...this.tools, ...mcpTools])).length / 4,
        );
        const byRole = {
          user: estimateTokens(this.session.messages.filter((message) => message.role === "user")),
          assistant: estimateTokens(
            this.session.messages.filter((message) => message.role === "assistant"),
          ),
          tool: estimateTokens(this.session.messages.filter((message) => message.role === "tool")),
        };
        const total = system + messages + tools;
        return {
          system,
          messages,
          tools,
          total,
          by_role: byRole,
          reported: this.session.lastPromptTokens,
          context_window: this.config.contextWindow,
          compact_at: this.config.compactAt,
          threshold: Math.floor(
            this.config.contextWindow * this.config.compactAt - this.config.maxTokens,
          ),
          remaining: Math.max(0, this.config.contextWindow - total),
        };
      }
      case "session.compact": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const compacted = await this.session.compact(
          this.provider,
          this.config,
          undefined,
          this.budget,
        );
        this.audit.event("session", {
          action: "compact",
          compacted,
          estimated_tokens: this.session.estimatedTokens(),
        });
        this.emitState();
        this.emitUsage();
        this.events.onNotice?.(
          compacted
            ? `Compacted. Estimated context is now ~${this.session.estimatedTokens().toLocaleString()} tokens.`
            : "Nothing to compact yet.",
        );
        return { compacted };
      }
      case "session.info":
        return this.sessionValue();
      case "checkpoints.list": {
        const limit =
          typeof args.limit === "number" && Number.isFinite(args.limit)
            ? Math.max(1, Math.min(100, Math.floor(args.limit)))
            : 20;
        const list = this.checkpoints.history(limit);
        return { checkpoints: list, lines: list.map(formatCheckpoint) };
      }
      case "checkpoint.create": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const label = stringArg(args, "label").trim().slice(0, 120);
        const checkpoint = this.checkpoints.manual(label);
        this.audit.event("checkpoint", {
          action: "create",
          id: checkpoint.id,
          label: checkpoint.label,
        });
        return { checkpoint, line: formatCheckpoint(checkpoint) };
      }
      case "checkpoint.rewind": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const id =
          typeof args.id === "number"
            ? Math.floor(args.id)
            : Number.parseInt(String(args.id ?? ""), 10);
        if (!Number.isFinite(id) || id <= 0) throw new Error("A checkpoint id is required.");
        const preview = await this.checkpoints.previewRewind(id);
        if (preview.files.length > 0) {
          if (!this.ui.askPermission) {
            return {
              cancelled: true,
              checkpoint: preview.checkpoint,
              files: preview.files,
              warnings: preview.warnings,
              restored_files: [],
              removed_files: [],
              partial: preview.checkpoint.partial,
              line: "Rewind cancelled: no approval UI is available.",
            };
          }
          const answer = await this.ui.askPermission(
            "rewind",
            `restore ${preview.files.length} ${
              preview.files.length === 1 ? "file" : "files"
            }`,
            { checkpoint: id, files: preview.files },
          );
          if (answer === "deny") {
            return {
              cancelled: true,
              checkpoint: preview.checkpoint,
              files: preview.files,
              warnings: preview.warnings,
              restored_files: [],
              removed_files: [],
              partial: preview.checkpoint.partial,
              line: "Rewind cancelled.",
            };
          }
        }
        const result = await this.checkpoints.rewind(id);
        this.audit.event("checkpoint", {
          action: "rewind",
          id: result.checkpoint.id,
          pre_rewind_id: result.preRewindId,
          restored_files: result.restoredFiles.length,
          removed_files: result.removedFiles.length,
          partial: result.partial,
        });
        this.events.onSession?.();
        this.emitState();
        this.emitUsage();
        this.emitHistory();
        return {
          checkpoint: result.checkpoint,
          pre_rewind_id: result.preRewindId,
          files: preview.files,
          restored_files: result.restoredFiles,
          removed_files: result.removedFiles,
          warnings: result.warnings,
          partial: result.partial,
          line: formatRewind(result),
        };
      }
      case "plan.set":
        this.permissions.setPlanMode(args.enabled === true);
        this.audit.event("mode", {
          action: "plan",
          plan: this.permissions.isPlanMode(),
          mode: this.permissions.mode(),
        });
        this.emitState();
        return { plan: this.permissions.isPlanMode() };
      case "mode.set": {
        const mode = stringArg(args, "mode").trim();
        if (!this.permissions.setMode(mode)) {
          throw new Error(`Unknown mode "${mode}". Use plan, build, or auto.`);
        }
        this.config.mode = this.permissions.mode();
        this.audit.event("mode", {
          action: "set",
          plan: this.permissions.isPlanMode(),
          mode: this.permissions.mode(),
        });
        this.rememberPreferences({ mode: this.permissions.mode() });
        this.emitState();
        return { mode: this.permissions.mode() };
      }
      case "yolo.set":
        this.config.yolo = args.enabled === true;
        this.audit.event("mode", { action: "yolo", yolo: this.config.yolo });
        this.emitState();
        return { yolo: this.config.yolo };
      case "reasoning.set":
        this.config.showReasoning = args.enabled === true;
        this.rememberPreferences({ showReasoning: this.config.showReasoning });
        this.emitState();
        return { reasoning: this.config.showReasoning };
      case "reasoning.effort": {
        const raw = args.effort;
        let effort: ReasoningEffort | undefined;
        if (raw === null || raw === undefined) effort = undefined;
        else if (typeof raw === "string") {
          const normalized = raw.trim().toLowerCase();
          effort =
            normalized === "" || normalized === "auto" || normalized === "default"
              ? undefined
              : parseReasoningEffort(normalized);
          if (!effort && normalized !== "" && normalized !== "auto" && normalized !== "default") {
            throw new Error(
              `Invalid reasoning effort "${raw}". Use ${REASONING_EFFORTS.join(", ")} (or off).`,
            );
          }
        } else throw new Error("effort must be a string or null.");
        this.config.reasoningEffort = effort;
        this.provider.setReasoningEffort(effort);
        this.rememberPreferences({ reasoningEffort: effort ?? null });
        this.emitState();
        return { reasoning_effort: effort ?? null };
      }
      case "budget.get":
        return this.budget.snapshot();
      case "budget.set": {
        const budget = { ...this.config.budget };
        for (const field of ["sessionUsd", "turnUsd", "dailyUsd"] as const) {
          if (!(field in args)) continue;
          const value = args[field];
          if (value === null || value === "" || value === "off") {
            budget[field] = undefined;
          } else if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
            budget[field] = value;
          } else {
            throw new Error(`budget.${field} must be a non-negative number or null.`);
          }
        }
        this.config.budget = budget;
        this.budget.setModels(this.modelChain());
        this.budget.syncDailySpend();
        return this.budget.snapshot();
      }
      case "fallback.get":
        return { chain: [...this.config.fallback.chain], model: this.config.model };
      case "fallback.set": {
        let chain: string[] = [];
        if (Array.isArray(args.chain)) {
          chain = args.chain
            .filter((entry): entry is string => typeof entry === "string")
            .map((entry) => entry.trim())
            .filter(Boolean);
        } else if (typeof args.model === "string") {
          chain = args.model
            .split(/[,\s]+/)
            .map((entry) => entry.trim())
            .filter(Boolean);
        }
        this.config.fallback.chain = chain;
        this.provider.setFallbackChain(chain);
        this.budget.setModels(this.modelChain());
        return { chain: [...chain], model: this.config.model };
      }
      case "critic.get":
        return {
          enabled: this.config.critic.enabled,
          model: this.config.critic.model ?? null,
          on: [...this.config.critic.on],
        };
      case "critic.set": {
        if (args.model !== undefined) {
          this.config.critic.model =
            typeof args.model === "string" && args.model.trim()
              ? args.model.trim()
              : undefined;
        }
        if (args.enabled !== undefined) {
          if (typeof args.enabled !== "boolean") throw new Error("enabled must be true or false.");
          this.config.critic.enabled = args.enabled;
        }
        this.config.critic.enabled =
          this.config.critic.enabled && Boolean(this.config.critic.model);
        this.critic = new Critic(this.config, this.budget, (text) =>
          this.ui.onNotice?.(text),
        );
        this.rebuildAgent();
        return {
          enabled: this.config.critic.enabled,
          model: this.config.critic.model ?? null,
          on: [...this.config.critic.on],
        };
      }
      case "goal.get":
        return this.session.goal ?? null;
      case "goal.set": {
        if (args.judgeModel !== undefined) {
          this.config.goal.judgeModel =
            typeof args.judgeModel === "string" && args.judgeModel.trim()
              ? args.judgeModel.trim()
              : undefined;
        }
        if (args.maxIterations !== undefined) {
          const value = args.maxIterations;
          if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
            throw new Error("maxIterations must be a number of at least 1.");
          }
          this.config.goal.maxIterations = Math.floor(value);
        }
        return {
          judgeModel: this.config.goal.judgeModel ?? null,
          maxIterations: this.config.goal.maxIterations,
        };
      }
      case "goal.start": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const objective = stringArg(args, "objective").trim();
        if (!objective) throw new Error("objective is required.");
        const judgeModel = this.config.goal.judgeModel;
        if (!judgeModel) {
          throw new Error(
            "Set goal.judgeModel in the config (or run /goal model <id>) before starting a goal.",
          );
        }
        if (
          !this.config.goal.allowSameFamily &&
          sameModelFamily(this.config.model, judgeModel)
        ) {
          throw new Error(
            `The judge ${judgeModel} is in the same model family as ${this.config.model}. ` +
              "Pick a different family or set goal.allowSameFamily = true.",
          );
        }
        const state = createGoalState(objective, this.config.goal.maxIterations);
        this.session.goal = state;
        this.session.save();
        this.emitState();
        void this.runGoalLoop(state);
        return state;
      }
      case "goal.stop": {
        const state = this.session.goal;
        if (state && state.status === "running") {
          state.status = "stopped";
          state.error = "Stopped by the user.";
          state.updatedAt = Date.now();
          this.session.save();
          this.cancel();
          this.emitState();
        }
        return state ?? null;
      }
      case "cost.get": {
        const cost = estimateCostWithPricing(
          this.pricingResolver.cached(this.config.model),
          this.session.inputTokens,
          this.session.outputTokens,
          {
            cachedInputTokens: this.session.cacheReadTokens,
            cacheWriteTokens: this.session.cacheWriteTokens,
          },
        );
        return {
          session: this.sessionValue(),
          estimated_tokens: this.session.contextTokens(),
          input_tokens: this.session.inputTokens,
          output_tokens: this.session.outputTokens,
          context_window: this.config.contextWindow,
          cost: cost ?? 0,
          cost_known: cost !== undefined,
          budget: this.budget.snapshot(),
          turns: this.session.recentTurns(20),
        };
      }
      case "audit.list": {
        const limit =
          typeof args.limit === "number" && Number.isFinite(args.limit)
            ? Math.max(1, Math.min(500, Math.floor(args.limit)))
            : 50;
        const events = this.audit.tail(limit);
        return {
          path: this.audit.path,
          events,
          lines: events.map(formatAuditEvent),
        };
      }
      case "tools.list":
        return this.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          readOnly: tool.readOnly,
          mode: this.permissions.decide(
            tool.name,
            tool.readOnly,
            tool.planSafe === true,
          ),
        }));
      case "commands.list":
        return discoverCommands(this.cwd).map((command) => ({
          name: command.name,
          description: command.description,
          source: command.source,
        }));
      case "agents.list":
        return this.agentList();
      case "skills.list":
        return this.skills.list().map((skill) => ({
          name: skill.name,
          description: skill.description,
          source: skill.source,
          path: skill.path,
        }));
      case "ps.list":
        return this.jobs.list().map((job) => ({ ...job, line: formatJob(job) }));
      case "mcp.list": {
        const states = await this.mcp.discover();
        return states.map((state) => ({
          name: state.name,
          connected: state.connected,
          error: state.error,
          tools: state.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            readOnly: tool.readOnly,
            enabled:
              (!state.config.enabledTools ||
                state.config.enabledTools.length === 0 ||
                state.config.enabledTools.includes(tool.name)) &&
              !(state.config.disabledTools ?? []).includes(tool.name),
          })),
        }));
      }
      case "mcp.tool.set": {
        const server = stringArg(args, "server").trim();
        const tool = stringArg(args, "tool").trim();
        const config = this.config.mcpServers[server];
        if (!config) throw new Error(`Unknown MCP server: ${server}`);
        const enabled = args.enabled !== false;
        const disabled = new Set(config.disabledTools ?? []);
        if (enabled) disabled.delete(tool);
        else disabled.add(tool);
        config.disabledTools = [...disabled];
        if (config.enabledTools && config.enabledTools.length > 0) {
          config.enabledTools = enabled
            ? [...new Set([...config.enabledTools, tool])]
            : config.enabledTools.filter((name) => name !== tool);
        }
        return { server, tool, enabled };
      }
      case "custom.run": {
        const customName = stringArg(args, "name").trim();
        const command = findCommand(discoverCommands(this.cwd), customName);
        if (!command) throw new Error(`Unknown command: ${customName}`);
        const prompt = expandCommand(command, stringArg(args, "arguments"));
        this.audit.event("command", {
          action: "custom",
          name: command.name,
          prompt: redact(prompt.slice(0, 500)),
        });
        this.events.onNotice?.(`Ran /${command.name}.`);
        void this.runPrompt(prompt, { model: command.model }).catch((error) =>
          this.ui.onNotice?.(messageOf(error)),
        );
        return { name: command.name };
      }
      case "files.list":
        return listFiles(this.cwd, stringArg(args, "query"));
      case "shell.run": {
        const command = stringArg(args, "command").trim();
        if (!command) throw new Error("command is required.");
        if (this.permissions.isPlanMode()) {
          throw new Error("Plan mode is read-only. Switch modes to run shell commands.");
        }
        if (this.permissions.decide("bash", false, false, { command }) === "deny") {
          throw new Error('Permission for "bash" is set to deny.');
        }
        const started = Date.now();
        this.audit.event("shell", {
          action: "run",
          args: summarizeArgs("bash", { command }),
        });
        const output = await bashTool.execute(
          { command },
          { cwd: this.cwd, config: this.config, services: { jobs: this.jobs, onNotice: (text) => this.ui.onNotice?.(text) } },
        );
        this.audit.event("shell", {
          action: "result",
          duration_ms: Date.now() - started,
          bytes: Buffer.byteLength(typeof output === "string" ? output : output.text),
        });
        this.emitState();
        return {
          output: typeof output === "string" ? output : output.text,
          duration_ms: Date.now() - started,
        };
      }
      case "connection.check":
        await this.checkConnection();
        return { checked: true };
      case "init": {
        const { generateInstructions } = await import("./init.ts");
        const target = await generateInstructions(
          this.provider,
          this.session,
          this.config,
          (text) => this.ui.onStatus?.(text),
          async (file) => {
            if (!this.ui.askPermission) {
              throw new Error(
                "JUSTCODE.md needs approval, but no approval UI is available.",
              );
            }
            const relative = path.relative(this.session.cwd, file) || file;
            const answer = await this.ui.askPermission(
              "init",
              `write ${relative}`,
              { path: file },
            );
            return answer !== "deny";
          },
          this.budget,
        );
        this.ui.onStatus?.("");
        this.events.onNotice?.(`Created ${target}.`);
        return { path: target };
      }
      case "worktree.list":
        return this.worktrees();
      case "worktree.new": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const name = stringArg(args, "name").trim();
        if (!name) throw new Error("name is required.");
        const base = typeof args.base === "string" && args.base.trim() ? args.base.trim() : undefined;
        const created = createWorktree(this.cwd, this.config.worktree, name, base);
        this.audit.event("worktree", { action: "new", path: created.path, branch: created.branch });
        this.events.onNotice?.(`Created worktree ${created.name} at ${created.path}.`);
        return { worktree: created };
      }
      case "worktree.remove": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const name = stringArg(args, "name").trim();
        if (!name) throw new Error("name is required.");
        const removed = removeWorktree(
          this.cwd,
          this.config.worktree,
          name,
          args.force === true,
        );
        this.audit.event("worktree", { action: "remove", path: removed.path });
        this.events.onNotice?.(`Removed worktree ${removed.name}.`);
        return { worktree: removed };
      }
      case "worktree.switch": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const name = stringArg(args, "name").trim();
        if (!name) throw new Error("name is required.");
        const target = findWorktree(this.cwd, this.config.worktree, name);
        if (!target) throw new Error(`Unknown worktree "${name}".`);
        this.cwd = target.path;
        this.rebuildWorkspace();
        this.audit.event("worktree", { action: "switch", path: target.path });
        const next = Session.create(this.cwd, this.config.model);
        this.activateSession(next, { action: "worktree", id: target.path });
        this.events.onNotice?.(`Switched to worktree ${target.name} at ${target.path}.`);
        return { worktree: target, session: this.sessionValue() };
      }
      case "review.start": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        if (!inGitRepository(this.cwd)) throw new Error("Not inside a git repository.");
        const bundle = collectReview(this.cwd, {
          staged: args.staged === true,
          base: typeof args.base === "string" && args.base.trim() ? args.base.trim() : undefined,
        });
        const previous = this.permissions.mode();
        this.permissions.setMode("plan");
        this.emitState();
        this.audit.event("review", {
          action: "start",
          command: bundle.command,
          empty: bundle.empty,
        });
        try {
          await this.runPrompt(reviewPrompt(bundle));
        } finally {
          this.permissions.setMode(previous);
          this.emitState();
        }
        return {
          command: bundle.command,
          empty: bundle.empty,
          status: bundle.status,
          stat: bundle.stat,
        };
      }
      case "shutdown":
        await this.dispose();
        return {};
      default:
        throw new Error(`Unknown command: ${name}`);
    }
  }

  async setModelContext(model: string): Promise<void> {
    try {
      const models = await this.loadModels();
      const active = models.find((entry) => entry.id === model);
      if (active?.contextWindow && active.contextWindow > 0) {
        this.config.contextWindow = active.contextWindow;
      }
    } catch {
      // Context length is optional.
    }
  }

  /** Drive an autonomous `/goal` run, judging each turn independently. */
  private async runGoalLoop(state: GoalState): Promise<void> {
    const judgeModel = this.config.goal.judgeModel;
    if (!judgeModel) return;
    const judgeProvider = createSideProvider(
      this.config,
      judgeModel,
      this.config.goal.judgeProfile,
    );
    const detector = new LoopDetector({
      window: this.config.goal.loopWindow,
      maxStall: this.config.goal.maxStall,
    });
    let prompt = goalPrompt(state.objective);
    try {
      for (let iteration = 1; iteration <= state.maxIterations; iteration++) {
        if (state.status !== "running") break;
        const outcome = await this.runPrompt(prompt);
        if (outcome.cancelled) {
          state.status = "stopped";
          state.error = "Stopped by the user.";
          break;
        }
        if (state.status !== "running") break;

        const transcript = this.session.messages
          .slice(-24)
          .map((message) => {
            const text = (message.content ?? "").slice(0, 2_000);
            if (message.role === "assistant" && message.tool_calls?.length) {
              return `assistant: ${text}\n[tools: ${message.tool_calls
                .map((call) => call.function.name)
                .join(", ")}]`;
            }
            return `${message.role}: ${text}`;
          })
          .join("\n");

        const judge = await judgeGoal({
          provider: judgeProvider,
          model: judgeModel,
          config: this.config,
          budget: this.budget,
          objective: state.objective,
          iteration,
          context: { transcript },
        });
        state.iteration = iteration;
        state.lastJudge = judge;
        state.updatedAt = Date.now();
        state.history.push({
          iteration,
          score: judge.score,
          done: judge.done,
          blockers: judge.blockers,
          at: Date.now(),
        });
        state.bestScore = Math.max(state.bestScore, judge.score);
        detector.observeJudge(judge.score, judge.blockers);
        this.session.goal = state;
        this.session.save();
        this.emitState();
        this.ui.onNotice?.(
          judge.done
            ? `Goal judge: complete after ${iteration} iteration${iteration === 1 ? "" : "s"}.`
            : `Goal judge: score ${judge.score.toFixed(2)}` +
                (judge.blockers[0] ? ` · ${judge.blockers[0]}` : ""),
        );
        if (judge.done) {
          state.status = "done";
          break;
        }
        if (detector.stalled || detector.repeatingBlocker()) {
          state.status = "stopped";
          state.error =
            detector.repeatingBlocker() ??
            `The judge saw no progress for ${this.config.goal.maxStall} iterations.`;
          break;
        }
        prompt = followUpPrompt(judge);
      }
      if (state.status === "running") {
        state.status = "stopped";
        state.error = `Reached the limit of ${state.maxIterations} iterations.`;
      }
    } catch (error) {
      if (isAbortError(error)) {
        state.status = "stopped";
      } else {
        state.status = "failed";
        state.error = messageOf(error);
      }
    } finally {
      state.updatedAt = Date.now();
      this.session.goal = state;
      this.session.save();
      this.emitState();
      if (state.status === "failed" && state.error) this.ui.onNotice?.(state.error);
    }
  }

  /** Read-only child agent used by the task tool. */
  private async runSubagent(request: SubagentRequest): Promise<SubagentResult> {
    const agent = request.agent ? findAgent(this.agents, request.agent) : undefined;
    if (request.agent && !agent) {
      const names = this.agents.map((entry) => entry.name);
      throw new Error(
        names.length > 0
          ? `Unknown agent "${request.agent}". Available agents: ${names.join(", ")}.`
          : `Unknown agent "${request.agent}". No custom agents are configured. Add Markdown files under .justcode/agents/.`,
      );
    }
    const model = request.model || agent?.model || this.config.smallModel || this.config.model;
    const childConfig: Config = {
      ...this.config,
      model,
      permissions: {},
      permissionRules: [],
      yolo: false,
      maxTokens: Math.min(this.config.maxTokens, 4096),
    };
    const provider = createProvider(childConfig);
    const session = new Session({
      cwd: this.cwd,
      model,
      persist: false,
    });
    const allowed = new Set(agent?.tools ?? []);
    const tools = this.tools.filter(
      (tool) =>
        tool.readOnly &&
        tool.name !== "task" &&
        tool.name !== "tool_search" &&
        tool.name !== "ask_user" &&
        (allowed.size === 0 || allowed.has(tool.name)),
    );
    const permissions = new PermissionManager(
      { ...childConfig, permissions: Object.fromEntries(tools.map((tool) => [tool.name, "allow"])) },
      true,
    );
    const perAgent =
      agent && agent.concurrency !== undefined
        ? this.agentLimiter(agent.name, agent.concurrency)
        : undefined;
    const releaseGlobal = await this.subagentLimiter.acquire(request.signal);
    let releaseAgent: (() => void) | undefined;
    try {
      releaseAgent = perAgent ? await perAgent.acquire(request.signal) : undefined;
    } catch (error) {
      releaseGlobal();
      throw error;
    }
    try {
      const agentRuntime = new Agent({
        provider,
        tools,
        permissions,
        session,
        config: childConfig,
        ui: { onText() {} },
        maxIterations: agent?.maxIterations ?? 20,
        fileState: this.fileState,
        skills: this.skills,
        registry: this.registry,
        budget: this.budget,
        budgetTurn: false,
        systemPromptAppend: agent?.instructions,
      });
      await agentRuntime.run(request.prompt, request.signal);
    } finally {
      releaseAgent?.();
      releaseGlobal();
    }
    // The child is ephemeral, but its tokens still count against the parent
    // session's totals and the current turn's cost.
    this.session.absorbUsage(session);
    const text = session.messages
      .filter((message): message is ChatMessage & { role: "assistant" } => message.role === "assistant")
      .map((message) => message.content ?? "")
      .filter(Boolean)
      .join("\n\n");
    return {
      text: text || "(the subagent returned no text)",
      model,
      inputTokens: session.inputTokens,
      outputTokens: session.outputTokens,
    };
  }

  private agentLimiter(name: string, max: number): ConcurrencyLimiter {
    let limiter = this.agentLimiters.get(name);
    if (!limiter) {
      limiter = new ConcurrencyLimiter(max);
      this.agentLimiters.set(name, limiter);
    }
    return limiter;
  }

  /** Custom agents visible to this workspace. */
  agentList(): ReturnType<typeof summarizeAgent>[] {
    return this.agents.map((agent) =>
      summarizeAgent(agent, this.config.agents.maxConcurrency),
    );
  }

  /** Worktrees for this repository, including the main worktree. */
  worktrees(): Array<Record<string, unknown>> {
    let entries;
    try {
      entries = listWorktrees(this.cwd, this.config.worktree);
    } catch {
      return [];
    }
    return entries.map((worktree) => ({
      ...worktree,
      line: `${worktree.main ? "*" : worktree.current ? ">" : " "} ${worktree.name}${
        worktree.branch ? ` (${worktree.branch})` : ""
      }  ${worktree.path}`,
    }));
  }

  async dispose(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.currentController?.abort();
    this.lsp.close();
    this.mcp.close();
    const jobs = this.jobs.dispose();
    try {
      this.session.save();
    } catch {
      // Shutdown is best-effort.
    }
    // Let an in-flight shadow snapshot finish before the process exits, then
    // persist any state the snapshot updated.
    await this.checkpoints.shutdown();
    await jobs;
    try {
      this.session.save();
    } catch {
      // Shutdown is best-effort.
    }
  }
}

/** Commands that are cheap enough to answer while a turn is running. */
export const READ_ONLY_COMMANDS = new Set([
  "model.get",
  "models.list",
  "sessions.list",
  "session.info",
  "checkpoints.list",
  "cost.get",
  "budget.get",
  "fallback.get",
  "critic.get",
  "goal.get",
  "audit.list",
  "tools.list",
  "commands.list",
  "agents.list",
  "worktree.list",
  "files.list",
  "skills.list",
  "ps.list",
  "mcp.list",
]);
