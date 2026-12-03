#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Interface as ReadlineInterface } from "node:readline";
import { Agent } from "./agent.ts";
import type { AgentUI, PermissionAnswer } from "./agent.ts";
import {
  AuditLog,
  auditEnabled,
  formatAuditEvent,
} from "./audit.ts";
import { discoverCommands, expandCommand, findCommand } from "./commands.ts";
import {
  CheckpointManager,
  formatCheckpoint,
  formatRewind,
} from "./checkpoints.ts";
import {
  DEFAULT_MODEL,
  REASONING_EFFORTS,
  VERSION,
  applyOpenRouterKey,
  dataDir,
  estimateCostWithPricing,
  loadConfig,
  parseReasoningEffort,
} from "./config.ts";
import type { Config, ReasoningEffort } from "./config.ts";
import { isAbortError } from "./errors.ts";
import { generateInstructions } from "./init.ts";
import { expandMentions } from "./mentions.ts";
import { PermissionManager } from "./permissions.ts";
import { PricingResolver } from "./pricing.ts";
import { createProvider } from "./provider.ts";
import type { Provider } from "./provider.ts";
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
import { bashTool } from "./tools/bash.ts";
import { createTools } from "./tools/index.ts";
import { resetTodos } from "./tools/todo.ts";
import type { Tool } from "./tools/index.ts";

interface Args {
  prompt: string | undefined;
  model: string | undefined;
  baseUrl: string | undefined;
  apiKey: string | undefined;
  yolo: boolean;
  plan: boolean;
  resume: string | true | undefined;
  continueSession: boolean;
  list: boolean;
  print: boolean;
  verbose: boolean;
  reasoning: boolean;
  reasoningEffort: ReasoningEffort | undefined;
  help: boolean;
  version: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    prompt: undefined,
    model: undefined,
    baseUrl: undefined,
    apiKey: undefined,
    yolo: false,
    plan: true,
    resume: undefined,
    continueSession: false,
    list: false,
    print: false,
    verbose: false,
    reasoning: false,
    reasoningEffort: undefined,
    help: false,
    version: false,
  };
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "-h":
      case "--help":
        args.help = true;
        break;
      case "-v":
      case "--version":
        args.version = true;
        break;
      case "-m":
      case "--model":
        args.model = argv[++i];
        if (!args.model) throw new Error(`${arg} needs a value.`);
        break;
      case "--base-url":
        args.baseUrl = argv[++i];
        if (!args.baseUrl) throw new Error(`${arg} needs a value.`);
        break;
      case "--api-key":
        args.apiKey = argv[++i];
        if (!args.apiKey) throw new Error(`${arg} needs a value.`);
        break;
      case "-y":
      case "--yolo":
        args.yolo = true;
        break;
      case "--plan":
        args.plan = true;
        break;
      case "--build":
        args.plan = false;
        break;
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
      case "--list":
        args.list = true;
        break;
      case "-p":
      case "--print":
        args.print = true;
        break;
      case "--verbose":
        args.verbose = true;
        break;
      case "--reasoning":
        args.reasoning = true;
        break;
      case "--reasoning-effort":
      case "--think": {
        const value = argv[++i];
        if (!value) throw new Error(`${arg} needs a value.`);
        const effort = parseReasoningEffort(value);
        if (!effort) {
          throw new Error(
            `Invalid reasoning effort "${value}". Use ${REASONING_EFFORTS.join(", ")} (or off).`,
          );
        }
        args.reasoningEffort = effort;
        break;
      }
      case "--":
        positional.push(...argv.slice(i + 1));
        i = argv.length;
        break;
      default:
        if (arg.startsWith("-") && arg !== "-") {
          throw new Error(`Unknown option: ${arg}`);
        }
        positional.push(arg);
        break;
    }
  }

  if (positional.length > 0) args.prompt = positional.join(" ");
  return args;
}

