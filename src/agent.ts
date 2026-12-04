import { digestOutput, summarizeArgs } from "./audit.ts";
import type { AuditSink } from "./audit.ts";
import { changedFiles, PostEditChecks } from "./checks.ts";
import { isFileTool } from "./checkpoints.ts";
import type { CheckpointSink } from "./checkpoints.ts";
import { estimateCostWithPricing } from "./config.ts";
import type { Config, Pricing } from "./config.ts";
import { clearDiffCache } from "./diff-cache.ts";
import { isAbortError } from "./errors.ts";
import { invalidateGitInfo } from "./git.ts";
import { HookRunner } from "./hooks.ts";
import type { HookRunner as Hooks } from "./hooks.ts";
import type { McpManager } from "./mcp/manager.ts";
import type { ModelRegistry } from "./models/registry.ts";
import { PermissionManager } from "./permissions.ts";
import { buildSystemPrompt } from "./prompt.ts";
import type { Provider } from "./provider.ts";
import type { Session, TurnUsage } from "./session.ts";
import type { SkillRegistry } from "./skills.ts";
import { findTool, toolSchemas } from "./tools/index.ts";
import type { Tool, ToolOutput } from "./tools/index.ts";
import type { FileStateTracker } from "./tools/file-state.ts";
import { trace } from "./trace.ts";
import type { ChatMessage, ImageAttachment, ToolCall } from "./types.ts";

export type PermissionAnswer = "once" | "session" | "deny";

