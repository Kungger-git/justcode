import { existsSync, readFileSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { createInterface } from "node:readline";
import type { AgentUI, PermissionAnswer } from "./agent.ts";
import { parseRpcArgs } from "./args.ts";
import type { CommonArgs } from "./args.ts";
import { formatAuditEvent } from "./audit.ts";
import { VERSION } from "./config.ts";
import type { Config } from "./config.ts";
import { Controller, READ_ONLY_COMMANDS } from "./controller.ts";
import { diffLines } from "./diff.ts";
import { diffKey, rememberDiff } from "./diff-cache.ts";
import { isAbortError } from "./errors.ts";
import { refreshGitInfo } from "./git.ts";
import { formatAssistantResponse } from "./response-format.ts";
import type { AskUserRequest } from "./tools/ask-user.ts";
import { applyEdit } from "./tools/edit.ts";
import { resolveWorkspacePath } from "./tools/paths.ts";

try {
  enableCompileCache?.();
} catch {
  // Older Node versions simply do not have a compile cache.
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emit(event: Record<string, unknown>): void {
  if (event.type !== "text") flushText();
  try {
    process.stdout.write(`${JSON.stringify(event)}\n`);
  } catch {
    process.exit(0);
  }
}

const TEXT_COALESCE_MS = 16;
const TEXT_COALESCE_BYTES = 4 * 1024;
let textBuffer = "";
let textTimer: ReturnType<typeof setTimeout> | undefined;

function flushText(): void {
  if (textTimer !== undefined) {
    clearTimeout(textTimer);
    textTimer = undefined;
  }
  if (textBuffer.length === 0) return;
  const text = textBuffer;
  textBuffer = "";
  emit({ type: "text", text });
}

function emitText(text: string): void {
  textBuffer += text;
  if (textBuffer.length >= TEXT_COALESCE_BYTES) {
    flushText();
    return;
  }
  if (textTimer === undefined) {
    textTimer = setTimeout(flushText, TEXT_COALESCE_MS);
    textTimer.unref?.();
  }
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : "";
}

function wireArgs(args: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string" && value.length > 512) {
      result[key] = { bytes: Buffer.byteLength(value), omitted: true };
    } else if (Array.isArray(value) && value.length > 20) {
      result[key] = { items: value.length, omitted: true };
    } else {
      result[key] = value;
    }
  }
  return result;
}

function previewFor(
  toolName: string,
  args: Record<string, unknown>,
  cwd: string,
  config: Config,
): string | undefined {
  try {
    if (toolName === "bash") {
      const command = stringArg(args, "command");
      return command ? `$ ${command}` : undefined;
    }
    if (toolName === "rewind") {
      const files = Array.isArray(args.files)
        ? args.files.filter((file): file is string => typeof file === "string")
        : [];
      return files.length > 0 ? files.join("\n") : undefined;
    }
    if (toolName === "write") {
      const requested = stringArg(args, "path");
      const content = stringArg(args, "content");
      if (!requested) return undefined;
      const target = resolveWorkspacePath(cwd, requested, {
        allowOutside: config.allowOutsideWorkspace,
      });
      if (!existsSync(target)) {
        return content
          .split("\n")
          .map((line) => `+${line}`)
          .join("\n");
      }
      return diffLines(readFileSync(target, "utf8"), content, 3, 120);
    }
    if (toolName === "edit") {
      const requested = stringArg(args, "path");
      if (!requested) return undefined;
      const target = resolveWorkspacePath(cwd, requested, {
        allowOutside: config.allowOutsideWorkspace,
        mustExist: true,
      });
      const original = readFileSync(target, "utf8");
      const outcome = applyEdit(
        original,
        stringArg(args, "oldString"),
        stringArg(args, "newString"),
        args.replaceAll === true,
      );
      return diffLines(original, outcome.text, 3, 120);
    }
    if (toolName === "multiedit") {
      const requested = stringArg(args, "path");
      if (!requested) return undefined;
      const target = resolveWorkspacePath(cwd, requested, {
        allowOutside: config.allowOutsideWorkspace,
        mustExist: true,
      });
      const original = readFileSync(target, "utf8");
      let current = original;
      for (const raw of Array.isArray(args.edits) ? args.edits : []) {
        if (!raw || typeof raw !== "object") continue;
        const edit = raw as Record<string, unknown>;
        current = applyEdit(
          current,
          stringArg(edit, "oldString"),
          stringArg(edit, "newString"),
          edit.replaceAll === true,
        ).text;
      }
      return diffLines(original, current, 3, 120);
    }
    if (toolName === "apply_patch") {
      return stringArg(args, "patch").slice(0, 12_000);
    }
  } catch (error) {
    return `Could not preview the change: ${messageOf(error)}`;
  }
  return undefined;
}

class RpcUI implements AgentUI {
  cwd: string;
  config: Config;
  private pending = new Map<string, (answer: PermissionAnswer) => void>();
  private permissionSeq = 0;
  private pendingQuestions = new Map<string, (answer: string | string[]) => void>();
  private questionSeq = 0;

