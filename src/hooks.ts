import { spawn } from "node:child_process";
import type { HookConfig } from "./config.ts";
import { selectShell } from "./tools/bash.ts";

export type HookEvent =
  | "PreToolUse"
  | "PostToolUse"
  | "UserPromptSubmit"
  | "SessionStart"
  | "Stop"
  | "PreCompact";

export interface HookPayload {
  tool?: string;
  args?: Record<string, unknown>;
  result?: string;
  isError?: boolean;
  prompt?: string;
  cwd: string;
  sessionId?: string;
  messages?: number;
}

export interface HookOutcome {
  blocked: boolean;
  output: string;
  results: Array<{ command: string; exitCode: number | null; output: string; timedOut: boolean }>;
}

const MAX_OUTPUT = 16_000;

function matches(hook: HookConfig, event: HookEvent, tool: string | undefined): boolean {
  if (hook.event !== event) return false;
  if (!hook.matcher || hook.matcher.trim().length === 0) return true;
  if (!tool) return false;
  try {
    return new RegExp(hook.matcher).test(tool);
  } catch {
    return hook.matcher === tool;
  }
}

function runHook(
  hook: HookConfig,
  payload: HookPayload,
  signal?: AbortSignal,
): Promise<{ exitCode: number | null; output: string; timedOut: boolean }> {
  const timeoutMs = Math.min(300_000, Math.max(100, hook.timeoutMs ?? 30_000));
  const input = JSON.stringify(payload);
  return new Promise((resolve) => {
    const shell = selectShell();
    const child = spawn(shell.command, [...shell.args, hook.command], {
      cwd: payload.cwd,
      env: {
        ...process.env,
        JUSTCODE_HOOK: hook.event,
        JUSTCODE_TOOL: payload.tool ?? "",
        JUSTCODE_CWD: payload.cwd,
        JUSTCODE_SESSION_ID: payload.sessionId ?? "",
      },
      stdio: ["pipe", "pipe", "pipe"],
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
    child.stdin?.end(input);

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
      const text = output.trim();
      resolve({
        exitCode: code,
        output: text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… hook output truncated.` : text,
        timedOut,
      });
    };
    child.on("error", (error) => {
      output += `${error.message}\n`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

/**
 * Executes configured hooks. Exit code 2 blocks an action; any other non-zero
 * exit is advisory and only surfaced as a notice.
 */
export class HookRunner {
  private hooks: HookConfig[];

  constructor(hooks: HookConfig[]) {
    this.hooks = hooks;
  }

  get enabled(): boolean {
    return this.hooks.length > 0;
  }

  async run(event: HookEvent, payload: HookPayload, signal?: AbortSignal): Promise<HookOutcome> {
    const matching = this.hooks.filter((hook) => matches(hook, event, payload.tool));
    const results: HookOutcome["results"] = [];
    for (const hook of matching) {
      const result = await runHook(hook, payload, signal);
      results.push({ command: hook.command, ...result });
      if (result.timedOut) {
        return {
          blocked: false,
          output: `Hook timed out: ${hook.command}`,
          results,
        };
      }
      if (result.exitCode === 2) {
        return {
          blocked: true,
          output: result.output.length > 0 ? result.output : `Blocked by hook: ${hook.command}`,
          results,
        };
      }
    }
    const advisories = results.filter((result) => result.exitCode !== 0 && result.exitCode !== null);
    return {
      blocked: false,
      output: advisories
        .map(
          (result) =>
            `Hook failed (exit ${result.exitCode}): ${result.command}` +
            (result.output ? `\n${result.output}` : ""),
        )
        .join("\n"),
      results,
    };
  }
}
