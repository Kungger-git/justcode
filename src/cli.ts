#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { enableCompileCache } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Interface as ReadlineInterface } from "node:readline";
import type { AgentUI, PermissionAnswer } from "./agent.ts";
import { parseCliArgs } from "./args.ts";
import type { CommonArgs } from "./args.ts";
import { DEFAULT_MODEL, VERSION, dataDir } from "./config.ts";
import type { Config } from "./config.ts";
import { Controller } from "./controller.ts";
import { expandCommand, findCommand } from "./commands.ts";
import { isAbortError } from "./errors.ts";
import type { ModelInfo } from "./models/types.ts";
import { MachineOutput } from "./output.ts";
import {
  MarkdownStream,
  Spinner,
  colorizeDiff,
  error,
  info,
  style,
  success,
  toolHeader,
  toolOutput,
  warn,
} from "./render.ts";
import { Session } from "./session.ts";
import type { TurnUsage } from "./session.ts";

try {
  enableCompileCache?.();
} catch {
  // Older Node versions simply do not have a compile cache.
}

function helpText(): string {
  return `${style.bold("justcode")} ${VERSION} — a terminal coding assistant

${style.bold("Usage")}
  justcode                       start an interactive session
  justcode "fix the tests"       run one request and exit
  justcode -p "explain src"      print mode (stdout only)
  justcode -p --output-format json "summarize"    machine-readable result
  justcode -c                    continue the last session in this directory
  justcode --resume <id>         resume a specific session

${style.bold("Options")}
  -m, --model <id>      model id (default: ${DEFAULT_MODEL})
      --base-url <url>  OpenAI-compatible endpoint (default: OpenRouter)
      --api-key <key>   bearer token; otherwise OPENROUTER_KEY from ~/.env is used
  -y, --yolo            skip permission prompts (use with care)
      --plan            start in read-only plan mode (the default)
      --build           start in build mode (writes and commands ask first)
      --verbose         show full tool output
      --reasoning       show the model's reasoning stream
      --reasoning-effort <level>
                        none, minimal, low, medium, high, or max
      --output-format <fmt>
                        text, json, or stream-json (implies print mode)
      --list            list saved sessions
  -h, --help            show this help
  -v, --version         show the version

${style.bold("Slash commands")}  /help /clear /compact /model /models /sessions
                     /resume /plan /mode /commands /cost /audit /init /tools
                     /checkpoints /checkpoint /rewind /skills /ps /mcp
                     /connection /verbose /reasoning /think /yolo /exit

${style.bold("Composer")}  prefix ! to run a shell command, use @path to attach a file
`;
}

class LineReader {
  private rl: ReadlineInterface;
  private iterator: AsyncIterator<string>;
  private queue: string[] = [];
  private waiters: Array<(value: string | null) => void> = [];
  private closed = false;
  private pumping = false;

  constructor(rl: ReadlineInterface) {
    this.rl = rl;
    this.iterator = rl[Symbol.asyncIterator]();
    rl.on("close", () => {
      this.closed = true;
      while (this.waiters.length > 0) this.waiters.shift()?.(null);
    });
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    while (!this.closed) {
      let next: IteratorResult<string>;
      try {
        next = await this.iterator.next();
      } catch {
        break;
      }
      if (next.done) {
        this.closed = true;
        break;
      }
      const waiter = this.waiters.shift();
      if (waiter) waiter(next.value);
      else this.queue.push(next.value);
    }
    this.closed = true;
    while (this.waiters.length > 0) this.waiters.shift()?.(null);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  async read(prompt: string): Promise<string | null> {
    if (this.closed) return null;
    this.rl.setPrompt(prompt);
    this.rl.prompt();
    if (this.queue.length > 0) return this.queue.shift() as string;
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.rl.close();
  }

  /** Resolve any pending read with null (used when a permission prompt is cancelled). */
  cancelPending(): void {
    while (this.waiters.length > 0) this.waiters.shift()?.(null);
  }

  write(text: string): void {
    process.stdout.write(text);
  }
}

function permissionDescription(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "bash") return String(args.command ?? "");
  if (toolName === "write" || toolName === "edit" || toolName === "multiedit") {
    return String(args.path ?? "");
  }
  if (toolName === "apply_patch") return String(args.patch ?? "").slice(0, 2000);
  const json = JSON.stringify(args);
  return json.length > 200 ? `${json.slice(0, 200)}…` : json;
}