export interface AgentUI {
  onText(text: string): void;
  onReasoning?(text: string): void;
  onToolStart?(
    id: string,
    name: string,
    summary: string,
    args: Record<string, unknown>,
  ): void;
  onToolEnd?(
    id: string,
    name: string,
    output: string,
    durationMs: number,
    isError: boolean,
  ): void;
  onStatus?(text: string): void;
  onNotice?(text: string): void;
  onUsage?(): void;
  onTurnUsage?(usage: TurnUsage): void;
  askPermission?(
    toolName: string,
    summary: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<PermissionAnswer>;
}

export interface AgentOptions {
  provider: Provider;
  tools: Tool[];
  permissions: PermissionManager;
  session: Session;
  config: Config;
  ui: AgentUI;
  audit?: AuditSink;
  checkpoints?: CheckpointSink;
  pricing?: Pricing;
  maxIterations?: number;
  fileState?: FileStateTracker;
  checks?: PostEditChecks;
  hooks?: HookRunner;
  skills?: SkillRegistry;
  mcp?: McpManager;
  jobs?: import("./tools/background.ts").BackgroundJobs;
  registry?: ModelRegistry;
  /** Tools available on this turn, including lazily discovered MCP tools. */
  mcpToolSearchThreshold?: number;
}

function parseArguments(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Some models wrap JSON in fences or add prose.
    const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
    if (fenced) {
      parsed = JSON.parse(fenced[1]);
    } else {
      const first = trimmed.indexOf("{");
      const last = trimmed.lastIndexOf("}");
      if (first !== -1 && last > first) {
        parsed = JSON.parse(trimmed.slice(first, last + 1));
      } else {
        throw new Error(`Tool arguments are not valid JSON: ${trimmed.slice(0, 300)}`);
      }
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Tool arguments must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

export class Agent {
  private provider: Provider;
  private tools: Tool[];
  private permissions: PermissionManager;
  private session: Session;
  private config: Config;
  private ui: AgentUI;
  private audit?: AuditSink;
  private checkpoints?: CheckpointSink;
  private pricing?: Pricing;
  private maxIterations: number;
  private promptCache?: { key: string; value: string };
  private fileState?: FileStateTracker;
  private checks?: PostEditChecks;
  private hooks?: HookRunner;
  private skills?: SkillRegistry;
  private mcp?: McpManager;
  private jobs?: import("./tools/background.ts").BackgroundJobs;
  private registry?: ModelRegistry;
  private mcpThreshold: number;
  private steering: string[] = [];
  private running = false;
  private stopHookRan = false;

  constructor(options: AgentOptions) {
    this.provider = options.provider;
    this.tools = options.tools;
    this.permissions = options.permissions;
    this.session = options.session;
    this.config = options.config;
    this.ui = options.ui;
    this.audit = options.audit;
    this.checkpoints = options.checkpoints;
    this.pricing = options.pricing;
    this.maxIterations = options.maxIterations ?? 50;
    this.fileState = options.fileState;
    this.checks = options.checks;
    this.hooks = options.hooks;
    this.skills = options.skills;
    this.mcp = options.mcp;
    this.jobs = options.jobs;
    this.registry = options.registry;
    this.mcpThreshold = options.mcpToolSearchThreshold ?? options.config.mcpToolSearchThreshold;
  }

  /** True while a turn is executing; used by the controller to route steering. */
  get isRunning(): boolean {
    return this.running;
  }

  /** Queue text for insertion at the next tool boundary. */
  steer(text: string): boolean {
    if (!this.running || text.trim().length === 0) return false;
    this.steering.push(text.trim());
    return true;
  }

  /** Text that could not be injected before the turn ended. */
  takeSteering(): string[] {
    return this.steering.splice(0);
  }

  takeSteeringPreview(): string[] {
    return [...this.steering];
  }

  get systemPrompt(): string {
    const plan = this.permissions.isPlanMode();
    const skillIndex = this.skills?.promptIndex() ?? "";
    const key = `${this.session.cwd}\0${this.config.model}\0${plan}\0${skillIndex}`;
    if (this.promptCache?.key !== key) {
      const started = performance.now();
      const base = buildSystemPrompt(
        this.session.cwd,
        this.config,
        plan,
        this.config.model,
      );
      const value = skillIndex ? `${base}\n\n${skillIndex}` : base;
      this.promptCache = { key, value };
      trace("system prompt built", {
        ms: Number((performance.now() - started).toFixed(1)),
        bytes: value.length,
      });
    }
    return this.promptCache.value;
  }

  setModel(model: string): void {
    this.config.model = model;
    this.session.model = model;
    this.provider.setModel(model);
    this.pricing = undefined;
    this.session.save();
  }

  setPricing(pricing: Pricing | undefined): void {
    this.pricing = pricing;
  }

  async run(input: string, signal?: AbortSignal): Promise<void> {
    clearDiffCache();
    this.running = true;
    this.stopHookRan = false;
    try {
      this.checkpoints?.beginTurn(input);
    } catch {
      // Checkpoints are best-effort and must never block a turn.
    }
    const beforeInput = this.session.inputTokens;
    const beforeOutput = this.session.outputTokens;
    const started = Date.now();
    try {
      await this.runTurn(input, signal);
    } finally {
      this.running = false;
      const inputTokens = Math.max(0, this.session.inputTokens - beforeInput);
      const outputTokens = Math.max(0, this.session.outputTokens - beforeOutput);
      try {
        const usage = this.session.recordTurn({
          model: this.config.model,
          inputTokens,
          outputTokens,
          cost: estimateCostWithPricing(this.pricing, inputTokens, outputTokens),
          durationMs: Date.now() - started,
        });
        this.ui.onTurnUsage?.(usage);
      } catch {
        // Usage accounting must never break a turn.
      }
      await this.runStopHook(signal);
    }
  }

  private async runStopHook(signal?: AbortSignal): Promise<void> {
    if (this.stopHookRan || !this.hooks) return;
    this.stopHookRan = true;
    try {
      const outcome = await this.hooks.run(
        "Stop",
        {
          cwd: this.session.cwd,
          sessionId: this.session.id,
          messages: this.session.messages.length,
        },
        signal,
      );
      if (outcome.blocked) {
        this.ui.onNotice?.(`Stop hook blocked completion: ${outcome.output}`);
      } else if (outcome.output) {
        this.ui.onNotice?.(outcome.output);
      }
    } catch {
      // Hooks must never break shutdown.
    }
  }

  private async runTurn(input: string, signal?: AbortSignal): Promise<void> {
    this.auditEvent("prompt", {
      model: this.config.model,
      prompt: digestOutput(input),
      preview: input.slice(0, 240),
    });
    if (this.hooks) {
      try {
        const outcome = await this.hooks.run(
          "UserPromptSubmit",
          { cwd: this.session.cwd, prompt: input, sessionId: this.session.id },
          signal,
        );
        if (outcome.blocked) {
          this.ui.onNotice?.(`Prompt blocked by hook: ${outcome.output}`);
          return;
        }
        if (outcome.output) this.ui.onNotice?.(outcome.output);
      } catch (error) {
        this.ui.onNotice?.(`UserPromptSubmit hook failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.session.addMessage({ role: "user", content: input });

    if (this.mcp) {
      try {
        const states = await this.mcp.discover(signal);
        for (const state of states) {
          if (state.error) this.ui.onNotice?.(`MCP ${state.name}: ${state.error}`);
        }
      } catch (error) {
        this.ui.onNotice?.(`MCP discovery failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    for (let iteration = 0; iteration < this.maxIterations; iteration++) {
      if (this.steering.length > 0) {
        const text = this.steering.splice(0).join("\n\n");
        this.session.addMessage({ role: "user", content: text });
        this.ui.onNotice?.("Applied queued guidance.");
      }
      if (this.session.shouldCompact(this.config)) {
        this.ui.onStatus?.("Compacting conversation…");
        let compactBlocked = false;
        if (this.hooks) {
          try {
            const outcome = await this.hooks.run(
              "PreCompact",
              {
                cwd: this.session.cwd,
                sessionId: this.session.id,
                messages: this.session.messages.length,
              },
              signal,
            );
            if (outcome.blocked) {
              this.ui.onNotice?.(`Compaction skipped by hook: ${outcome.output}`);
              this.ui.onStatus?.("");
              compactBlocked = true;
            }
          } catch {
            // A broken hook must not prevent compaction.
          }
        }
        try {
          const compacted = compactBlocked
            ? false
            : await this.session.compact(this.provider, this.config, signal);
          if (compacted) this.ui.onNotice?.("Compacted earlier messages to free context.");
        } catch (error) {
          if (isAbortError(error)) throw error;
        } finally {
          this.ui.onStatus?.("");
        }
      }

      // A previous cancel may have left tool calls without results. Repair the
      // history before every request so providers do not reject it.
      this.session.fillCancelledToolCalls();

      const messages: ChatMessage[] = [
        { role: "system", content: this.systemPrompt },
        ...this.session.messages,
      ];
      const schemas = toolSchemas(this.availableTools());
      let streamedText = "";
      let streamedReasoning = "";
      const requestStarted = Date.now();
      let firstToken = true;

      let result;
      try {
        result = await this.provider.stream({
          messages,
          tools: schemas,
          signal,
          onText: (text) => {
            if (firstToken) {
              firstToken = false;
              trace("first token", { ms: Date.now() - requestStarted });
            }
            streamedText += text;
            this.ui.onText(text);
          },
          onReasoning: (text) => {
            streamedReasoning += text;
            this.ui.onReasoning?.(text);
          },
        });
      } catch (error) {
        if (isAbortError(error)) {
          if (streamedText.trim().length > 0) {
            this.session.addMessage({ role: "assistant", content: streamedText });
          }
          throw error;
        }
        throw error;
      }

      this.session.addUsage(result.usage);
      this.ui.onUsage?.();

      const assistant: ChatMessage = {
        role: "assistant",
        content: result.content.length > 0 ? result.content : "",
      };
      if (result.toolCalls.length > 0) assistant.tool_calls = result.toolCalls;
      if (result.reasoning.length > 0) assistant.reasoning = result.reasoning;
      if (result.reasoningDetails?.length) assistant.reasoningDetails = result.reasoningDetails;
      this.session.addMessage(assistant);

      if (result.toolCalls.length === 0) {
        if (result.finishReason === "length" && result.content.trim().length === 0) {
          this.ui.onNotice?.("The model hit its output limit before answering. Try a narrower request.");
        }
        return;
      }

      try {
        let index = 0;
        while (index < result.toolCalls.length) {
          if (signal?.aborted) {
            for (const pending of result.toolCalls.slice(index)) {
              this.appendToolResult(pending.id, "Error: cancelled before the tool ran.");
            }
            break;
          }

          if (!this.canRunInParallel(result.toolCalls[index])) {
            await this.executeToolCall(result.toolCalls[index], signal);
            index++;
            continue;
          }

          // Consecutive read-only calls do not depend on each other, so run
          // them together instead of paying their latency one after another.
          const batch: ToolCall[] = [];
          while (
            index < result.toolCalls.length &&
            this.canRunInParallel(result.toolCalls[index])
          ) {
            batch.push(result.toolCalls[index]);
            index++;
          }
          if (batch.length === 1) {
            await this.executeToolCall(batch[0], signal);
          } else {
            trace("tools parallel", { count: batch.length });
            const start = this.session.messages.length;
            const settled = await Promise.allSettled(
              batch.map((call) => this.executeToolCall(call, signal)),
            );
            // Results may finish out of order; keep the model's call order so
            // the stored transcript is deterministic.
            const appended = this.session.messages.slice(start);
            if (appended.length > 1) {
              const rank = new Map(batch.map((call, index) => [call.id, index]));
              appended.sort(
                (a, b) =>
                  (rank.get(a.tool_call_id ?? "") ?? 0) -
                  (rank.get(b.tool_call_id ?? "") ?? 0),
              );
              this.session.messages.splice(start, appended.length, ...appended);
              this.session.save();
            }
            for (const entry of settled) {
              if (entry.status === "rejected") throw entry.reason;
            }
          }
        }
      } finally {
        if (signal?.aborted) {
          this.session.fillCancelledToolCalls();
        }
      }
    }

    this.ui.onNotice?.(
      `Stopped after ${this.maxIterations} tool iterations without finishing. Ask the model to continue.`,
    );
  }

  /** Tools exposed on this iteration, including active/lazy MCP tools. */
  private availableTools(): Tool[] {
    if (!this.mcp) return this.tools;
    const all = this.mcp.allTools();
    if (all.length === 0) return this.tools;
    if (all.length <= this.mcpThreshold) return [...this.tools, ...all];
    const active = this.mcp.activeTools();
    return [...this.tools, ...active, this.mcp.toolSearchTool()];
  }

  /** A call may join a parallel batch only when it is read-only and allowed. */
  private canRunInParallel(call: ToolCall): boolean {
    const tool = findTool(this.availableTools(), call.function.name);
    if (!tool || !tool.readOnly) return false;
    let args: Record<string, unknown> | undefined;
    try {
      const parsed = call.function.arguments.trim()
        ? (JSON.parse(call.function.arguments) as unknown)
        : {};
      args =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : undefined;
    } catch {
      return false;
    }
    return (
      this.permissions.decide(tool.name, tool.readOnly, tool.planSafe === true, args) ===
      "allow"
    );
  }

  private async executeToolCall(call: ToolCall, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      this.appendToolResult(call.id, "Error: cancelled before the tool ran.");
      return;
    }

    const name = call.function.name;
    const tool = findTool(this.availableTools(), name);

    if (!tool) {
      const available = this.availableTools().map((candidate) => candidate.name).join(", ");
      this.auditEvent("tool_result", {
        tool: name,
        call_id: call.id,
        is_error: true,
        error: "unknown tool",
      });
      this.appendToolResult(call.id, `Error: unknown tool "${name}". Available tools: ${available}.`);
      return;
    }

    let args: Record<string, unknown>;
    try {
      args = parseArguments(call.function.arguments);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.auditEvent("tool_result", {
        tool: name,
        call_id: call.id,
        is_error: true,
        error: message,
      });
      this.appendToolResult(
        call.id,
        `Error: ${message}. Re-issue the tool call with valid JSON.`,
      );
      return;
    }

    const summary = tool.summarize?.(args) ?? "";
    const decision = this.permissions.decide(tool.name, tool.readOnly, tool.planSafe === true, args);

    this.auditEvent("tool_decision", {
      tool: tool.name,
      call_id: call.id,
      summary,
      decision,
      args: summarizeArgs(tool.name, args),
    });

    if (decision === "deny") {
      const reason = this.permissions.isPlanMode()
        ? "the agent is in read-only plan mode"
        : `permission for "${tool.name}" is set to deny`;
      this.auditEvent("tool_result", {
        tool: tool.name,
        call_id: call.id,
        is_error: true,
        blocked: reason,
      });
      this.appendToolResult(call.id, `Error: ${tool.name} was blocked because ${reason}.`);
      this.ui.onToolStart?.(call.id, tool.name, summary, args);
      this.ui.onToolEnd?.(call.id, tool.name, `Blocked: ${reason}`, 0, true);
      return;
    }

    if (decision === "ask") {
      if (!this.ui.askPermission) {
        this.auditEvent("permission_answer", {
          tool: tool.name,
          call_id: call.id,
          answer: "deny",
          reason: "no approval UI",
        });
        this.appendToolResult(call.id, `Error: ${tool.name} needs approval, but no approval UI is available.`);
        return;
      }
      const answer = await this.ui.askPermission(tool.name, summary, args, signal);
      this.auditEvent("permission_answer", {
        tool: tool.name,
        call_id: call.id,
        answer,
      });
      if (answer === "deny") {
        this.auditEvent("tool_result", {
          tool: tool.name,
          call_id: call.id,
          is_error: true,
          denied: true,
        });
        this.appendToolResult(call.id, `Error: the user denied permission to run ${tool.name}.`);
        return;
      }
      if (answer === "session") this.permissions.allowForSession(tool.name, args);
    }

    if (this.hooks) {
      try {
        const outcome = await this.hooks.run(
          "PreToolUse",
          {
            tool: tool.name,
            args,
            cwd: this.session.cwd,
            sessionId: this.session.id,
          },
          signal,
        );
        if (outcome.blocked) {
          this.appendToolResult(
            call.id,
            `Error: ${tool.name} was blocked by a PreToolUse hook.${outcome.output ? `\n${outcome.output}` : ""}`,
          );
          this.ui.onToolStart?.(call.id, tool.name, summary, args);
          this.ui.onToolEnd?.(call.id, tool.name, "Blocked by hook.", 0, true);
          return;
        }
        if (outcome.output) this.ui.onNotice?.(outcome.output);
      } catch (error) {
        this.ui.onNotice?.(
          `PreToolUse hook failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (!tool.readOnly) {
      try {
        await this.checkpoints?.ready?.();
      } catch {
        // A missing snapshot only limits rewind coverage.
      }
    }

    for (const target of changedFiles(tool.name, args)) {
      try {
        this.checkpoints?.captureFile(target);
      } catch {
        // A missing snapshot only limits rewind coverage.
      }
    }

    this.ui.onToolStart?.(call.id, tool.name, summary, args);
    trace("tool start", { tool: tool.name, id: call.id });
    const started = Date.now();
    let output: string;
    let images: ImageAttachment[] = [];
    let isError = false;
    const touched = changedFiles(tool.name, args);
    try {
      const result: ToolOutput = await tool.execute(args, {
        cwd: this.session.cwd,
        config: this.config,
        signal,
        services: {
          fileState: this.fileState,
          jobs: this.jobs,
          registry: this.registry,
          checks: this.checks,
          skills: this.skills,
          mcp: this.mcp,
        },
      });
      output = typeof result === "string" ? result : result.text;
      if (typeof result !== "string" && result.images?.length) images = result.images;

      if (!isError && touched.length > 0 && this.checks?.enabled) {
        try {
          const checks = await this.checks.run(touched, {
            cwd: this.session.cwd,
            signal,
          });
          if (checks) {
            output = `${output}\n\n${checks.text}`;
            if (checks.failed) isError = true;
          }
        } catch (error) {
          output = `${output}\n\nPost-edit checks could not run: ${error instanceof Error ? error.message : String(error)}`;
        }
      }

      if (this.hooks) {
        try {
          const outcome = await this.hooks.run(
            "PostToolUse",
            {
              tool: tool.name,
              args,
              result: output.slice(0, 12_000),
              isError,
              cwd: this.session.cwd,
              sessionId: this.session.id,
            },
            signal,
          );
          if (outcome.blocked) {
            output = `Error: ${tool.name} was blocked by a PostToolUse hook.${outcome.output ? `\n${outcome.output}` : ""}`;
            isError = true;
          } else if (outcome.output) {
            this.ui.onNotice?.(outcome.output);
          }
        } catch (error) {
          this.ui.onNotice?.(
            `PostToolUse hook failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } catch (error) {
      if (isAbortError(error)) {
        this.auditEvent("tool_result", {
          tool: tool.name,
          call_id: call.id,
          duration_ms: Date.now() - started,
          is_error: true,
          aborted: true,
        });
        this.appendToolResult(call.id, "Error: cancelled before the tool finished.");
        throw error;
      }
      isError = true;
      output = `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
    const duration = Date.now() - started;
    this.auditEvent("tool_result", {
      tool: tool.name,
      call_id: call.id,
      duration_ms: duration,
      is_error: isError,
      output: digestOutput(output),
      error: isError ? output.slice(0, 1000) : undefined,
    });
    this.ui.onToolEnd?.(call.id, tool.name, output, duration, isError);
    trace("tool done", { tool: tool.name, id: call.id, ms: duration, error: isError });
    this.appendToolResult(call.id, output);
    if (images.length > 0) {
      this.session.addMessage({
        role: "user",
        content: `Image returned by ${tool.name}:`,
        images,
      });
    }
    if (!isError && (isFileTool(tool.name) || tool.name === "bash")) {
      invalidateGitInfo(this.session.cwd);
    }
  }

  private auditEvent(kind: string, data: Record<string, unknown>): void {
    try {
      this.audit?.event(kind, data);
    } catch {
      // Audit logging must never break a turn.
    }
  }

  private appendToolResult(callId: string, content: string): void {
    const trimmed = content.length > 80_000 ? `${content.slice(0, 80_000)}\n… tool result truncated.` : content;
    this.session.addMessage({
      role: "tool",
      content: trimmed,
      tool_call_id: callId,
    });
  }
}
