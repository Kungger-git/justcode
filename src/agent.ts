import { digestOutput, summarizeArgs } from "./audit.ts";
import type { AuditSink } from "./audit.ts";
import { isFileTool } from "./checkpoints.ts";
import type { CheckpointSink } from "./checkpoints.ts";
import { estimateCostWithPricing } from "./config.ts";
import type { Config, Pricing } from "./config.ts";
import { isAbortError } from "./errors.ts";
import { PermissionManager } from "./permissions.ts";
import { buildSystemPrompt } from "./prompt.ts";
import type { Provider } from "./provider.ts";
import type { Session, TurnUsage } from "./session.ts";
import { findTool, toolSchemas } from "./tools/index.ts";
import type { Tool } from "./tools/index.ts";
import type { ChatMessage, ToolCall } from "./types.ts";

export type PermissionAnswer = "once" | "session" | "deny";

export interface AgentUI {
  onText(text: string): void;
  onReasoning?(text: string): void;
  onToolStart?(name: string, summary: string, args: Record<string, unknown>): void;
  onToolEnd?(name: string, output: string, durationMs: number, isError: boolean): void;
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
  }

  get systemPrompt(): string {
    return buildSystemPrompt(
      this.session.cwd,
      this.config,
      this.permissions.isPlanMode(),
      this.config.model,
    );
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
    }
  }

  private async runTurn(input: string, signal?: AbortSignal): Promise<void> {
    this.auditEvent("prompt", {
      model: this.config.model,
      prompt: digestOutput(input),
      preview: input.slice(0, 240),
    });
    this.session.addMessage({ role: "user", content: input });

    const schemas = toolSchemas(this.tools);

    for (let iteration = 0; iteration < this.maxIterations; iteration++) {
      if (this.session.shouldCompact(this.config)) {
        this.ui.onStatus?.("Compacting conversation…");
        try {
          const compacted = await this.session.compact(this.provider, this.config, signal);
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

      let streamedText = "";
      let streamedReasoning = "";

      let result;
      try {
        result = await this.provider.stream({
          messages,
          tools: schemas,
          signal,
          onText: (text) => {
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
      this.session.addMessage(assistant);

      if (result.toolCalls.length === 0) {
        if (result.finishReason === "length" && result.content.trim().length === 0) {
          this.ui.onNotice?.("The model hit its output limit before answering. Try a narrower request.");
        }
        return;
      }

      try {
        for (const call of result.toolCalls) {
          if (signal?.aborted) {
            this.appendToolResult(call.id, "Error: cancelled before the tool ran.");
            continue;
          }
          await this.executeToolCall(call, signal);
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

  private async executeToolCall(call: ToolCall, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      this.appendToolResult(call.id, "Error: cancelled before the tool ran.");
      return;
    }

    const name = call.function.name;
    const tool = findTool(this.tools, name);

    if (!tool) {
      const available = this.tools.map((candidate) => candidate.name).join(", ");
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
    const decision = this.permissions.decide(tool.name, tool.readOnly, tool.planSafe === true);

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
      this.ui.onToolStart?.(tool.name, summary, args);
      this.ui.onToolEnd?.(tool.name, `Blocked: ${reason}`, 0, true);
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
      if (answer === "session") this.permissions.allowForSession(tool.name);
    }

    if (isFileTool(tool.name)) {
      const target = args.path;
      if (typeof target === "string") {
        try {
          this.checkpoints?.captureFile(target);
        } catch {
          // A missing snapshot only limits rewind coverage.
        }
      }
    }

    this.ui.onToolStart?.(tool.name, summary, args);
    const started = Date.now();
    let output: string;
    let isError = false;
    try {
      output = await tool.execute(args, {
        cwd: this.session.cwd,
        config: this.config,
        signal,
      });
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
    this.ui.onToolEnd?.(tool.name, output, duration, isError);
    this.appendToolResult(call.id, output);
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
