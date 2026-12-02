import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Agent } from "./agent.ts";
import type { AgentUI, PermissionAnswer } from "./agent.ts";
import { discoverCommands, expandCommand, findCommand } from "./commands.ts";
import {
  REASONING_EFFORTS,
  VERSION,
  applyOpenRouterKey,
  estimateCost,
  loadConfig,
  parseReasoningEffort,
} from "./config.ts";
import type { Config, ReasoningEffort } from "./config.ts";
import { diffLines } from "./diff.ts";
import { ProviderError, isAbortError } from "./errors.ts";
import { readGitInfo } from "./git.ts";
import { generateInstructions } from "./init.ts";
import { expandMentions, listFiles } from "./mentions.ts";
import { PermissionManager } from "./permissions.ts";
import { createProvider } from "./provider.ts";
import { Session } from "./session.ts";
import { bashTool } from "./tools/bash.ts";
import { applyEdit } from "./tools/edit.ts";
import { createTools } from "./tools/index.ts";
import type { Tool } from "./tools/index.ts";
import { resolveWorkspacePath } from "./tools/paths.ts";
import { resetTodos } from "./tools/todo.ts";

interface RpcArgs {
  cwd: string;
  model: string | undefined;
  baseUrl: string | undefined;
  apiKey: string | undefined;
  fallbackModels: string[];
  autoFallback: boolean | undefined;
  yolo: boolean;
  plan: boolean;
  acceptEdits: boolean;
  reasoning: boolean;
  reasoningEffort: ReasoningEffort | undefined;
  resume: string | true | undefined;
  continueSession: boolean;
}

function parseArgs(argv: string[]): RpcArgs {
  const args: RpcArgs = {
    cwd: process.cwd(),
    model: undefined,
    baseUrl: undefined,
    apiKey: undefined,
    fallbackModels: [],
    autoFallback: undefined,
    yolo: false,
    plan: false,
    acceptEdits: false,
    reasoning: false,
    reasoningEffort: undefined,
    resume: undefined,
    continueSession: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--cwd":
        args.cwd = argv[++i] ?? args.cwd;
        break;
      case "-m":
      case "--model":
        args.model = argv[++i];
        break;
      case "--base-url":
        args.baseUrl = argv[++i];
        break;
      case "--api-key":
        args.apiKey = argv[++i];
        break;
      case "--fallback-model": {
        const model = argv[++i];
        if (model) args.fallbackModels.push(model);
        break;
      }
      case "--fallback-models": {
        const list = argv[++i];
        if (list) {
          args.fallbackModels.push(
            ...list
              .split(",")
              .map((model) => model.trim())
              .filter((model) => model.length > 0),
          );
        }
        break;
      }
      case "--auto-fallback":
        args.autoFallback = true;
        break;
      case "--no-auto-fallback":
        args.autoFallback = false;
        break;
      case "-y":
      case "--yolo":
        args.yolo = true;
        break;
      case "--plan":
        args.plan = true;
        break;
      case "--accept-edits":
        args.acceptEdits = true;
        break;
      case "--reasoning":
        args.reasoning = true;
        break;
      case "--reasoning-effort":
      case "--think": {
        const value = argv[++i];
        if (value) {
          const effort = parseReasoningEffort(value);
          if (effort) args.reasoningEffort = effort;
        }
        break;
      }
      case "--resume": {
        const next = argv[i + 1];
        if (next && !next.startsWith("-")) {
          args.resume = next;
          i++;
        } else {
          args.resume = true;
        }
        break;
      }
      case "-c":
      case "--continue":
        args.resume = true;
        args.continueSession = true;
        break;
      default:
        break;
    }
  }

  if (args.continueSession) args.resume = true;
  return args;
}

function emit(event: Record<string, unknown>): void {
  try {
    process.stdout.write(`${JSON.stringify(event)}\n`);
  } catch {
    process.exit(0);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : "";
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
      const original = readFileSync(target, "utf8");
      return diffLines(original, content, 3, 120);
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
      const edits = Array.isArray(args.edits) ? args.edits : [];
      for (const raw of edits) {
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
  private toolSeq = 0;
  private activeToolId: string | undefined;

  constructor(cwd: string, config: Config) {
    this.cwd = cwd;
    this.config = config;
  }

  onText(text: string): void {
    emit({ type: "text", text });
  }

  onReasoning(text: string): void {
    emit({ type: "reasoning", text });
  }

  onToolStart(name: string, summary: string, args: Record<string, unknown>): void {
    const id = `tool_${++this.toolSeq}`;
    this.activeToolId = id;
    emit({ type: "tool_start", id, name, summary, args });
  }

  onToolEnd(name: string, output: string, durationMs: number, isError: boolean): void {
    emit({
      type: "tool_end",
      id: this.activeToolId ?? `tool_${++this.toolSeq}`,
      name,
      output,
      duration_ms: durationMs,
      is_error: isError,
    });
    this.activeToolId = undefined;
  }

  onStatus(text: string): void {
    emit({ type: "status", text });
  }

  onNotice(text: string): void {
    emit({ type: "notice", text });
  }

  onUsage(): void {
    emitUsage();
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

    return new Promise<PermissionAnswer>((resolve) => {
      let settled = false;
      const finish = (answer: PermissionAnswer) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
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
        args,
        preview,
      });
    });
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
  }
}

