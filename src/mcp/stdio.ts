import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { McpServerConfig } from "../config.ts";
import { commandForSpawn, killProcessTree, resolveCommand } from "../process.ts";
import type { McpTransport } from "./types.ts";

const DEFAULT_TIMEOUT = 60_000;

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/** Newline-delimited JSON-RPC over a child process's stdin/stdout. */
export class StdioMcpTransport implements McpTransport {
  private child: ChildProcess;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;

  constructor(config: McpServerConfig) {
    if (!config.command) throw new Error("MCP stdio server needs a command.");
    const env = { ...process.env, ...(config.env ?? {}) };
    const binary = resolveCommand(config.command, { env }) ?? config.command;
    const launch = commandForSpawn(binary, config.args ?? [], { env });
    this.child = spawn(launch.command, launch.args, {
      cwd: config.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
    });
    this.child.on("error", (error) => this.fail(error));
    this.child.on("exit", () => this.fail(new Error("MCP server exited.")));

    const lines = createInterface({ input: this.child.stdout! });
    lines.on("line", (line) => this.handleLine(line));
    // Keep stderr drained so a chatty server cannot block on a full pipe.
    this.child.stderr?.resume();
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      message = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      const error = message.error as { message?: string; code?: number };
      pending.reject(
        new Error(
          `MCP error${error.code !== undefined ? ` ${error.code}` : ""}: ${error.message ?? "unknown error"}`,
        ),
      );
    } else {
      pending.resolve(message.result);
    }
  }

  request(
    method: string,
    params: Record<string, unknown> | undefined,
    signal?: AbortSignal,
    timeoutMs = DEFAULT_TIMEOUT,
  ): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("MCP server is closed."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve,
        reject,
        timer,
      });
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} });
      this.child.stdin?.write(`${payload}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): Promise<void> {
    if (this.closed) return Promise.resolve();
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params: params ?? {} });
    this.child.stdin?.write(`${payload}\n`);
    return Promise.resolve();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.fail(new Error("MCP server was closed."));
    killProcessTree(this.child);
  }

  private fail(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