  constructor(cwd: string, config: Config) {
    this.cwd = cwd;
    this.config = config;
  }

  onText(text: string): void {
    emitText(text);
  }

  onTextReplace(text: string): void {
    emit({ type: "text_replace", text });
  }

  onReasoning(text: string): void {
    emit({ type: "reasoning", text });
  }

  onToolStart(id: string, name: string, summary: string, args: Record<string, unknown>): void {
    emit({ type: "tool_start", id, name, summary, args: wireArgs(args) });
  }

  onToolEnd(
    id: string,
    name: string,
    output: string,
    durationMs: number,
    isError: boolean,
  ): void {
    emit({
      type: "tool_end",
      id,
      name,
      output,
      duration_ms: durationMs,
      is_error: isError,
    });
  }

  onStatus(text: string): void {
    emit({ type: "status", text });
  }

  onNotice(text: string): void {
    emit({ type: "notice", text });
  }

  onUsage(): void {
    // Sent by the controller through its own event.
  }

  onTurnUsage(usage: {
    index: number;
    model: string;
    inputTokens: number;
    outputTokens: number;
    cost?: number;
    durationMs: number;
    createdAt: number;
  }): void {
    emit({
      type: "turn_usage",
      index: usage.index,
      model: usage.model,
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      cost: usage.cost ?? null,
      duration_ms: usage.durationMs,
      created_at: usage.createdAt,
    });
  }

  askPermission(
    toolName: string,
    summary: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<PermissionAnswer> {
    if (signal?.aborted) return Promise.resolve("deny");
    const id = `perm_${++this.permissionSeq}`;
    const preview = previewFor(toolName, args, this.cwd, this.config);
    const key = preview === undefined ? undefined : diffKey(toolName, args);

    return new Promise<PermissionAnswer>((resolve) => {
      let settled = false;
      const finish = (answer: PermissionAnswer) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
        if (answer !== "deny" && preview !== undefined && key !== undefined) {
          rememberDiff(key, preview);
        }
        resolve(answer);
      };
      const onAbort = () => finish("deny");
      this.pending.set(id, finish);
      signal?.addEventListener("abort", onAbort, { once: true });
      emit({
        type: "permission_request",
        id,
        tool: toolName,
        summary,
        args: wireArgs(args),
        preview,
      });
    });
  }

  askUser(
    request: AskUserRequest,
    signal?: AbortSignal,
  ): Promise<string | string[]> {
    if (signal?.aborted) return Promise.resolve("");
    const id = `ask_${++this.questionSeq}`;
    return new Promise<string | string[]>((resolve) => {
      let settled = false;
      const finish = (answer: string | string[]) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        this.pendingQuestions.delete(id);
        resolve(answer);
      };
      const onAbort = () => finish("");
      this.pendingQuestions.set(id, finish);
      signal?.addEventListener("abort", onAbort, { once: true });
      emit({
        type: "question",
        id,
        question: request.question,
        options: request.options,
        multiple: request.multiple,
      });
    });
  }

  respondQuestion(id: string, answer: string | string[]): boolean {
    const finish = this.pendingQuestions.get(id);
    if (!finish) return false;
    finish(answer);
    return true;
  }

  respond(id: string, answer: PermissionAnswer): boolean {
    const finish = this.pending.get(id);
    if (!finish) return false;
    finish(answer);
    return true;
  }

  denyAll(): void {
    for (const finish of [...this.pending.values()]) finish("deny");
    this.pending.clear();
    for (const finish of [...this.pendingQuestions.values()]) finish("");
    this.pendingQuestions.clear();
  }
}

let args: CommonArgs;
try {
  args = parseRpcArgs(process.argv.slice(2));
} catch (error) {
  emit({ type: "fatal", message: messageOf(error) });
  process.exit(1);
}

const cwd = args.cwd;
let ui: RpcUI;
let controller: Controller;

function stateEvent(): Record<string, unknown> {
  return { type: "state", ...controller.stateValue() };
}

function usageEvent(): Record<string, unknown> {
  return { type: "usage", ...controller.usageValue() };
}

function historyEvent(): Record<string, unknown> {
  return {
    type: "history",
    messages: controller.session.messages.map((message) => ({
      role: message.role,
      content: typeof message.content === "string" ? message.content : null,
      display:
        message.role === "assistant" && typeof message.content === "string"
          ? formatAssistantResponse(message.content).text
          : null,
      tool_call_id: message.tool_call_id ?? null,
      tool_calls:
        message.tool_calls?.map((call) => {
          let summary = "";
          try {
            const tool = controller.tools.find(
              (candidate) => candidate.name === call.function.name,
            );
            const callArgs = JSON.parse(call.function.arguments) as Record<string, unknown>;
            summary = tool?.summarize?.(callArgs) ?? "";
          } catch {
            summary = "";
          }
          return { id: call.id, name: call.function.name, summary };
        }) ?? [],
    })),
  };
}