const args = parseArgs(process.argv.slice(2));
const cwd = args.cwd;

let config: Config;
try {
  config = loadConfig(cwd);
} catch (error) {
  emit({ type: "fatal", message: messageOf(error) });
  process.exit(1);
}

if (args.model) config.model = args.model;
if (args.baseUrl) config.baseUrl = args.baseUrl.replace(/\/+$/, "");
if (args.apiKey) config.apiKey = args.apiKey;
if (args.fallbackModels.length > 0) config.fallbackModels = args.fallbackModels;
if (args.autoFallback !== undefined) config.autoFallback = args.autoFallback;
if (args.yolo) config.yolo = true;
if (args.reasoning) config.showReasoning = true;
if (args.reasoningEffort !== undefined) config.reasoningEffort = args.reasoningEffort;
applyOpenRouterKey(config, { cwd });

const provider = createProvider(config);

const tools: Tool[] = createTools();
const permissions = new PermissionManager(config, args.plan, args.acceptEdits);
const ui = new RpcUI(cwd, config);

let session: Session;
try {
  if (args.resume === true) {
    session = Session.latest(cwd) ?? Session.create(cwd, config.model);
  } else if (typeof args.resume === "string") {
    session = Session.load(args.resume);
  } else {
    session = Session.create(cwd, config.model);
  }
} catch (error) {
  emit({ type: "fatal", message: messageOf(error) });
  process.exit(1);
}

if (args.model) {
  session.model = config.model;
} else if (session.model !== config.model) {
  config.model = session.model;
}
provider.setModel(config.model);

provider.onSwitch = (target, previousModel, reason) => {
  config.model = target.model;
  config.baseUrl = target.baseUrl;
  config.apiKey = target.apiKey;
  if (target.context && target.context > 0) config.contextWindow = target.context;
  session.model = target.model;
  session.save();
  const detail = reason instanceof Error ? reason.message : String(reason ?? "");
  emit({
    type: "notice",
    text:
      `Model "${previousModel}" is unavailable` +
      (detail ? ` (${detail.slice(0, 160)})` : "") +
      `. Switched to "${target.model}".`,
  });
  emit({ type: "model", model: target.model });
  emitState();
};

let agent = new Agent({ provider, tools, permissions, session, config, ui });

function sessionValue(): Record<string, unknown> {
  return {
    id: session.id,
    title: session.title,
    cwd: session.cwd,
    model: session.model,
    messages: session.messages.length,
    estimated_tokens: session.estimatedTokens(),
    input_tokens: session.inputTokens,
    output_tokens: session.outputTokens,
  };
}

function gitFields(): Record<string, unknown> {
  const info = readGitInfo(cwd);
  return { git_branch: info.branch ?? null, git_dirty: info.dirty };
}

function stateValue(): Record<string, unknown> {
  return {
    session: sessionValue(),
    model: config.model,
    endpoint: config.baseUrl,
    api_key: Boolean(config.apiKey),
    plan: permissions.isPlanMode(),
    accept_edits: permissions.isAcceptEdits(),
    mode: permissions.mode(),
    yolo: config.yolo,
    reasoning: config.showReasoning,
    reasoning_effort: config.reasoningEffort ?? null,
    ...gitFields(),
  };
}

function emitState(): void {
  emit({ type: "state", ...stateValue() });
}

function emitUsage(): void {
  emit({
    type: "usage",
    input_tokens: session.inputTokens,
    output_tokens: session.outputTokens,
    estimated: session.estimatedTokens(),
    context_window: config.contextWindow,
    messages: session.messages.length,
    cost: estimateCost(config, session.inputTokens, session.outputTokens) ?? 0,
  });
}

