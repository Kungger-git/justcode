import { existsSync, readdirSync, statSync } from "node:fs";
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
import { CheckpointManager, formatCheckpoint, formatRewind } from "./checkpoints.ts";
import { PostEditChecks } from "./checks.ts";
import {
  REASONING_EFFORTS,
  applyOpenRouterKey,
  estimateCostWithPricing,
  loadConfig,
  parseReasoningEffort,
} from "./config.ts";
import type { Config, ReasoningEffort } from "./config.ts";
import { discoverCommands, expandCommand, findCommand } from "./commands.ts";
import { ProviderError, isAbortError } from "./errors.ts";
import { readGitInfo, refreshGitInfo } from "./git.ts";
import { HookRunner } from "./hooks.ts";
import { McpManager } from "./mcp/manager.ts";
import { expandMentions, listFiles } from "./mentions.ts";
import type { ModelInfo } from "./models/types.ts";
import { ModelRegistry } from "./models/registry.ts";
import { PermissionManager } from "./permissions.ts";
import { PricingResolver } from "./pricing.ts";
import { createProvider } from "./provider.ts";
import { Session } from "./session.ts";
import { SkillRegistry } from "./skills.ts";
import { BackgroundJobs, formatJob } from "./tools/background.ts";
import { bashTool } from "./tools/bash.ts";
import { applyEdit } from "./tools/edit.ts";
import { FileStateTracker } from "./tools/file-state.ts";
import { createTools } from "./tools/index.ts";
import type { Tool } from "./tools/index.ts";
import { resolveWorkspacePath } from "./tools/paths.ts";
import type { SubagentFactory, SubagentRequest, SubagentResult } from "./tools/task.ts";
import { resetTodos } from "./tools/todo.ts";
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
}

export type PromptMode = "run" | "queue" | "steer";

export interface PromptOptions {
  mode?: PromptMode;
  model?: string;
  signal?: AbortSignal;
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
  readonly cwd: string;
  readonly args: CommonArgs;
  config: Config;
  provider: ReturnType<typeof createProvider>;
  session: Session;
  audit: AuditLog;
  checkpoints: CheckpointManager;
  permissions: PermissionManager;
  pricingResolver: PricingResolver;
  tools: Tool[];
  fileState = new FileStateTracker();
  jobs = new BackgroundJobs();
  checks: PostEditChecks;
  hooks: HookRunner;
  skills: SkillRegistry;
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

