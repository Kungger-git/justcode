import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import type { AgentUI, PermissionAnswer } from "../agent.ts";
import { parseArgs } from "../args.ts";
import type { CommonArgs } from "../args.ts";
import { Controller } from "../controller.ts";
import { VERSION } from "../config.ts";
import type { ChatMessage } from "../types.ts";

type Json = Record<string, unknown>;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface AcpSession {
  id: string;
  controller: Controller;
  busy: boolean;
  cancelled: boolean;
}

const TOOL_KINDS: Record<string, string> = {
  read: "read",
  ls: "read",
  grep: "search",
  glob: "search",
  write: "edit",
  edit: "edit",
  multiedit: "edit",
  apply_patch: "edit",
  bash: "execute",
  bash_output: "execute",
  bash_kill: "execute",
  webfetch: "fetch",
  websearch: "fetch",
  task: "think",
};

function toolKind(name: string): string {
  return TOOL_KINDS[name] ?? "other";
}

function textFromPrompt(prompt: unknown): string {
  if (!Array.isArray(prompt)) throw new Error("prompt must be an array of content blocks.");
  const parts: string[] = [];
  for (const block of prompt) {
    if (!block || typeof block !== "object") continue;
    const item = block as Json;
    const type = item.type;
    if (type === "text") {
      if (typeof item.text === "string") parts.push(item.text);
      continue;
    }
    if (type === "resource") {
      const resource = item.resource as Json | undefined;
      if (resource && typeof resource.text === "string") {
        const uri = typeof resource.uri === "string" ? resource.uri : "";
        parts.push(uri ? `File: ${uri}\n${resource.text}` : resource.text);
      }
      continue;
    }
    if (type === "resource_link") {
      const uri = typeof item.uri === "string" ? item.uri : "";
      if (uri) parts.push(`Referenced resource: ${uri}`);
      continue;
    }
    if (type === "image" || type === "audio") {
      throw new Error(`Unsupported prompt content type: ${type}.`);
    }
  }
  return parts.join("\n").trim();
}