function emitHistory(): void {
  emit({
    type: "history",
    messages: session.messages.map((message) => ({
      role: message.role,
      content: typeof message.content === "string" ? message.content : null,
    })),
  });
}

function rebuildAgent(): void {
  agent = new Agent({ provider, tools, permissions, session, config, ui });
}

emit({
  type: "ready",
  version: VERSION,
  cwd,
  endpoint: config.baseUrl,
  model: config.model,
  api_key: Boolean(config.apiKey),
  connected: false,
  session: sessionValue(),
  plan: permissions.isPlanMode(),
  accept_edits: permissions.isAcceptEdits(),
  mode: permissions.mode(),
  yolo: config.yolo,
  reasoning: config.showReasoning,
  reasoning_effort: config.reasoningEffort ?? null,
  ...gitFields(),
});

emitHistory();

let currentController: AbortController | undefined;
let running = false;
let commandQueue: Promise<void> = Promise.resolve();

async function runPrompt(text: string): Promise<void> {
  if (running) {
    emit({ type: "error", message: "A request is already running." });
    return;
  }
  running = true;
  const controller = new AbortController();
  currentController = controller;
  emit({ type: "turn_start" });
  try {
    await agent.run(expandMentions(text, cwd), controller.signal);
    emit({ type: "turn_end", cancelled: false });
  } catch (error) {
    if (isAbortError(error)) {
      emit({ type: "turn_end", cancelled: true });
    } else {
      emit({ type: "error", message: messageOf(error) });
      emit({ type: "turn_end", cancelled: false, failed: true });
    }
  } finally {
    running = false;
    currentController = undefined;
    try {
      session.save();
    } catch {
      // ignore
    }
    emitState();
    emitUsage();
  }
}

let checking = false;

async function checkConnection(): Promise<void> {
  if (checking) return;
  checking = true;
  emit({ type: "connection", state: "checking" });
  try {
    const models = await provider.listModels();
    emit({ type: "connection", state: "online", models: models.length });
  } catch (error) {
    // A missing /models route still means the host is reachable.
    if (error instanceof ProviderError && error.status === 404) {
      emit({ type: "connection", state: "online", models: 0 });
    } else {
      emit({ type: "connection", state: "offline", message: messageOf(error) });
    }
  } finally {
    checking = false;
  }
}

