import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { checkInstallCommand } from "../package-check.ts";
import { commandCandidates, platformPath } from "../process.ts";
import { sandboxForShell, takeSandboxNotice } from "../sandbox.ts";
import { numberArg, boolArg, stringArg } from "./types.ts";
import type { Tool } from "./types.ts";

const MAX_CAPTURE = 512 * 1024;
const MAX_OUTPUT = 48 * 1024;
const DEFAULT_TIMEOUT = 120_000;
const MAX_TIMEOUT = 600_000;

export interface ShellSpec {
  command: string;
  args: string[];
  powershell: boolean;
}

function shellExists(
  command: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): boolean {
  return commandCandidates(command, { platform, env }).some((candidate) =>
    existsSync(candidate),
  );
}

/** The bash.exe bundled with Windows is WSL and cannot run normal commands. */
function isWslBash(command: string): boolean {
  return /[\\/]system32[\\/]bash\.exe$/i.test(command);
}

function gitBashCandidates(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  exists: (candidate: string) => boolean,
): string[] {
  if (platform !== "win32") return [];
  const paths = platformPath(platform);
  const roots = [
    env.ProgramFiles,
    env.ProgramW6432,
    env["ProgramFiles(x86)"],
    env.LOCALAPPDATA ? paths.join(env.LOCALAPPDATA, "Programs") : undefined,
    "C:\\Program Files",
    "C:\\Program Files (x86)",
  ].filter((root): root is string => Boolean(root));

  const candidates = roots.flatMap((root) => [
    paths.join(root, "Git", "bin", "bash.exe"),
    paths.join(root, "Git", "usr", "bin", "bash.exe"),
  ]);

  // If git is already on PATH, its install root usually contains bash too.
  const git = commandCandidates("git", { platform, env }).find(exists);
  if (git) {
    const directory = paths.dirname(git);
    const root = paths.basename(directory).toLowerCase() === "cmd"
      ? paths.dirname(directory)
      : directory;
    candidates.push(
      paths.join(root, "bin", "bash.exe"),
      paths.join(root, "usr", "bin", "bash.exe"),
    );
  }

  return [...new Set(candidates)];
}

function resolveShellCandidate(
  candidate: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  exists: (candidate: string) => boolean,
): { command: string; actual: string } | undefined {
  const paths = platformPath(platform);
  const actual = commandCandidates(candidate, { platform, env }).find(exists);
  if (exists(candidate)) return { command: candidate, actual: actual ?? candidate };
  if (!actual) return undefined;
  return { command: actual, actual };
}

/**
 * Pick a shell in a predictable order: $SHELL, Git Bash, bash, then PowerShell
 * on Windows (or /bin/sh elsewhere). WSL's System32 bash.exe is skipped. Tests
 * can inject `exists`.
 */
export function selectShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (candidate: string) => boolean = (candidate) =>
    shellExists(candidate, platform, env),
): ShellSpec {
  const candidates: string[] = [];
  const configured = env.SHELL?.trim();
  if (configured) candidates.push(configured);
  if (platform === "win32") candidates.push(...gitBashCandidates(platform, env, exists));
  candidates.push("bash");
  if (platform === "win32") candidates.push("powershell", "pwsh");
  else candidates.push("/bin/sh");

  for (const candidate of candidates) {
    const resolved = resolveShellCandidate(candidate, platform, env, exists);
    if (!resolved) continue;
    if (platform === "win32" && isWslBash(resolved.actual)) continue;
    const name = platformPath(platform).basename(resolved.command).toLowerCase();
    if (
      name === "powershell" ||
      name === "powershell.exe" ||
      name === "pwsh" ||
      name === "pwsh.exe"
    ) {
      return {
        command: resolved.command,
        args: ["-NoProfile", "-Command"],
        powershell: true,
      };
    }
    return { command: resolved.command, args: ["-c"], powershell: false };
  }

  return platform === "win32"
    ? { command: "powershell", args: ["-NoProfile", "-Command"], powershell: true }
    : { command: "/bin/sh", args: ["-c"], powershell: false };
}

/** Keep the beginning and end of oversized command output. */
export function truncateMiddle(text: string, limit = MAX_OUTPUT): string {
  if (text.length <= limit) return text;
  const marker = `\n… output truncated (${text.length} characters) …\n`;
  if (limit <= marker.length) return text.slice(0, limit);
  const room = limit - marker.length;
  const head = Math.ceil(room / 2);
  const tail = Math.floor(room / 2);
  return `${text.slice(0, head)}${marker}${text.slice(-tail)}`;
}

class Capture {
  private head = "";
  private tail = "";
  private total = 0;
  private readonly limit: number;

  constructor(limit = MAX_CAPTURE) {
    this.limit = limit;
  }