class TerminalUI implements AgentUI {
  verbose: boolean;
  printMode: boolean;
  private spinner = new Spinner();
  private stream: MarkdownStream | undefined;
  private reasoningActive = false;
  private reader: LineReader | undefined;
  private config: Config;
  pendingPermission = false;

  constructor(config: Config, printMode: boolean, verbose: boolean, reader?: LineReader) {
    this.config = config;
    this.printMode = printMode;
    this.verbose = verbose;
    this.reader = reader;
  }

  setReader(reader: LineReader): void {
    this.reader = reader;
  }

  private finishText(): void {
    if (this.stream) {
      this.stream.end();
      this.stream = undefined;
    }
    if (this.reasoningActive) {
      process.stdout.write("\n");
      this.reasoningActive = false;
    }
  }

  onText(text: string): void {
    this.spinner.stop();
    if (this.reasoningActive) {
      process.stdout.write("\n");
      this.reasoningActive = false;
    }
    if (!this.stream) this.stream = new MarkdownStream(process.stdout);
    this.stream.push(text);
  }

  onReasoning(text: string): void {
    if (!this.config.showReasoning) return;
    this.spinner.stop();
    if (this.stream) {
      this.stream.end();
      this.stream = undefined;
    }
    if (!this.reasoningActive) {
      process.stdout.write(style.dim("thinking: "));
      this.reasoningActive = true;
    }
    process.stdout.write(style.dim(text));
  }

  onToolStart(_id: string, name: string, summary: string): void {
    this.spinner.stop();
    this.finishText();
    if (this.printMode) {
      process.stderr.write(style.dim(`● ${name} ${summary}\n`));
    } else {
      toolHeader(name, summary);
    }
  }

  onToolEnd(
    _id: string,
    name: string,
    output: string,
    durationMs: number,
    isError: boolean,
  ): void {
    if (!this.printMode || this.verbose) {
      if ((name === "edit" || name === "multiedit") && !isError) {
        const newline = output.indexOf("\n");
        if (newline !== -1) {
          const header = output.slice(0, newline);
          const diff = output.slice(newline + 1);
          process.stdout.write(`  ${style.gray(header)}\n`);
          const lines = diff.split("\n");
          const shown = this.verbose ? lines : lines.slice(0, 24);
          process.stdout.write(
            shown.map((line) => `  ${colorizeDiff(line)}`).join("\n") +
              (shown.length < lines.length ? `\n  ${style.dim("…")}` : "") +
              "\n",
          );
        } else {
          process.stdout.write(`  ${style.gray(output)}\n`);
        }
      } else if (!this.printMode || this.verbose) {
        toolOutput(output, this.verbose, isError);
      }
    }
    if (this.printMode && isError) {
      process.stderr.write(style.red(output.split("\n")[0] ?? "") + "\n");
    }
    if (!this.printMode) {
      this.spinner.start("Thinking…");
    }
  }

  onStatus(text: string): void {
    if (this.printMode) return;
    if (text.length === 0) this.spinner.stop();
    else this.spinner.start(text);
  }

  onNotice(text: string): void {
    this.spinner.stop();
    this.finishText();
    if (this.printMode) process.stderr.write(text + "\n");
    else info(text);
  }

  onUsage(): void {
    // Totals are available through /cost.
  }

  onTurnUsage(usage: TurnUsage): void {
    this.spinner.stop();
    this.finishText();
    const cost = usage.cost === undefined ? "cost unknown" : `$${usage.cost.toFixed(4)}`;
    const line =
      `turn ${usage.index}: ${usage.inputTokens.toLocaleString()} in / ` +
      `${usage.outputTokens.toLocaleString()} out · ${cost}`;
    if (this.printMode) process.stderr.write(style.dim(line + "\n"));
    else process.stdout.write(`  ${style.dim(line)}\n`);
  }

