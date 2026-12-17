import {
  REASONING_EFFORTS,
  parseReasoningEffort,
} from "./config.ts";
import type { Config, ReasoningEffort } from "./config.ts";

export type OutputFormat = "text" | "json" | "stream-json";

export interface CommonArgs {
  cwd: string;
  prompt: string | undefined;
  model: string | undefined;
  baseUrl: string | undefined;
  apiKey: string | undefined;
  profile: string | undefined;
  yolo: boolean;
  plan: boolean;
  auto: boolean;
  /** Approval mode explicitly selected by a command-line flag. */
  mode?: "plan" | "build" | "auto";
  worktree: string | undefined;
  acp: boolean;
  inline: boolean;
  resume: string | true | undefined;
  continueSession: boolean;
  list: boolean;
  print: boolean;
  verbose: boolean;
  reasoning: boolean;
  reasoningEffort: ReasoningEffort | undefined;
  outputFormat: OutputFormat;
  help: boolean;
  version: boolean;
}

export interface ParseOptions {
  /** The RPC backend accepts --cwd and ignores unknown options. */
  allowCwd?: boolean;
  /** Whether positional words become the one-shot prompt. */
  allowPrompt?: boolean;
  /** cli.ts is strict; rpc.ts historically ignored unknown flags. */
  strictUnknown?: boolean;
  defaultPrint?: boolean;
}

function isOutputFormat(value: string): value is OutputFormat {
  return value === "text" || value === "json" || value === "stream-json";
}

export function createArgs(cwd = process.cwd()): CommonArgs {
  return {
    cwd,
    prompt: undefined,
    model: undefined,
    baseUrl: undefined,
    apiKey: undefined,
    profile: undefined,
    yolo: false,
    plan: true,
    auto: false,
    worktree: undefined,
    acp: false,
    inline: false,
    resume: undefined,
    continueSession: false,
    list: false,
    print: false,
    verbose: false,
    reasoning: false,
    reasoningEffort: undefined,
    outputFormat: "text",
    help: false,
    version: false,
  };
}

/** Parse options shared by the terminal CLI and the JSON-RPC backend. */
export function parseArgs(argv: string[], options: ParseOptions = {}): CommonArgs {
  const args = createArgs();
  const positional: string[] = [];
  const strict = options.strictUnknown !== false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--cwd": {
        if (options.allowCwd) {
          const value = argv[++i];
          if (!value) throw new Error(`${arg} needs a value.`);
          args.cwd = value;
        } else if (!strict) {
          i++;
        } else {
          throw new Error(`Unknown option: ${arg}`);
        }
        break;
      }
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
      case "--profile":
      case "-P":
        args.profile = argv[++i];
        if (!args.profile) throw new Error(`${arg} needs a value.`);
        break;
      case "-y":
      case "--yolo":
        args.yolo = true;
        break;
      case "--plan":
        args.plan = true;
        args.mode = "plan";
        break;
      case "--build":
        args.plan = false;
        args.mode = "build";
        break;
      case "--auto":
      case "--auto-approve":
        args.auto = true;
        args.plan = false;
        args.mode = "auto";
        break;
      case "--worktree":
        args.worktree = argv[++i];
        if (!args.worktree) throw new Error(`${arg} needs a value.`);
        break;
      case "--acp":
        args.acp = true;
        break;
      case "--inline":
        args.inline = true;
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
      case "--output-format": {
        const value = argv[++i];
        if (!value) throw new Error(`${arg} needs a value.`);
        if (!isOutputFormat(value)) {
          throw new Error(
            `Invalid output format "${value}". Use text, json, or stream-json.`,
          );
        }
        args.outputFormat = value;
        break;
      }
      case "--":
        if (options.allowPrompt !== false) positional.push(...argv.slice(i + 1));
        i = argv.length;
        break;
      default:
        if (arg.startsWith("-") && arg !== "-") {
          if (strict) throw new Error(`Unknown option: ${arg}`);
          break;
        }
        if (options.allowPrompt !== false) positional.push(arg);
        break;
    }
  }

  if (options.allowPrompt !== false && positional.length > 0) {
    args.prompt = positional.join(" ");
  }
  if (args.print && args.outputFormat === "text") {
    // Print mode is still text by default; --output-format chooses a machine format.
  }
  if (options.defaultPrint) args.print = true;
  return args;
}

export function parseCliArgs(argv: string[]): CommonArgs {
  return parseArgs(argv, {
    allowCwd: false,
    allowPrompt: true,
    strictUnknown: true,
  });
}

export function parseRpcArgs(argv: string[]): CommonArgs {
  return parseArgs(argv, {
    allowCwd: true,
    allowPrompt: false,
    strictUnknown: false,
  });
}

/** Apply command-line overrides to a loaded config. */
export function applyArgsToConfig(config: Config, args: CommonArgs): void {
  if (args.model) config.model = args.model;
  if (args.baseUrl) config.baseUrl = args.baseUrl.replace(/\/+$/, "");
  if (args.apiKey) config.apiKey = args.apiKey;
  if (args.yolo) config.yolo = true;
  if (args.reasoning) config.showReasoning = true;
  if (args.reasoningEffort !== undefined) config.reasoningEffort = args.reasoningEffort;
  if (args.mode) config.mode = args.mode;
}
