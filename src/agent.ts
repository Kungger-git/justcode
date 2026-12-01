import type { Config } from "./config.ts";
import { isAbortError } from "./errors.ts";
import { PermissionManager } from "./permissions.ts";
import { buildSystemPrompt } from "./prompt.ts";
import type { Provider } from "./provider.ts";
import type { Session } from "./session.ts";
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
  private maxIterations: number;

  constructor(options: AgentOptions) {
    this.provider = options.provider;
    this.tools = options.tools;
    this.permissions = options.permissions;
    this.session = options.session;
    this.config = options.config;
    this.ui = options.ui;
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
    this.session.save();
  }

  async run(input: string, signal?: AbortSignal): Promise<void> {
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

      for (const call of result.toolCalls) {
        await this.executeToolCall(call, signal);
      }
    }

    this.ui.onNotice?.(
      `Stopped after ${this.maxIterations} tool iterations without finishing. Ask the model to continue.`,
    );
  }

  private async executeToolCall(call: ToolCall, signal?: AbortSignal): Promise<void> {
    const name = call.function.name;
    const tool = findTool(this.tools, name);

    if (!tool) {
      const available = this.tools.map((candidate) => candidate.name).join(", ");
      this.appendToolResult(call.id, `Error: unknown tool "${name}". Available tools: ${available}.`);
      return;
    }

    let args: Record<string, unknown>;
    try {
      args = parseArguments(call.function.arguments);
    } catch (error) {
      this.appendToolResult(
        call.id,
        `Error: ${error instanceof Error ? error.message : String(error)}. Re-issue the tool call with valid JSON.`,
      );
      return;
    }

    const summary = tool.summarize?.(args) ?? "";
    const decision = this.permissions.decide(tool.name, tool.readOnly);

    if (decision === "deny") {
      const reason = this.permissions.isPlanMode()
        ? "the agent is in read-only plan mode"
        : `permission for "${tool.name}" is set to deny`;
      this.appendToolResult(call.id, `Error: ${tool.name} was blocked because ${reason}.`);
      this.ui.onToolStart?.(tool.name, summary, args);
      this.ui.onToolEnd?.(tool.name, `Blocked: ${reason}`, 0, true);
      return;
    }

    if (decision === "ask") {
      if (!this.ui.askPermission) {
        this.appendToolResult(call.id, `Error: ${tool.name} needs approval, but no approval UI is available.`);
        return;
      }
      const answer = await this.ui.askPermission(tool.name, summary, args, signal);
      if (answer === "deny") {
        this.appendToolResult(call.id, `Error: the user denied permission to run ${tool.name}.`);
        return;
      }
      if (answer === "session") this.permissions.allowForSession(tool.name);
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
      if (isAbortError(error)) throw error;
      isError = true;
      output = `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
    const duration = Date.now() - started;
    this.ui.onToolEnd?.(tool.name, output, duration, isError);
    this.appendToolResult(call.id, output);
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