  async askPermission(
    toolName: string,
    summary: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<PermissionAnswer> {
    this.spinner.stop();
    this.finishText();

    if (!this.reader || !process.stdin.isTTY || signal?.aborted) {
      return "deny";
    }

    const detail = permissionDescription(toolName, args);
    process.stdout.write(
      `\n${style.yellow("Permission required")} ${style.bold(toolName)}` +
        (summary && summary !== detail ? ` ${style.dim(summary)}` : "") +
        "\n",
    );
    if (detail) {
      const lines = detail.split("\n").slice(0, 12);
      process.stdout.write(lines.map((line) => `  ${style.gray(line)}`).join("\n") + "\n");
      if (detail.split("\n").length > 12) process.stdout.write(`  ${style.dim("…")}\n`);
    }

    this.pendingPermission = true;
    const read = this.reader.read(
      `${style.bold("[a]")}llow once  ${style.bold("[s]")}ession  ${style.bold("[d]")}eny › `,
    );
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<PermissionAnswer>((resolve) => {
      onAbort = () => {
        this.reader?.cancelPending();
        resolve("deny");
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    const answer = await Promise.race([read, aborted]);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    this.pendingPermission = false;

    const choice = (answer ?? "d").trim().toLowerCase();
    if (choice === "a" || choice === "y" || choice === "allow" || choice === "once") return "once";
    if (choice === "s" || choice === "session" || choice === "always") return "session";
    return "deny";
  }

  idle(): void {
    this.spinner.stop();
    this.finishText();
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function printSessions(): void {
  const sessions = Session.list(30);
  if (sessions.length === 0) {
    info("No saved sessions yet.");
    return;
  }
  for (const session of sessions) {
    const date = new Date(session.updated_at).toLocaleString();
    process.stdout.write(
      `${style.cyan(session.id)}  ${style.dim(date)}  ${session.title || "(untitled)"}\n` +
        `  ${style.gray(session.cwd)} · ${session.model}\n`,
    );
  }
}

function formatModels(models: ModelInfo[], active: string): string {
  const format = (model: ModelInfo) => {
    const context = model.contextWindow ?? model.context;
    return (
      `  ${model.id === active ? style.green("*") : " "} ${style.bold(model.id)}` +
      (context ? style.dim(`  ${Math.round(context / 1000)}k context`) : "") +
      (model.capabilities.vision ? style.dim("  vision") : "") +
      (model.capabilities.reasoning ? style.dim("  reasoning") : "")
    );
  };
  const free = models.filter((model) => model.id.includes("free"));
  const paid = models.filter((model) => !model.id.includes("free"));
  return (
    style.bold("Free models") +
    "\n" +
    (free.length > 0 ? free.map(format).join("\n") : "  (none advertised)") +
    "\n" +
    style.bold("\nOther models") +
    "\n" +
    (paid.length > 0 ? paid.slice(0, 30).map(format).join("\n") : "  (none advertised)")
  );
}

async function main(): Promise<void> {
  let args: CommonArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }

  if (args.help) {
    process.stdout.write(helpText());
    return;
  }
  if (args.version) {
    process.stdout.write(`justcode ${VERSION}\n`);
    return;
  }
  if (args.list) {
    printSessions();
    return;
  }

  const cwd = args.cwd;
  const machine = args.outputFormat !== "text";
  const interactive = !machine && process.stdin.isTTY && args.prompt === undefined && !args.print;
  const cleanStdout = args.print || machine || !process.stdout.isTTY;

  let controller: Controller;
  try {
    controller = new Controller({
      cwd,
      args,
      ui: undefined as unknown as AgentUI,
    });
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }

  let ui: TerminalUI;
  let machineOutput: MachineOutput | undefined;
  if (machine) {
    machineOutput = new MachineOutput(args.outputFormat as "json" | "stream-json");
    controller.ui = machineOutput;
  } else {
    ui = new TerminalUI(controller.config, cleanStdout, args.verbose);
    controller.ui = ui;
  }
  controller.events = {
    onNotice: (text) => controller.ui.onNotice?.(text),
    onModel: () => undefined,
    onConnection: () => undefined,
  };
  controller.rebuildAgent();

  void controller.start();

  const summary = async () => {
    const usage = controller.usageValue();
    return {
      session_id: controller.session.id,
      model: controller.config.model,
      cwd: controller.cwd,
      input_tokens: controller.session.inputTokens,
      output_tokens: controller.session.outputTokens,
      estimated_tokens: controller.session.estimatedTokens(),
      context_window: controller.config.contextWindow,
      cost:
        typeof usage.cost === "number" && usage.cost_known ? usage.cost : undefined,
      cost_known: usage.cost_known === true,
      turns: controller.session.recentTurns(100),
    };
  };

  if (!interactive) {
    // In a one-shot terminal run we still want permission prompts.
    let oneShotRl: ReadlineInterface | undefined;
    let oneShotReader: LineReader | undefined;
    if (!machine && process.stdin.isTTY) {
      oneShotRl = createInterface({
        input: process.stdin,
        output: process.stdout,
        terminal: true,
        historySize: 100,
      });
      oneShotReader = new LineReader(oneShotRl);
      ui.setReader(oneShotReader);
    }

    let prompt = args.prompt;
    let commandModel: string | undefined;
    if (prompt === undefined) {
      if (process.stdin.isTTY) {
        machineOutput?.fail('No prompt provided. Try: justcode "explain this repository"');
        if (!machineOutput) {
          error('No prompt provided. Try: justcode "explain this repository"');
        }
        process.exit(2);
      }
      prompt = (await readStdin()).trim();
    }
    if (!prompt) {
      machineOutput?.fail('No prompt provided. Try: justcode "explain this repository"');
      if (!machineOutput) {
        error('No prompt provided. Try: justcode "explain this repository"');
      }
      process.exit(2);
    }

    if (prompt.startsWith("/")) {
      const [name, ...rest] = prompt.trim().split(/\s+/);
      const command = findCommand(controller.commands(), name);
      if (command) {
        prompt = expandCommand(command, rest.join(" "));
        commandModel = command.model;
      }
    }

    const onSignal = () => controller.cancel();
    process.on("SIGINT", onSignal);

    try {
      await controller.runPrompt(prompt, { model: commandModel });
      ui?.idle();
      if (machineOutput) machineOutput.finish(await summary());
    } catch (err) {
      ui?.idle();
      if (isAbortError(err)) {
        warn("Cancelled.");
        process.exitCode = 130;
      } else {
        const message = err instanceof Error ? err.message : String(err);
        machineOutput?.fail(message);
        error(message);
        process.exitCode = 1;
      }
    } finally {
      process.removeListener("SIGINT", onSignal);
      oneShotReader?.close();
      controller.dispose();
    }
    return;
  }

  // Interactive mode.
  const historyFile = path.join(dataDir(), "history");
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
    historySize: 1000,
    removeHistoryDuplicates: true,
  });
  try {
    const history = readFileSync(historyFile, "utf8").split("\n").filter(Boolean).slice(-1000);
    (rl as unknown as { history: string[] }).history = history;
  } catch {
    // no history yet
  }

  const reader = new LineReader(rl);
  ui.setReader(reader);

  const saveHistory = () => {
    try {
      const history = (rl as unknown as { history?: string[] }).history ?? [];
      writeFileSync(historyFile, history.slice(-1000).join("\n") + "\n", "utf8");
    } catch {
      // ignore
    }
  };

  process.stdout.write(
    `\n${style.bold(style.cyan("justcode"))} ${style.dim("v" + VERSION)}  ` +
      `${style.dim("·")}  ${style.bold(controller.config.model)}  ${style.dim("·")}  ${style.gray(cwd)}\n` +
      `${style.dim(`endpoint: ${controller.config.baseUrl}${controller.config.apiKey ? " · api key set" : ""}`)}\n` +
      `${style.dim("Type /help for commands. Ctrl+C cancels; twice to exit.")}\n\n`,
  );

  let lastSigint = 0;

  const sigint = () => {
    const now = Date.now();
    if (controller.running) {
      controller.cancel();
      process.stdout.write(`\n${style.yellow("Cancelling…")}\n`);
      lastSigint = 0;
      return;
    }
    if (now - lastSigint < 1500) {
      process.stdout.write("\n");
      saveHistory();
      reader.close();
      return;
    }
    lastSigint = now;
    process.stdout.write(`\n${style.dim("Press Ctrl+C again to exit.")}\n`);
  };
  rl.on("SIGINT", sigint);

  const promptMultiline = async (): Promise<string | null> => {
    let text = "";
    for (;;) {
      const prompt = text.length === 0 ? `${style.cyan("›")} ` : `${style.cyan("…")} `;
      const line = await reader.read(prompt);
      if (line === null) return text.length > 0 ? text : null;
      if (line.endsWith("\\")) {
        text += line.slice(0, -1) + "\n";
        continue;
      }
      text += line;
      return text;
    }
  };

  const runTurn = async (text: string, modelOverride?: string): Promise<void> => {
    ui.onStatus("Thinking…");
    try {
      await controller.runPrompt(text, { model: modelOverride });
      ui.idle();
    } catch (err) {
      ui.idle();
      if (isAbortError(err)) warn("Cancelled.");
      else error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCommand = async (input: string): Promise<boolean> => {
    const [command, ...rest] = input.trim().split(/\s+/);
    const value = rest.join(" ").trim();
    const config = controller.config;
    switch (command.toLowerCase()) {
      case "/help":
      case "/?":
        process.stdout.write(helpText());
        return true;
      case "/exit":
      case "/quit":
      case "/q":
        saveHistory();
        reader.close();
        return true;
      case "/clear":
        await controller.command("session.clear");
        success("Conversation cleared.");
        return true;
      case "/compact": {
        ui.onStatus("Compacting conversation…");
        try {
          const compacted = (await controller.command("session.compact")) as {
            compacted: boolean;
          };
          ui.onStatus("");
          if (compacted.compacted) {
            success(
              `Compacted. Estimated context is now ~${controller.session
                .estimatedTokens()
                .toLocaleString()} tokens.`,
            );
          } else {
            info("Nothing to compact yet.");
          }
        } catch (err) {
          ui.onStatus("");
          error(err instanceof Error ? err.message : String(err));
        }
        return true;
      }
      case "/model":
        if (value) {
          await controller.command("model.set", { model: value });
          success(`Model set to ${config.model}.`);
        } else {
          info(`Current model: ${config.model}`);
          info("Change with /model <id>. List available models with /models.");
        }
        return true;
      case "/models": {
        ui.onStatus("Loading models…");
        try {
          const models = (await controller.command("models.list")) as ModelInfo[];
          ui.onStatus("");
          process.stdout.write(formatModels(models, config.model) + "\n");
          info("\nSwitch with /model <id>.");
        } catch (err) {
          ui.onStatus("");
          error(err instanceof Error ? err.message : String(err));
        }
        return true;
      }
      case "/sessions":
        printSessions();
        return true;
      case "/resume": {
        if (!value) {
          info("Usage: /resume <session-id>  (see /sessions)");
          return true;
        }
        try {
          await controller.command("session.load", { id: value });
          success(`Resumed ${controller.session.id} — ${controller.session.title || "(untitled)"}`);
        } catch (err) {
          error(err instanceof Error ? err.message : String(err));
        }
        return true;
      }
      case "/plan":
        await controller.command("plan.set", {
          enabled: !controller.permissions.isPlanMode(),
        });
        success(
          controller.permissions.isPlanMode()
            ? "Plan mode on (read-only)."
            : "Build mode on: writes and commands ask first.",
        );
        return true;
      case "/mode": {
        if (!value) {
          info(`Permission mode: ${controller.permissions.mode()}.`);
          info("Set with /mode plan|build.");
          return true;
        }
        try {
          await controller.command("mode.set", { mode: value });
          success(
            controller.permissions.isPlanMode()
              ? "Plan mode on (read-only)."
              : "Build mode on: writes and commands ask first.",
          );
        } catch (err) {
          warn(err instanceof Error ? err.message : String(err));
        }
        return true;
      }
      case "/commands": {
        const commands = (await controller.command("commands.list")) as Array<{
          name: string;
          source: string;
          description: string;
        }>;
        if (commands.length === 0) {
          info("No custom commands found.");
          info("Add Markdown files under ~/.config/justcode/commands/ or ./.justcode/commands/.");
          return true;
        }
        for (const item of commands) {
          process.stdout.write(
            `  ${style.bold(`/${item.name}`).padEnd(28)} ${style.dim(item.source)}  ${style.gray(item.description)}\n`,
          );
        }
        return true;
      }
      case "/yolo":
        await controller.command("yolo.set", { enabled: !config.yolo });
        warn(config.yolo ? "Auto-approve on. Tools run without prompts." : "Auto-approve off.");
        return true;
      case "/verbose":
        ui.verbose = !ui.verbose;
        success(ui.verbose ? "Full tool output on." : "Tool output shortened.");
        return true;
      case "/reasoning":
        await controller.command("reasoning.set", {
          enabled: !controller.config.showReasoning,
        });
        success(config.showReasoning ? "Reasoning stream on." : "Reasoning stream off.");
        return true;
      case "/think":
      case "/effort": {
        if (!value) {
          info(`Reasoning effort: ${config.reasoningEffort ?? "model default"}.`);
          info("Set with /think <none|minimal|low|medium|high|max> (or off).");
          return true;
        }
        try {
          const result = (await controller.command("reasoning.effort", {
            effort: value,
          })) as { reasoning_effort: string | null };
          success(
            result.reasoning_effort === null
              ? "Reasoning effort reset to the model default."
              : result.reasoning_effort === "none"
                ? "Thinking off for this session."
                : `Reasoning effort set to ${result.reasoning_effort}.`,
          );
        } catch (err) {
          warn(err instanceof Error ? err.message : String(err));
        }
        return true;
      }
      case "/cost": {
        const data = (await controller.command("cost.get")) as {
          session: { id: string; messages: number };
          input_tokens: number;
          output_tokens: number;
          estimated_tokens: number;
          context_window: number;
          cost: number;
          cost_known: boolean;
          turns: TurnUsage[];
        };
        process.stdout.write(
          `${style.bold("Session")} ${data.session.id}\n` +
            `  messages: ${data.session.messages}  ·  estimated context: ~${data.estimated_tokens.toLocaleString()} tokens\n` +
            `  tokens reported: ${data.input_tokens.toLocaleString()} in / ${data.output_tokens.toLocaleString()} out\n` +
            `  estimated cost: ${data.cost_known ? `$${data.cost.toFixed(4)}` : "unknown (no pricing configured or advertised)"}\n`,
        );
        if (data.turns.length > 0) {
          process.stdout.write(style.bold("Recent turns") + "\n");
          for (const turn of data.turns) {
            const turnCost = turn.cost === undefined ? "unknown" : `$${turn.cost.toFixed(4)}`;
            process.stdout.write(
              `  ${String(turn.index).padStart(3)}  ${style.dim(turn.model)}  ` +
                `${turn.inputTokens.toLocaleString()} in / ${turn.outputTokens.toLocaleString()} out  ${turnCost}\n`,
            );
          }
        }
        return true;
      }
      case "/audit": {
        const requested = Number.parseInt(value, 10);
        const limit = Number.isFinite(requested)
          ? Math.max(1, Math.min(200, requested))
          : 20;
        const data = (await controller.command("audit.list", { limit })) as {
          path: string;
          lines: string[];
        };
        if (data.lines.length === 0) {
          info("No audit entries yet for this session.");
        } else {
          for (const line of data.lines) process.stdout.write(`  ${line}\n`);
        }
        info(`Audit log: ${data.path}`);
        return true;
      }
      case "/checkpoints": {
        const requested = Number.parseInt(value, 10);
        const limit = Number.isFinite(requested)
          ? Math.max(1, Math.min(100, requested))
          : 20;
        const data = (await controller.command("checkpoints.list", { limit })) as {
          lines: string[];
        };
        if (data.lines.length === 0) {
          info("No checkpoints yet. They are created automatically each turn.");
        } else {
          for (const line of data.lines) process.stdout.write(`  ${line}\n`);
        }
        return true;
      }
      case "/checkpoint": {
        const data = (await controller.command("checkpoint.create", {
          label: value.slice(0, 120),
        })) as { checkpoint: { id: number } };
        success(`Created checkpoint #${data.checkpoint.id}.`);
        return true;
      }
      case "/rewind": {
        const id = Number.parseInt(value, 10);
        if (!Number.isFinite(id) || id <= 0) {
          info("Usage: /rewind <checkpoint-id>  (see /checkpoints)");
          return true;
        }
        try {
          const result = (await controller.command("checkpoint.rewind", { id })) as {
            warnings: string[];
            partial: boolean;
            restored_files: string[];
            removed_files: string[];
            line: string;
          };
          if (result.partial) warn("This checkpoint was partial; some changes may remain.");
          for (const warning of result.warnings) warn(warning);
          success(result.line);
          if (result.restored_files.length > 0) {
            info(`Restored: ${result.restored_files.join(", ")}`);
          }
          if (result.removed_files.length > 0) {
            info(`Removed: ${result.removed_files.join(", ")}`);
          }
        } catch (err) {
          error(err instanceof Error ? err.message : String(err));
        }
        return true;
      }
      case "/tools": {
        const tools = (await controller.command("tools.list")) as Array<{
          name: string;
          description: string;
          mode: string;
        }>;
        for (const tool of tools) {
          process.stdout.write(
            `  ${style.bold(tool.name.padEnd(14))} ${style.dim(tool.mode.padEnd(6))} ${style.gray(tool.description.split(".")[0])}\n`,
          );
        }
        return true;
      }
      case "/skills": {
        const skills = (await controller.command("skills.list")) as Array<{
          name: string;
          description: string;
          source: string;
        }>;
        if (skills.length === 0) {
          info("No skills installed.");
          info("Add <dir>/SKILL.md under ~/.config/justcode/skills/ or ./.justcode/skills/.");
          return true;
        }
        for (const skill of skills) {
          process.stdout.write(
            `  ${style.bold(skill.name.padEnd(24))} ${style.dim(skill.source.padEnd(10))} ${style.gray(skill.description)}\n`,
          );
        }
        return true;
      }
      case "/ps": {
        const jobs = (await controller.command("ps.list")) as Array<{ line: string }>;
        if (jobs.length === 0) {
          info("No background jobs.");
          return true;
        }
        for (const job of jobs) process.stdout.write(`  ${job.line}\n`);
        return true;
      }
      case "/mcp": {
        const states = (await controller.command("mcp.list")) as Array<{
          name: string;
          connected: boolean;
          tools: Array<{ name: string; description: string }>;
          error?: string;
        }>;
        if (states.length === 0) {
          info("No MCP servers configured.");
          return true;
        }
        for (const state of states) {
          process.stdout.write(
            `  ${style.bold(state.name)}  ` +
              `${state.connected ? style.green("connected") : style.dim("disconnected")}` +
              `  ${state.tools.length} tool${state.tools.length === 1 ? "" : "s"}` +
              (state.error ? `  ${style.red(state.error)}` : "") +
              "\n",
          );
        }
        return true;
      }
      case "/connection":
        process.stdout.write(
          `  endpoint: ${config.baseUrl}\n` +
            `  model: ${config.model}\n` +
            `  api key: ${config.apiKey ? "set" : "not set"}\n` +
            `  provider: ${controller.provider.kind}\n`,
        );
        return true;
      case "/init":
        try {
          const data = (await controller.command("init")) as { path: string };
          success(`Created ${path.relative(cwd, data.path) || "JUSTCODE.md"}.`);
        } catch (err) {
          ui.onStatus("");
          error(err instanceof Error ? err.message : String(err));
        }
        return true;
      case "/pwd":
        info(cwd);
        return true;
      case "/version":
        info(`justcode ${VERSION}`);
        return true;
      default:
        warn(`Unknown command: ${command}. Type /help for the list.`);
        return true;
    }
  };

  try {
    while (true) {
      const input = await promptMultiline();
      if (input === null) break;
      const trimmed = input.trim();
      if (trimmed.length === 0) continue;

      if (trimmed.startsWith("!")) {
        const command = trimmed.slice(1).trim();
        if (!command) {
          warn("Usage: ! <shell command>");
          continue;
        }
        if (controller.permissions.isPlanMode()) {
          warn("Plan mode is read-only. Switch modes to run shell commands.");
          continue;
        }
        info(`$ ${command}`);
        try {
          const result = (await controller.command("shell.run", { command })) as {
            output: string;
          };
          process.stdout.write(`${result.output}\n`);
        } catch (err) {
          error(err instanceof Error ? err.message : String(err));
        }
        continue;
      }

      if (trimmed.startsWith("/")) {
        const [name, ...rest] = trimmed.split(/\s+/);
        const custom = findCommand(controller.commands(), name);
        if (custom) {
          await runTurn(expandCommand(custom, rest.join(" ")), custom.model);
          continue;
        }
        const shouldContinue = await handleCommand(trimmed);
        if (!shouldContinue) break;
        continue;
      }

      await runTurn(input);
    }
  } finally {
    rl.removeListener("SIGINT", sigint);
    saveHistory();
    reader.close();
    controller.dispose();
  }
}

main().catch((err) => {
  if (isAbortError(err)) {
    process.exit(130);
  }
  error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