function helpText(): string {
  return `${style.bold("justcode")} ${VERSION} — a terminal coding assistant

${style.bold("Usage")}
  justcode                       start an interactive session
  justcode "fix the tests"       run one request and exit
  justcode -p "explain src"      print mode (stdout only)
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
      --list            list saved sessions
  -h, --help            show this help
  -v, --version         show the version

${style.bold("Slash commands")}  /help /clear /compact /model /models /sessions
                     /resume /plan /mode /commands /cost /audit /init /tools
                     /checkpoints /checkpoint /rewind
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

  onToolStart(name: string, summary: string): void {
    this.spinner.stop();
    this.finishText();
    if (this.printMode) {
      process.stderr.write(style.dim(`● ${name} ${summary}\n`));
    } else {
      toolHeader(name, summary);
    }
  }

  onToolEnd(name: string, output: string, durationMs: number, isError: boolean): void {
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
    const cost =
      usage.cost === undefined ? "cost unknown" : `$${usage.cost.toFixed(4)}`;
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

function applyArgsToConfig(config: Config, args: Args): void {
  if (args.model) config.model = args.model;
  if (args.baseUrl) config.baseUrl = args.baseUrl.replace(/\/+$/, "");
  if (args.apiKey) config.apiKey = args.apiKey;
  if (args.yolo) config.yolo = true;
  if (args.reasoning) config.showReasoning = true;
  if (args.reasoningEffort !== undefined) config.reasoningEffort = args.reasoningEffort;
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

async function runInit(
  provider: Provider,
  session: Session,
  config: Config,
  ui: TerminalUI,
): Promise<void> {
  const target = await generateInstructions(provider, session, config, (text) => ui.onStatus(text));
  ui.onStatus("");
  success(`Created ${path.relative(session.cwd, target) || "JUSTCODE.md"}.`);
}

async function main(): Promise<void> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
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

  const cwd = process.cwd();
  let config: Config;
  try {
    config = loadConfig(cwd);
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
  applyArgsToConfig(config, args);
  applyOpenRouterKey(config, { cwd });

  const provider = createProvider(config);
  const pricingResolver = new PricingResolver(config, provider);
  void pricingResolver.load();
  const tools: Tool[] = createTools();
  const permissions = new PermissionManager(config, args.plan);
  const customCommands = discoverCommands(cwd);
  const interactive = process.stdin.isTTY && args.prompt === undefined && !args.print;
  const cleanStdout = args.print || !process.stdout.isTTY;
  const canPrompt = process.stdin.isTTY === true && !args.print;

  let session: Session;
  try {
    if (args.resume === true) {
      const latest = Session.latest(cwd);
      if (!latest) {
        warn("No session to continue in this directory; starting a new one.");
        session = Session.create(cwd, config.model);
      } else {
        session = latest;
      }
    } else if (typeof args.resume === "string") {
      session = Session.load(args.resume);
    } else {
      session = Session.create(cwd, config.model);
    }
  } catch (err) {
    error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  if (args.model) {
    session.model = config.model;
  } else if (session.model !== config.model) {
    config.model = session.model;
  }
  provider.setModel(config.model);

  const audit = new AuditLog(session.id, { enabled: auditEnabled() });
  let checkpoints = new CheckpointManager(session);
  const ui = new TerminalUI(config, cleanStdout, args.verbose);
  let agent = new Agent({
    provider,
    tools,
    permissions,
    session,
    config,
    ui,
    audit,
    checkpoints,
    pricing: pricingResolver.cached(config.model),
  });

  const onClose = () => {
    try {
      session.save();
    } catch {
      // ignore
    }
  };
  process.on("exit", onClose);

  if (!interactive) {
    // In a one-shot terminal run we still want permission prompts.
    let oneShotRl: ReadlineInterface | undefined;
    let oneShotReader: LineReader | undefined;
    if (canPrompt) {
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
        error('No prompt provided. Try: justcode "explain this repository"');
        process.exit(2);
      }
      prompt = (await readStdin()).trim();
    }
    if (!prompt) {
      error('No prompt provided. Try: justcode "explain this repository"');
      process.exit(2);
    }

    if (prompt.startsWith("/")) {
      const [name, ...rest] = prompt.trim().split(/\s+/);
      const command = findCommand(customCommands, name);
      if (command) {
        prompt = expandCommand(command, rest.join(" "));
        commandModel = command.model;
      }
    }
    prompt = expandMentions(prompt, cwd);

    const controller = new AbortController();
    const onSignal = () => controller.abort();
    process.on("SIGINT", onSignal);
    oneShotRl?.on("SIGINT", onSignal);

    try {
      if (commandModel) agent.setModel(commandModel);
      await agent.run(prompt, controller.signal);
      ui.idle();
    } catch (err) {
      ui.idle();
      if (isAbortError(err)) {
        warn("Cancelled.");
        process.exit(130);
      }
      error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    } finally {
      process.removeListener("SIGINT", onSignal);
      oneShotRl?.removeListener("SIGINT", onSignal);
      session.save();
      oneShotReader?.close();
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
      `${style.dim("·")}  ${style.bold(config.model)}  ${style.dim("·")}  ${style.gray(cwd)}\n` +
      `${style.dim(`endpoint: ${config.baseUrl}${config.apiKey ? " · api key set" : ""}`)}\n` +
      `${style.dim("Type /help for commands. Ctrl+C cancels; twice to exit.")}\n\n`,
  );

  let busy = false;
  let controller: AbortController | undefined;
  let lastSigint = 0;

  const sigint = () => {
    const now = Date.now();
    if (busy && controller) {
      controller.abort();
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

  const rebuildAgent = () => {
    agent = new Agent({
      provider,
      tools,
      permissions,
      session,
      config,
      ui,
      audit,
      checkpoints,
      pricing: pricingResolver.cached(config.model),
    });
  };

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

  const handleCommand = async (input: string): Promise<boolean> => {
    const [command, ...rest] = input.trim().split(/\s+/);
    const value = rest.join(" ").trim();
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
        session.reset();
        audit.event("session", { action: "clear" });
        resetTodos();
        checkpoints.setSession(session);
        success("Conversation cleared.");
        return true;
      case "/compact": {
        ui.onStatus("Compacting conversation…");
        try {
          const compacted = await session.compact(provider, config);
          ui.onStatus("");
          if (compacted) {
            success(`Compacted. Estimated context is now ~${session.estimatedTokens().toLocaleString()} tokens.`);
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
          agent.setModel(value);
          agent.setPricing(pricingResolver.cached(config.model));
          void pricingResolver.load().then(async () => {
            try {
              const models = await provider.listModels();
              const active = models.find((model) => model.id === config.model);
              if (active?.context && active.context > 0) {
                config.contextWindow = Math.floor(active.context);
              }
            } catch {
              // Context length is optional; keep the configured value.
            }
            agent.setPricing(pricingResolver.cached(config.model));
          });
          success(`Model set to ${value}.`);
        } else {
          info(`Current model: ${config.model}`);
          info("Change with /model <id>. List available models with /models.");
        }
        return true;
      case "/models": {
        ui.onStatus("Loading models…");
        try {
          const models = await provider.listModels();
          pricingResolver.setModels(models);
          const active = models.find((model) => model.id === config.model);
          if (active?.context && active.context > 0) {
            config.contextWindow = Math.floor(active.context);
          }
          ui.onStatus("");
          const format = (model: { id: string; name?: string; context?: number }) =>
            `  ${model.id === config.model ? style.green("*") : " "} ${style.bold(model.id)}` +
            (model.context ? style.dim(`  ${Math.round(model.context / 1000)}k context`) : "");
          const free = models.filter((model) => model.id.includes("free"));
          const paid = models.filter((model) => !model.id.includes("free"));
          process.stdout.write(style.bold("Free models") + "\n" + free.map(format).join("\n") + "\n");
          process.stdout.write(style.bold("\nOther models") + "\n" + paid.slice(0, 30).map(format).join("\n") + "\n");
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
          session = Session.load(value);
          audit.setSession(session.id);
          audit.event("session", { action: "load", id: session.id });
          config.model = session.model;
          provider.setModel(config.model);
          resetTodos();
          checkpoints = new CheckpointManager(session);
          rebuildAgent();
          success(`Resumed ${session.id} — ${session.title || "(untitled)"}`);
        } catch (err) {
          error(err instanceof Error ? err.message : String(err));
        }
        return true;
      }
      case "/plan":
        permissions.setPlanMode(!permissions.isPlanMode());
        audit.event("mode", {
          action: "plan",
          plan: permissions.isPlanMode(),
          mode: permissions.mode(),
        });
        success(
          permissions.isPlanMode()
            ? "Plan mode on (read-only)."
            : "Build mode on: writes and commands ask first.",
        );
        return true;
      case "/mode": {
        if (!value) {
          info(`Permission mode: ${permissions.mode()}.`);
          info("Set with /mode plan|build.");
          return true;
        }
        if (!permissions.setMode(value)) {
          warn(`Unknown mode "${value}". Use plan or build.`);
          return true;
        }
        audit.event("mode", {
          action: "set",
          plan: permissions.isPlanMode(),
          mode: permissions.mode(),
        });
        success(
          permissions.isPlanMode()
            ? "Plan mode on (read-only)."
            : "Build mode on: writes and commands ask first.",
        );
        return true;
      }
      case "/commands": {
        if (customCommands.length === 0) {
          info("No custom commands found.");
          info("Add Markdown files under ~/.config/justcode/commands/ or ./.justcode/commands/.");
          return true;
        }
        for (const item of customCommands) {
          process.stdout.write(
            `  ${style.bold(`/${item.name}`).padEnd(28)} ${style.dim(item.source)}  ${style.gray(item.description)}\n`,
          );
        }
        return true;
      }
      case "/yolo":
        config.yolo = !config.yolo;
        audit.event("mode", { action: "yolo", yolo: config.yolo });
        warn(config.yolo ? "Auto-approve on. Tools run without prompts." : "Auto-approve off.");
        return true;
      case "/verbose":
        ui.verbose = !ui.verbose;
        success(ui.verbose ? "Full tool output on." : "Tool output shortened.");
        return true;
      case "/reasoning":
        config.showReasoning = !config.showReasoning;
        success(config.showReasoning ? "Reasoning stream on." : "Reasoning stream off.");
        return true;
      case "/think":
      case "/effort": {
        if (!value) {
          info(`Reasoning effort: ${config.reasoningEffort ?? "model default"}.`);
          info(`Set with /think <${REASONING_EFFORTS.join("|")}> (or off).`);
          return true;
        }
        const normalized = value.toLowerCase();
        if (normalized === "auto" || normalized === "default") {
          config.reasoningEffort = undefined;
          provider.setReasoningEffort(undefined);
          success("Reasoning effort reset to the model default.");
          return true;
        }
        const effort = parseReasoningEffort(normalized);
        if (!effort) {
          warn(`Unknown effort "${value}". Use ${REASONING_EFFORTS.join(", ")} or off.`);
          return true;
        }
        config.reasoningEffort = effort;
        provider.setReasoningEffort(effort);
        success(
          effort === "none"
            ? "Thinking off for this session."
            : `Reasoning effort set to ${effort}.`,
        );
        return true;
      }
      case "/cost": {
        const cost = estimateCostWithPricing(
          pricingResolver.cached(config.model),
          session.inputTokens,
          session.outputTokens,
        );
        process.stdout.write(
          `${style.bold("Session")} ${session.id}\n` +
            `  messages: ${session.messages.length}  ·  estimated context: ~${session.estimatedTokens().toLocaleString()} tokens\n` +
            `  tokens reported: ${session.inputTokens.toLocaleString()} in / ${session.outputTokens.toLocaleString()} out\n` +
            `  estimated cost: ${cost === undefined ? "unknown (no pricing configured or advertised)" : `$${cost.toFixed(4)}`}\n`,
        );
        const turns = session.recentTurns(10);
        if (turns.length > 0) {
          process.stdout.write(style.bold("Recent turns") + "\n");
          for (const turn of turns) {
            const turnCost =
              turn.cost === undefined ? "unknown" : `$${turn.cost.toFixed(4)}`;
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
        const events = audit.tail(limit);
        if (events.length === 0) {
          info("No audit entries yet for this session.");
        } else {
          for (const event of events) {
            process.stdout.write(`  ${formatAuditEvent(event)}\n`);
          }
        }
        info(`Audit log: ${audit.path}`);
        return true;
      }
      case "/checkpoints": {
        const requested = Number.parseInt(value, 10);
        const limit = Number.isFinite(requested)
          ? Math.max(1, Math.min(100, requested))
          : 20;
        const list = checkpoints.history(limit);
        if (list.length === 0) {
          info("No checkpoints yet. They are created automatically each turn.");
        } else {
          for (const checkpoint of list) {
            process.stdout.write(`  ${formatCheckpoint(checkpoint)}\n`);
          }
        }
        return true;
      }
      case "/checkpoint": {
        const checkpoint = checkpoints.manual(value.slice(0, 120));
        success(`Created checkpoint #${checkpoint.id}.`);
        return true;
      }
      case "/rewind": {
        const id = Number.parseInt(value, 10);
        if (!Number.isFinite(id) || id <= 0) {
          info("Usage: /rewind <checkpoint-id>  (see /checkpoints)");
          return true;
        }
        try {
          const result = checkpoints.rewind(id);
          if (result.partial) {
            warn("This checkpoint was partial; some changes may remain.");
          }
          for (const warning of result.warnings) warn(warning);
          success(formatRewind(result));
          if (result.restoredFiles.length > 0) {
            info(`Restored: ${result.restoredFiles.join(", ")}`);
          }
          if (result.removedFiles.length > 0) {
            info(`Removed: ${result.removedFiles.join(", ")}`);
          }
        } catch (err) {
          error(err instanceof Error ? err.message : String(err));
        }
        return true;
      }
      case "/tools":
        for (const tool of tools) {
          const mode = config.yolo
            ? "allow"
            : permissions.decide(tool.name, tool.readOnly, tool.planSafe === true);
          process.stdout.write(
            `  ${style.bold(tool.name.padEnd(10))} ${style.dim(mode.padEnd(6))} ${style.gray(tool.description.split(".")[0])}\n`,
          );
        }
        return true;
      case "/connection":
        process.stdout.write(
          `  endpoint: ${config.baseUrl}\n` +
            `  model: ${config.model}\n` +
            `  api key: ${config.apiKey ? "set" : "not set"}\n`,
        );
        return true;
      case "/init":
        try {
          await runInit(provider, session, config, ui);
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

  const runTurn = async (text: string, modelOverride?: string): Promise<void> => {
    const previousModel = config.model;
    const previousPricing = pricingResolver.cached(previousModel);
    if (modelOverride) agent.setModel(modelOverride);
    agent.setPricing(pricingResolver.cached(config.model));
    busy = true;
    controller = new AbortController();
    ui.onStatus("Thinking…");
    try {
      await agent.run(expandMentions(text, cwd), controller.signal);
      ui.idle();
    } catch (err) {
      ui.idle();
      if (isAbortError(err)) {
        warn("Cancelled.");
      } else {
        error(err instanceof Error ? err.message : String(err));
      }
    } finally {
      busy = false;
      controller = undefined;
      if (modelOverride) {
        agent.setModel(previousModel);
        agent.setPricing(previousPricing);
      }
      session.save();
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
        if (permissions.isPlanMode()) {
          warn("Plan mode is read-only. Switch modes to run shell commands.");
          continue;
        }
        if (permissions.decide("bash", false) === "deny") {
          warn('Permission for "bash" is set to deny.');
          continue;
        }
        info(`$ ${command}`);
        try {
          const output = await bashTool.execute({ command }, { cwd, config });
          process.stdout.write(`${output}\n`);
        } catch (err) {
          error(err instanceof Error ? err.message : String(err));
        }
        continue;
      }

      if (trimmed.startsWith("/")) {
        const [name, ...rest] = trimmed.split(/\s+/);
        const custom = findCommand(customCommands, name);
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
    session.save();
  }
}

main().catch((err) => {
  if (isAbortError(err)) {
    process.exit(130);
  }
  error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