function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n… truncated …`;
}

/** ACP agent server: newline-delimited JSON-RPC over stdin/stdout. */
export class AcpServer {
  private readonly baseArgs: CommonArgs;
  private readonly sessions = new Map<string, AcpSession>();
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private initialized = false;

  constructor(argv: string[]) {
    this.baseArgs = parseArgs(argv, {
      allowCwd: true,
      allowPrompt: false,
      strictUnknown: false,
    });
    this.baseArgs.acp = true;
    this.baseArgs.print = false;
    // The CLI defaults to plan mode. Editor clients expect to be able to make
    // changes, so ACP starts in build mode unless a mode flag is given.
    if (!this.baseArgs.mode) this.baseArgs.mode = "build";
    this.baseArgs.plan = this.baseArgs.mode === "plan";
  }

  start(): void {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let message: Json;
      try {
        message = JSON.parse(trimmed) as Json;
      } catch {
        this.sendError(null, -32700, "Parse error.");
        return;
      }
      void this.dispatch(message);
    });
    const shutdown = () => {
      void (async () => {
        await Promise.all(
          [...this.sessions.values()].map((session) =>
            session.controller.dispose(),
          ),
        );
        process.exit(0);
      })();
    };
    rl.on("close", shutdown);
    process.on("SIGINT", shutdown);
  }

  private send(message: Json): void {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  }

  private sendResult(id: unknown, result: unknown): void {
    this.send({ jsonrpc: "2.0", id, result });
  }

  private sendError(id: unknown, code: number, message: string): void {
    this.send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  }

  private notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  private request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  private async dispatch(message: Json): Promise<void> {
    const id = message.id;
    const method = typeof message.method === "string" ? message.method : undefined;
    if (!method) {
      if (typeof id === "number") {
        const pending = this.pending.get(id);
        if (pending) {
          this.pending.delete(id);
          if (message.error) {
            const error = message.error as Json;
            pending.reject(new Error(String(error.message ?? "Client request failed.")));
          } else {
            pending.resolve(message.result);
          }
        }
      }
      return;
    }
    const params = (message.params ?? {}) as Json;
    const isNotification = id === undefined || id === null;
    try {
      const result = await this.handle(method, params);
      if (!isNotification) this.sendResult(id, result ?? {});
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (!isNotification) this.sendError(id, -32603, text);
      else process.stderr.write(`justcode acp: ${method}: ${text}\n`);
    }
  }

  private async handle(method: string, params: Json): Promise<unknown> {
    switch (method) {
      case "initialize": {
        this.initialized = true;
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: {
              image: false,
              audio: false,
              embeddedContext: true,
            },
            sessionCapabilities: { close: {} },
          },
          agentInfo: { name: "justcode", title: "justcode", version: VERSION },
          authMethods: [],
        };
      }
      case "authenticate":
        return {};
      case "session/new":
        return this.newSession(params);
      case "session/load":
        return this.loadSession(params);
      case "session/prompt":
        return await this.prompt(params);
      case "session/cancel": {
        const session = this.session(params.sessionId);
        session.cancelled = true;
        session.controller.cancel();
        return {};
      }
      case "session/set_mode": {
        const session = this.session(params.sessionId);
        const modeId = String(params.modeId ?? "");
        await session.controller.command("mode.set", { mode: modeId });
        this.notify("session/update", {
          sessionId: session.id,
          update: {
            sessionUpdate: "current_mode_update",
            currentModeId: session.controller.permissions.mode(),
          },
        });
        return {};
      }
      case "session/close": {
        const session = this.sessions.get(String(params.sessionId ?? ""));
        if (session) {
          session.controller.cancel();
          await session.controller.dispose();
          this.sessions.delete(session.id);
        }
        return {};
      }
      case "session/list":
        return {
          sessions: [...this.sessions.values()].map((session) => ({
            sessionId: session.id,
            cwd: session.controller.cwd,
            title: session.controller.session.title,
            updatedAt: new Date(session.controller.session.updatedAt ?? Date.now()).toISOString(),
          })),
        };
      default:
        throw new Error(`Unsupported ACP method: ${method}`);
    }
  }

  private newSession(params: Json): unknown {
    const cwd = String(params.cwd ?? "");
    if (!cwd || !isAbsolute(cwd)) throw new Error("session/new requires an absolute cwd.");
    const controller = this.createController(cwd);
    const session: AcpSession = {
      id: controller.session.id,
      controller,
      busy: false,
      cancelled: false,
    };
    this.sessions.set(session.id, session);
    return {
      sessionId: session.id,
      modes: this.modes(controller),
    };
  }

  private loadSession(params: Json): unknown {
    const cwd = String(params.cwd ?? "");
    const id = String(params.sessionId ?? "");
    if (!cwd || !id) throw new Error("session/load requires cwd and sessionId.");
    const args = { ...this.baseArgs, cwd, resume: id as CommonArgs["resume"] };
    const ref: { value?: string } = {};
    const controller = new Controller({
      cwd,
      args,
      ui: this.ui(ref),
      events: {
        onNotice: (text) => process.stderr.write(`justcode acp: ${text}\n`),
      },
      persistPreferences: true,
    });
    ref.value = controller.session.id;
    const session: AcpSession = {
      id: controller.session.id,
      controller,
      busy: false,
      cancelled: false,
    };
    this.sessions.set(session.id, session);
    // Replay after the client has the session id from the response.
    setImmediate(() => this.replay(session));
    return { sessionId: session.id, modes: this.modes(controller) };
  }

  private createController(cwd: string): Controller {
    const args: CommonArgs = {
      ...this.baseArgs,
      cwd,
      plan: this.baseArgs.plan,
      auto: this.baseArgs.auto,
      resume: undefined,
    };
    const ref: { value?: string } = {};
    const controller = new Controller({
      cwd,
      args,
      ui: this.ui(ref),
      events: {
        onNotice: (text) => process.stderr.write(`justcode acp: ${text}\n`),
      },
      persistPreferences: true,
    });
    ref.value = controller.session.id;
    return controller;
  }

  private modes(controller: Controller): Json {
    return {
      currentModeId: controller.permissions.mode(),
      availableModes: [
        { id: "plan", name: "Plan", description: "Read-only planning and investigation" },
        { id: "build", name: "Build", description: "Ask before changing files or running commands" },
        {
          id: "auto",
          name: "Auto",
          description: "Classify and auto-approve low-risk tool calls",
        },
      ],
    };
  }

  private ui(ref: { value?: string }): AgentUI {
    const update = (update: Json) => {
      this.notify("session/update", { sessionId: ref.value ?? "", update });
    };
    return {
      onText: (text) => {
        update({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        });
      },
      onReasoning: (text) => {
        update({
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text },
        });
      },
      onToolStart: (id, name, summary, args) => {
        update({
          sessionUpdate: "tool_call",
          toolCallId: id,
          title: summary || name,
          name,
          kind: toolKind(name),
          status: "pending",
          rawInput: args,
        });
      },
      onToolEnd: (id, name, output, _durationMs, isError) => {
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: id,
          name,
          status: isError ? "failed" : "completed",
          content: [
            {
              type: "content",
              content: { type: "text", text: truncate(output, 24_000) },
            },
          ],
          rawOutput: truncate(output, 24_000),
        });
      },
      onNotice: (text) => process.stderr.write(`justcode acp: ${text}\n`),
      askPermission: async (toolName, summary, args, signal) => {
        const session = this.session(ref.value);
        return await this.requestPermission(session, toolName, summary, args, signal);
      },
    };
  }

  private async requestPermission(
    session: AcpSession,
    toolName: string,
    summary: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<PermissionAnswer> {
    const requestId = `perm_${this.nextId}`;
    const response = this.request("session/request_permission", {
      sessionId: session.id,
      toolCall: {
        toolCallId: requestId,
        title: summary || toolName,
        name: toolName,
        kind: toolKind(toolName),
        status: "pending",
        rawInput: args,
      },
      options: [
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
        { optionId: "allow-session", name: "Allow for this session", kind: "allow_always" },
        { optionId: "reject-once", name: "Reject", kind: "reject_once" },
      ],
    });
    const abort = new Promise<unknown>((resolve) => {
      if (!signal) return;
      if (signal.aborted) resolve({ outcome: { outcome: "cancelled" } });
      else
        signal.addEventListener(
          "abort",
          () => resolve({ outcome: { outcome: "cancelled" } }),
          { once: true },
        );
    });
    const result = (await Promise.race([response, abort])) as Json | undefined;
    const outcome = result?.outcome as Json | undefined;
    if (!outcome || outcome.outcome === "cancelled") return "deny";
    const optionId = String(outcome.optionId ?? "");
    if (optionId === "allow-session") return "session";
    if (optionId === "allow-once") return "once";
    return "deny";
  }

  private async prompt(params: Json): Promise<unknown> {
    const session = this.session(params.sessionId);
    if (session.busy) throw new Error("This session already has a running prompt.");
    const text = textFromPrompt(params.prompt);
    if (!text) throw new Error("prompt must contain text.");
    session.busy = true;
    session.cancelled = false;
    try {
      await session.controller.runPrompt(text);
      return { stopReason: session.cancelled ? "cancelled" : "end_turn" };
    } catch (error) {
      if (session.cancelled) return { stopReason: "cancelled" };
      throw error;
    } finally {
      session.busy = false;
    }
  }

  private replay(session: AcpSession): void {
    const messages = session.controller.session.messages;
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index] as ChatMessage;
      if (message.role !== "user" && message.role !== "assistant") continue;
      const text = message.content ?? "";
      if (!text) continue;
      this.notify("session/update", {
        sessionId: session.id,
        update: {
          sessionUpdate:
            message.role === "user" ? "user_message_chunk" : "agent_message_chunk",
          messageId: `msg_${index}`,
          content: { type: "text", text },
        },
      });
    }
  }

  private session(id: unknown): AcpSession {
    const session = this.sessions.get(String(id ?? ""));
    if (!session) throw new Error(`Unknown session: ${String(id ?? "")}`);
    return session;
  }
}