  constructor(options: ControllerOptions) {
    this.cwd = options.cwd;
    this.args = options.args;
    this.ui = options.ui;
    this.events = options.events ?? {};
    this.config = loadConfig(options.cwd);
    applyArgsToConfig(this.config, options.args);
    applyOpenRouterKey(this.config, { cwd: options.cwd });

    this.session = this.createSession(options.args);
    if (options.args.model) this.session.model = this.config.model;
    else if (this.session.model !== this.config.model) this.config.model = this.session.model;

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

    this.permissions = new PermissionManager(this.config, options.args.plan);
    this.audit = new AuditLog(this.session.id, { enabled: auditEnabled() });
    this.checkpoints = new CheckpointManager(this.session);
    this.skills = new SkillRegistry(this.cwd, this.config);
    this.checks = new PostEditChecks(this.config.postEditChecks);
    this.hooks = new HookRunner(this.config.hooks);
    this.mcp = new McpManager(this.config.mcpServers);
    this.subagent = {
      run: (request) => this.runSubagent(request),
    };
    this.tools = createTools({
      websearch: this.config.websearch,
      subagent: this.subagent,
    });
    this.agent = this.buildAgent();
    void this.pricingResolver.load();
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
      hooks: this.hooks,
      skills: this.skills,
      mcp: this.mcp,
      jobs: this.jobs,
      registry: this.registry,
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
    this.config.model = session.model;
    this.provider.setModel(this.config.model);
    this.provider.setSessionId(session.id);
    resetTodos();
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
      estimated_tokens: this.session.estimatedTokens(),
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
      ...this.gitFields(),
    };
  }

  usageValue(): Record<string, unknown> {
    const cost = estimateCostWithPricing(
      this.pricingResolver.cached(this.config.model),
      this.session.inputTokens,
      this.session.outputTokens,
    );
    return {
      input_tokens: this.session.inputTokens,
      output_tokens: this.session.outputTokens,
      estimated: this.session.estimatedTokens(),
      context_window: this.config.contextWindow,
      messages: this.session.messages.length,
      cost: cost ?? 0,
      cost_known: cost !== undefined,
      cached_tokens: this.session.lastCacheReadTokens,
      cache_hit:
        this.session.lastPromptTokens > 0
          ? this.session.lastCacheReadTokens / this.session.lastPromptTokens
          : null,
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

  async runPrompt(input: string, options: PromptOptions = {}): Promise<{ queued: boolean }> {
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

    const controller = new AbortController();
    this.currentController = controller;
    this.running = true;
    const previousModel = this.config.model;
    if (options.model) {
      this.agent.setModel(options.model);
    }
    this.agent.setPricing(this.pricingResolver.cached(this.config.model));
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
    return { queued: false };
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
    const models = await this.registry.load({ force });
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

  async command(name: string, rawArgs: unknown = {}): Promise<unknown> {
    const args = parseArgsObject(rawArgs);
    switch (name) {
      case "model.set": {
        const model = stringArg(args, "model").trim();
        if (!model) throw new Error("model is required.");
        this.agent.setModel(model);
        this.agent.setPricing(this.pricingResolver.cached(this.config.model));
        void this.loadModels()
          .then(() => {
            this.agent.setPricing(this.pricingResolver.cached(this.config.model));
            this.emitUsage();
          })
          .catch(() => {
            // Context length and pricing are optional.
          });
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
        resetTodos();
        this.checkpoints.setSession(this.session);
        this.events.onSession?.();
        this.emitState();
        this.emitUsage();
        this.emitHistory();
        return this.sessionValue();
      case "session.compact": {
        if (this.running) throw new Error("Wait for the current request to finish.");
        const compacted = await this.session.compact(this.provider, this.config);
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
        const result = this.checkpoints.rewind(id);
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
          throw new Error(`Unknown mode "${mode}". Use plan or build.`);
        }
        this.audit.event("mode", {
          action: "set",
          plan: this.permissions.isPlanMode(),
          mode: this.permissions.mode(),
        });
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
        this.emitState();
        return { reasoning_effort: effort ?? null };
      }
      case "cost.get": {
        const cost = estimateCostWithPricing(
          this.pricingResolver.cached(this.config.model),
          this.session.inputTokens,
          this.session.outputTokens,
        );
        return {
          session: this.sessionValue(),
          estimated_tokens: this.session.estimatedTokens(),
          input_tokens: this.session.inputTokens,
          output_tokens: this.session.outputTokens,
          context_window: this.config.contextWindow,
          cost: cost ?? 0,
          cost_known: cost !== undefined,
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
          })),
        }));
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
          { cwd: this.cwd, config: this.config, services: { jobs: this.jobs } },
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
        const target = await generateInstructions(this.provider, this.session, this.config, (text) =>
          this.ui.onStatus?.(text),
        );
        this.ui.onStatus?.("");
        this.events.onNotice?.(`Created ${target}.`);
        return { path: target };
      }
      case "shutdown":
        this.dispose();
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

  /** Read-only child agent used by the task tool. */
  private async runSubagent(request: SubagentRequest): Promise<SubagentResult> {
    const model = request.model || this.config.smallModel || this.config.model;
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
    const tools = this.tools.filter(
      (tool) => tool.readOnly && tool.name !== "task" && tool.name !== "tool_search",
    );
    const permissions = new PermissionManager(
      { ...childConfig, permissions: Object.fromEntries(tools.map((tool) => [tool.name, "allow"])) },
      true,
    );
    const agent = new Agent({
      provider,
      tools,
      permissions,
      session,
      config: childConfig,
      ui: { onText() {} },
      maxIterations: 20,
      fileState: this.fileState,
      skills: this.skills,
      registry: this.registry,
    });
    await agent.run(request.prompt, request.signal);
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

  dispose(): void {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.currentController?.abort();
    this.jobs.dispose();
    this.mcp.close();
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
  "audit.list",
  "tools.list",
  "commands.list",
  "files.list",
  "skills.list",
  "ps.list",
  "mcp.list",
]);