try {
  controller = new Controller({
    cwd,
    args,
    ui: undefined as unknown as AgentUI,
    events: {},
    persistPreferences: true,
  });
  ui = new RpcUI(cwd, controller.config);
  controller.ui = ui;
  // The agent captured the placeholder UI; rebuild with the real one.
  controller.rebuildAgent();
} catch (error) {
  emit({ type: "fatal", message: messageOf(error) });
  process.exit(1);
}

controller.events = {
  onState: () => emit(stateEvent()),
  onUsage: () => emit(usageEvent()),
  onHistory: () => emit(historyEvent()),
  onSession: () =>
    emit({ type: "session", ...controller.sessionValue() }),
  onModel: (model) => emit({ type: "model", model }),
  onQueue: (queued, steering) => emit({ type: "queue", queued, steering }),
  onTurnStart: () => emit({ type: "turn_start" }),
  onTurnEnd: (cancelled, failed) =>
    emit({ type: "turn_end", cancelled, failed }),
  onNotice: (text) => emit({ type: "notice", text }),
  onConnection: (state, message, models) =>
    emit({ type: "connection", state, message, models }),
};

emit({
  type: "ready",
  version: VERSION,
  cwd,
  endpoint: controller.config.baseUrl,
  model: controller.config.model,
  api_key: Boolean(controller.config.apiKey),
  connected: false,
  session: controller.sessionValue(),
  plan: controller.permissions.isPlanMode(),
  mode: controller.permissions.mode(),
  yolo: controller.config.yolo,
  reasoning: controller.config.showReasoning,
  reasoning_effort: controller.config.reasoningEffort ?? null,
  bell: controller.config.bell,
  ...controller.gitFields(),
});
emit(historyEvent());

void controller.start();
void refreshGitInfo(cwd)
  .then(() => controller.emitState())
  .catch(() => {
    // Workspaces without git keep the empty state.
  });
void controller.checkConnection();

let commandQueue: Promise<void> = Promise.resolve();
let shuttingDown = false;

async function handleCommand(message: Record<string, unknown>): Promise<void> {
  const id = String(message.id ?? "");
  const name = String(message.name ?? "");
  try {
    if (controller.running && !READ_ONLY_COMMANDS.has(name)) {
      emit({ type: "notice", text: "Wait for the current request to finish." });
      throw new Error("Wait for the current request to finish.");
    }
    const value = await controller.command(name, message.args);
    emit({ type: "response", id, ok: true, value });
  } catch (error) {
    emit({ type: "response", id, ok: false, error: messageOf(error) });
  }
}

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  controller?.cancel();
  ui?.denyAll();
  try {
    await controller?.dispose();
  } catch {
    // Best effort.
  }
  setTimeout(() => process.exit(0), 50);
}

async function handleLine(line: string): Promise<void> {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  let message: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected a JSON object.");
    }
    message = parsed as Record<string, unknown>;
  } catch (error) {
    emit({ type: "error", message: `Invalid command: ${messageOf(error)}` });
    return;
  }

  switch (message.type) {
    case "prompt": {
      const text = typeof message.text === "string" ? message.text : "";
      if (text.trim().length === 0) {
        emit({ type: "error", message: "Prompt is empty." });
        return;
      }
      const rawMode = message.mode;
      const mode = rawMode === "queue" || rawMode === "steer" ? rawMode : "run";
      try {
        await controller.runPrompt(text, { mode });
      } catch (error) {
        emit({ type: "error", message: messageOf(error) });
      }
      break;
    }
    case "permission": {
      const id = String(message.id ?? "");
      const answer = message.answer;
      if (answer !== "once" && answer !== "session" && answer !== "deny") {
        emit({ type: "error", message: "Invalid permission answer." });
        return;
      }
      ui.respond(id, answer);
      break;
    }
    case "question": {
      const id = String(message.id ?? "");
      const raw = message.answer;
      const answer = Array.isArray(raw)
        ? raw.map((entry) => String(entry))
        : String(raw ?? "");
      ui.respondQuestion(id, answer);
      break;
    }
    case "cancel":
      controller.cancel();
      ui.denyAll();
      break;
    case "command": {
      if (READ_ONLY_COMMANDS.has(String(message.name ?? ""))) {
        void handleCommand(message);
      } else {
        commandQueue = commandQueue.then(() => handleCommand(message));
      }
      break;
    }
    case "state":
      emit(stateEvent());
      break;
    case "ping":
      emit({ type: "pong" });
      break;
    case "shutdown":
      await shutdown();
      break;
    default:
      emit({ type: "error", message: `Unknown message type: ${String(message.type)}` });
      break;
  }
}

process.stdout.on("error", () => process.exit(0));
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  void handleLine(line);
});
rl.on("close", () => void shutdown());

// Keep unused imports used for type narrowing in edge cases.
void formatAuditEvent;