async function handleCommand(message: Record<string, unknown>): Promise<void> {
  const id = String(message.id ?? "");
  const name = String(message.name ?? "");
  const rawArgs = message.args;
  const commandArgs =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};

  const ok = (value?: unknown) => emit({ type: "response", id, ok: true, value });
  const fail = (error: unknown) =>
    emit({ type: "response", id, ok: false, error: messageOf(error) });

  try {
    switch (name) {
      case "model.set": {
        const model = stringArg(commandArgs, "model").trim();
        if (!model) throw new Error("model is required.");
        agent.setModel(model);
        emit({ type: "model", model: config.model });
        emitState();
        ok({ model: config.model });
        break;
      }
      case "model.get":
        ok({ model: config.model });
        break;
      case "models.list": {
        const models = await provider.listModels();
        ok(models);
        break;
      }
      case "sessions.list":
        ok(Session.list(50));
        break;
      case "session.load": {
        const sessionId = stringArg(commandArgs, "id").trim();
        if (!sessionId) throw new Error("id is required.");
        session = Session.load(sessionId);
        config.model = session.model;
        provider.setModel(config.model);
        resetTodos();
        rebuildAgent();
        emit({ type: "session", ...sessionValue() });
        emitState();
        emitUsage();
        emitHistory();
        ok(sessionValue());
        break;
      }
      case "session.clear":
        session.reset();
        resetTodos();
        emit({ type: "session", ...sessionValue() });
        emitState();
        emitUsage();
        emitHistory();
        ok(sessionValue());
        break;
      case "session.compact": {
        const compacted = await session.compact(provider, config);
        emit({
          type: "notice",
          text: compacted
            ? `Compacted. Estimated context is now ~${session.estimatedTokens().toLocaleString()} tokens.`
            : "Nothing to compact yet.",
        });
        emitState();
        emitUsage();
        ok({ compacted });
        break;
      }
      case "session.info":
        ok(sessionValue());
        break;
      case "plan.set":
        permissions.setPlanMode(commandArgs.enabled === true);
        emitState();
        ok({ plan: permissions.isPlanMode() });
        break;
      case "mode.set": {
        const mode = stringArg(commandArgs, "mode").trim();
        if (!permissions.setMode(mode)) {
          throw new Error(`Unknown mode "${mode}". Use default, accept-edits, or plan.`);
        }
        emitState();
        ok({ mode: permissions.mode() });
        break;
      }
      case "yolo.set":
        config.yolo = commandArgs.enabled === true;
        emitState();
        ok({ yolo: config.yolo });
        break;
      case "reasoning.set":
        config.showReasoning = commandArgs.enabled === true;
        emitState();
        ok({ reasoning: config.showReasoning });
        break;
      case "reasoning.effort": {
        const raw = commandArgs.effort;
        let effort: ReasoningEffort | undefined;
        if (raw === null || raw === undefined) {
          effort = undefined;
        } else if (typeof raw === "string") {
          const normalized = raw.trim().toLowerCase();
          if (normalized === "" || normalized === "auto" || normalized === "default") {
            effort = undefined;
          } else {
            effort = parseReasoningEffort(normalized);
            if (!effort) {
              throw new Error(
                `Invalid reasoning effort "${raw}". Use ${REASONING_EFFORTS.join(", ")} (or off).`,
              );
            }
          }
        } else {
          throw new Error("effort must be a string or null.");
        }
        config.reasoningEffort = effort;
        provider.setReasoningEffort(effort);
        emitState();
        ok({ reasoning_effort: effort ?? null });
        break;
      }
      case "cost.get":
        ok({
          session: sessionValue(),
          estimated_tokens: session.estimatedTokens(),
          input_tokens: session.inputTokens,
          output_tokens: session.outputTokens,
          context_window: config.contextWindow,
          cost: estimateCost(config, session.inputTokens, session.outputTokens) ?? 0,
        });
        break;
      case "tools.list":
        ok(
          tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            readOnly: tool.readOnly,
            mode: permissions.decide(tool.name, tool.readOnly),
          })),
        );
        break;
      case "commands.list":
        ok(
          discoverCommands(cwd).map((command) => ({
            name: command.name,
            description: command.description,
            source: command.source,
          })),
        );
        break;
      case "custom.run": {
        const name = stringArg(commandArgs, "name").trim();
        const command = findCommand(discoverCommands(cwd), name);
        if (!command) throw new Error(`Unknown command: ${name}`);
        const prompt = expandCommand(command, stringArg(commandArgs, "arguments"));
        emit({ type: "notice", text: `Ran /${command.name}.` });
        ok({ name: command.name });
        const previousModel = command.model ? config.model : undefined;
        if (command.model) agent.setModel(command.model);
        void runPrompt(prompt).finally(() => {
          if (previousModel) {
            agent.setModel(previousModel);
            emitState();
          }
        });
        break;
      }
      case "files.list": {
        const query = stringArg(commandArgs, "query");
        ok(listFiles(cwd, query));
        break;
      }
      case "shell.run": {
        const command = stringArg(commandArgs, "command").trim();
        if (!command) throw new Error("command is required.");
        if (permissions.isPlanMode()) {
          throw new Error("Plan mode is read-only. Switch modes to run shell commands.");
        }
        if (permissions.decide("bash", false) === "deny") {
          throw new Error('Permission for "bash" is set to deny.');
        }
        const started = Date.now();
        const output = await bashTool.execute({ command }, { cwd, config });
        ok({ output, duration_ms: Date.now() - started });
        emitState();
        break;
      }
      case "connection.check":
        await checkConnection();
        ok({ checked: true });
        break;
      case "init": {
        const target = await generateInstructions(provider, session, config, (text) =>
          emit({ type: "status", text }),
        );
        emit({ type: "status", text: "" });
        emit({ type: "notice", text: `Created ${target}.` });
        ok({ path: target });
        break;
      }
      case "shutdown":
        ok({});
        shutdown();
        break;
      default:
        fail(`Unknown command: ${name}`);
        break;
    }
  } catch (error) {
    fail(error);
  }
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
      void runPrompt(text);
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
    case "cancel":
      currentController?.abort();
      ui.denyAll();
      break;
    case "command":
      commandQueue = commandQueue.then(() => handleCommand(message));
      break;
    case "state":
      emitState();
      break;
    case "ping":
      emit({ type: "pong" });
      break;
    case "shutdown":
      shutdown();
      break;
    default:
      emit({ type: "error", message: `Unknown message type: ${String(message.type)}` });
      break;
  }
}

let shuttingDown = false;

function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  currentController?.abort();
  ui.denyAll();
  try {
    session.save();
  } catch {
    // ignore
  }
  setTimeout(() => process.exit(0), 50);
}

process.stdout.on("error", () => process.exit(0));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  void handleLine(line);
});
rl.on("close", () => shutdown());

void checkConnection();