  append(chunk: string): void {
    this.total += chunk.length;
    const half = Math.floor(this.limit / 2);
    if (this.head.length < half) {
      const room = half - this.head.length;
      this.head += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }
    if (chunk.length === 0) return;
    this.tail += chunk;
    if (this.tail.length > half) this.tail = this.tail.slice(-half);
  }

  toString(): string {
    if (this.total <= this.head.length + this.tail.length) {
      return `${this.head}${this.tail}`;
    }
    return `${this.head}\n… output truncated …\n${this.tail}`;
  }
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
}

export { stripAnsi };

export const bashTool: Tool = {
  name: "bash",
  description:
    "Run a shell command in the working directory and return its combined output. " +
    "Use it for builds, tests, git, and file inspection. Commands have a timeout (default 120s). " +
    "Set run_in_background for long running servers, then use bash_output and bash_kill. " +
    "Avoid interactive commands. Prefer dedicated tools for reading, searching, and editing files.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to run" },
      timeout: { type: "number", description: "Timeout in milliseconds (default 120000, max 600000)" },
      description: { type: "string", description: "Short description of what the command does" },
      run_in_background: {
        type: "boolean",
        description: "Start the command without waiting and return a job id",
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
  summarize(args) {
    const description = typeof args.description === "string" ? args.description : "";
    return description || String(args.command ?? "");
  },
  async execute(args, ctx) {
    if (ctx.signal?.aborted) {
      throw new DOMException("Command aborted", "AbortError");
    }

    const command = stringArg(args, "command");
    const packageCheck = await checkInstallCommand(command, ctx.config, {
      signal: ctx.signal,
    });
    if (packageCheck.blocked) {
      throw new Error(packageCheck.text);
    }
    if (packageCheck.warning) ctx.services?.onNotice?.(packageCheck.warning);
    const timeout = Math.min(MAX_TIMEOUT, Math.max(1000, Math.floor(numberArg(args, "timeout", DEFAULT_TIMEOUT))));
    const baseShell = selectShell();
    const sandboxed = sandboxForShell(ctx.cwd, command, ctx.config.sandbox, baseShell);
    const notice = takeSandboxNotice(sandboxed.notice);
    if (notice) ctx.services?.onNotice?.(notice);
    if (boolArg(args, "run_in_background", false)) {
      const jobs = ctx.services?.jobs;
      if (!jobs) throw new Error("Background jobs are not available in this context.");
      const job = jobs.start(command, {
        cwd: ctx.cwd,
        timeoutMs: timeout,
        shell: { command: sandboxed.command, args: sandboxed.args },
      });
      return `Started background job ${job.id}.\nUse bash_output to read it and bash_kill to stop it. /ps lists jobs.`;
    }

    return await new Promise<string>((resolve, reject) => {
      const child = spawn(sandboxed.command, sandboxed.args, {
        cwd: ctx.cwd,
        env: process.env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const stdout = new Capture();
      const stderr = new Capture();
      let timedOut = false;
      let aborted = false;

      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => stdout.append(chunk));
      child.stderr?.on("data", (chunk: string) => stderr.append(chunk));

      const killGroup = () => {
        if (child.pid === undefined) return;
        if (process.platform === "win32") {
          try {
            const killer = spawn(
              "taskkill",
              ["/PID", String(child.pid), "/T", "/F"],
              { stdio: "ignore", windowsHide: true },
            );
            killer.on("error", () => {
              try {
                child.kill();
              } catch {
                // Already gone.
              }
            });
          } catch {
            try {
              child.kill();
            } catch {
              // Already gone.
            }
          }
          return;
        }
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            // Already gone.
          }
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killGroup();
      }, timeout);

      const onAbort = () => {
        aborted = true;
        killGroup();
      };
      ctx.signal?.addEventListener("abort", onAbort, { once: true });

      const cleanup = () => {
        clearTimeout(timer);
        ctx.signal?.removeEventListener("abort", onAbort);
      };

      child.on("error", (error) => {
        cleanup();
        reject(new Error(`Failed to run command: ${error.message}`));
      });

      child.on("close", (code, signal) => {
        cleanup();
        if (aborted) {
          reject(new DOMException("Command aborted", "AbortError"));
          return;
        }

        const sections: string[] = [];
        sections.push(`exit code: ${code ?? "unknown"}${signal ? ` (signal ${signal})` : ""}`);
        if (timedOut) sections.push(`timed out after ${timeout}ms`);
        const out = stripAnsi(stdout.toString()).trimEnd();
        const err = stripAnsi(stderr.toString()).trimEnd();
        if (out.length > 0) sections.push(out);
        if (err.length > 0) sections.push(`[stderr]\n${err}`);
        if (out.length === 0 && err.length === 0) sections.push("(no output)");

        resolve(truncateMiddle(sections.join("\n")));
      });
    });
  },
};
