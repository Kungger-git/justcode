import { spawn } from "node:child_process";
import path from "node:path";
import type { PostEditCheckConfig } from "./config.ts";
import { selectShell } from "./tools/bash.ts";

export interface CheckResult {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  durationMs: number;
}

export interface CheckRun {
  results: CheckResult[];
  failed: boolean;
  text: string;
}

const MAX_OUTPUT = 12_000;

/** Convert a small glob subset (**, *, ?, [abc]) to a regular expression. */
export function globToRegExp(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, "/").replace(/^\.\//, "");
  let source = "";
  for (let index = 0; index < normalized.length; index++) {
    const character = normalized[index];
    if (character === "*") {
      if (normalized[index + 1] === "*") {
        const slash = normalized[index + 2] === "/";
        source += slash ? "(?:.*/)?" : ".*";
        index += slash ? 2 : 1;
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (character === "?") {
      source += "[^/]";
      continue;
    }
    if (character === "[") {
      const end = normalized.indexOf("]", index + 1);
      if (end !== -1) {
        source += `[${normalized.slice(index + 1, end)}]`;
        index = end;
        continue;
      }
    }
    source += character.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "i");
}

export function matchesGlob(file: string, glob: string): boolean {
  const normalized = file.replace(/\\/g, "/").replace(/^\.\//, "");
  return globToRegExp(glob).test(normalized);
}

/** Extract the workspace-relative files a mutating tool changed. */
export function changedFiles(toolName: string, args: Record<string, unknown>): string[] {
  if (toolName === "write" || toolName === "edit" || toolName === "multiedit") {
    return typeof args.path === "string" ? [args.path] : [];
  }
  if (toolName === "apply_patch") {
    const patch = typeof args.patch === "string" ? args.patch : "";
    return [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) =>
      match[1].trim(),
    );
  }
  return [];
}

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT) return text;
  return `${text.slice(0, MAX_OUTPUT)}\n… check output truncated (${text.length} characters).`;
}

function runOne(
  check: PostEditCheckConfig,
  cwd: string,
  signal?: AbortSignal,
): Promise<CheckResult> {
  const started = Date.now();
  const timeoutMs = Math.min(600_000, Math.max(1_000, check.timeoutMs ?? 120_000));
  return new Promise<CheckResult>((resolve) => {
    const shell = selectShell();
    const child = spawn(shell.command, [...shell.args, check.command], {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    let output = "";
    let timedOut = false;
    const append = (chunk: string) => {
      if (output.length < MAX_OUTPUT * 2) output += chunk;
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    const kill = () => {
      if (child.pid === undefined) return;
      try {
        if (process.platform === "win32") child.kill();
        else process.kill(-child.pid, "SIGTERM");
      } catch {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    timer.unref?.();
    const onAbort = () => kill();
    signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (code: number | null) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({
        name: check.name,
        command: check.command,
        ok: !timedOut && code === 0,
        exitCode: code,
        timedOut,
        output: truncate(output.trim()),
        durationMs: Date.now() - started,
      });
    };
    child.on("error", (error) => {
      output += `${error.message}\n`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

/** Runs configured build/test commands after successful file edits. */
export class PostEditChecks {
  private checks: PostEditCheckConfig[];

  constructor(checks: PostEditCheckConfig[]) {
    this.checks = checks.filter((check) => check.command.trim().length > 0);
  }

  get enabled(): boolean {
    return this.checks.length > 0;
  }

  async run(
    files: string[],
    options: { cwd: string; signal?: AbortSignal },
  ): Promise<CheckRun | undefined> {
    if (!this.enabled || files.length === 0) return undefined;
    const normalized = files.map((file) =>
      path.relative(options.cwd, path.resolve(options.cwd, file)).replace(/\\/g, "/"),
    );
    const matching = this.checks.filter((check) => {
      if (!check.globs || check.globs.length === 0) return true;
      return normalized.some((file) =>
        check.globs!.some((glob) => matchesGlob(file, glob)),
      );
    });
    if (matching.length === 0) return undefined;

    const results: CheckResult[] = [];
    for (const check of matching) {
      const result = await runOne(check, options.cwd, options.signal);
      results.push(result);
      if (!result.ok && check.failOnError) break;
    }
    const failed = results.some((result) => !result.ok);
    const lines = results.map((result) => {
      const status = result.ok
        ? "passed"
        : result.timedOut
          ? `timed out after ${result.durationMs}ms`
          : `failed (exit ${result.exitCode ?? "unknown"})`;
      return `${result.name}: ${status}\n${result.output}`.trimEnd();
    });
    return {
      results,
      failed,
      text: `Post-edit checks\n${lines.join("\n\n")}`,
    };
  }
}
