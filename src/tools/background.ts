import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { killProcessTree, terminateProcess } from "../process.ts";
import { selectShell, stripAnsi } from "./bash.ts";

const MAX_CAPTURE = 512 * 1024;
const MAX_READ = 48 * 1024;

export type JobStatus = "running" | "done" | "failed" | "killed" | "timed_out";

export interface BackgroundJobSnapshot {
  id: string;
  command: string;
  cwd: string;
  status: JobStatus;
  exitCode: number | null;
  signal: string | null;
  startedAt: number;
  endedAt?: number;
  output: string;
  truncated: boolean;
}

interface JobState extends Omit<BackgroundJobSnapshot, "output" | "truncated"> {
  child: ChildProcess;
  chunks: string[];
  bytes: number;
  truncated: boolean;
  closed: boolean;
  timer?: ReturnType<typeof setTimeout>;
  waiters: Array<() => void>;
}

export interface StartJobOptions {
  cwd: string;
  timeoutMs?: number;
  /** Pre-wrapped shell invocation (used for sandboxing). */
  shell?: { command: string; args: string[] };
}

/**
 * Runs long-lived commands without blocking a turn. Output is captured in a
 * bounded buffer so a chatty server cannot grow the process without limit.
 */
export class BackgroundJobs {
  private jobs = new Map<string, JobState>();
  private sequence = 0;
  private disposed = false;

  start(command: string, options: StartJobOptions): BackgroundJobSnapshot {
    if (this.disposed) throw new Error("The background job manager is shutting down.");
    const id = `job_${++this.sequence}`;
    const shell = options.shell ?? selectShell();
    const args = options.shell ? shell.args : [...shell.args, command];
    const child = spawn(shell.command, args, {
      cwd: options.cwd,
      env: process.env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const state: JobState = {
      id,
      command,
      cwd: options.cwd,
      status: "running",
      exitCode: null,
      signal: null,
      startedAt: Date.now(),
      child,
      chunks: [],
      bytes: 0,
      truncated: false,
      closed: false,
      waiters: [],
    };
    this.jobs.set(id, state);

    const append = (chunk: string) => {
      state.bytes += chunk.length;
      state.chunks.push(chunk);
      let total = state.chunks.reduce((sum, item) => sum + item.length, 0);
      while (total > MAX_CAPTURE && state.chunks.length > 1) {
        total -= (state.chunks.shift() as string).length;
        state.truncated = true;
      }
      if (state.chunks.length === 1 && total > MAX_CAPTURE) {
        state.chunks[0] = state.chunks[0].slice(-MAX_CAPTURE);
        state.truncated = true;
      }
      this.notify(state);
    };

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    const finish = (status: JobStatus, code: number | null, signal: string | null) => {
      if (state.status !== "running") return;
      state.status = status;
      state.exitCode = code;
      state.signal = signal;
      state.endedAt = Date.now();
      if (state.timer !== undefined) clearTimeout(state.timer);
      this.notify(state);
    };

    child.on("error", (error) => {
      append(`${error.message}\n`);
      finish("failed", null, null);
    });
    child.on("close", (code, signal) => {
      state.closed = true;
      finish(code === 0 ? "done" : "failed", code, signal ? String(signal) : null);
    });

    const timeout = options.timeoutMs;
    if (timeout !== undefined && timeout > 0) {
      state.timer = setTimeout(() => {
        if (state.status !== "running") return;
        void this.killGroup(state);
        finish("timed_out", null, "SIGTERM");
      }, timeout);
      state.timer.unref?.();
    }

    return this.snapshot(state);
  }

  list(): BackgroundJobSnapshot[] {
    return [...this.jobs.values()]
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((state) => this.snapshot(state));
  }

  get(id: string): BackgroundJobSnapshot | undefined {
    const state = this.jobs.get(id);
    return state ? this.snapshot(state) : undefined;
  }

  /** Wait briefly for new output, then return the current snapshot. */
  async output(id: string, waitMs = 0): Promise<BackgroundJobSnapshot> {
    const state = this.jobs.get(id);
    if (!state) throw new Error(`Unknown background job "${id}". Use /ps to list jobs.`);
    if (state.status === "running" && waitMs > 0) {
      const capped = Math.min(30_000, Math.max(0, waitMs));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, capped);
        timer.unref?.();
        state.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return this.snapshot(state);
  }

  async kill(id: string): Promise<BackgroundJobSnapshot> {
    const state = this.jobs.get(id);
    if (!state) throw new Error(`Unknown background job "${id}". Use /ps to list jobs.`);
    if (state.status === "running") {
      state.status = "killed";
      state.endedAt = Date.now();
      if (state.timer !== undefined) clearTimeout(state.timer);
      this.notify(state);
      await this.killGroup(state);
    }
    return this.snapshot(state);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const tasks: Array<Promise<void>> = [];
    for (const state of this.jobs.values()) {
      if (state.status === "running") {
        state.status = "killed";
        state.endedAt = Date.now();
        this.notify(state);
        tasks.push(this.killGroup(state));
      }
      if (state.timer !== undefined) clearTimeout(state.timer);
      for (const waiter of state.waiters.splice(0)) waiter();
    }
    await Promise.allSettled(tasks);
  }

  private notify(state: JobState): void {
    for (const waiter of state.waiters.splice(0)) waiter();
  }

  private async killGroup(state: JobState): Promise<void> {
    const child = state.child;
    if (child.pid === undefined) {
      // A kill issued immediately after start can race the spawn event. Give
      // the child a brief moment to produce its pid before giving up.
      await this.waitForSpawn(state);
    }
    if (child.pid !== undefined) {
      await terminateProcess(child, { timeoutMs: 2_000 });
    }

    // A grandchild may have inherited the output pipe and still be alive. Give
    // cmd a moment to close it, then remove the tree again and drop the pipes so
    // callers are never left waiting on a dead job.
    if (await this.waitForClose(state, 1_000)) return;
    killProcessTree(child);
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.stdin?.destroy();
    await this.waitForClose(state, 500);
  }

  private waitForSpawn(state: JobState): Promise<void> {
    const child = state.child;
    if (child.pid !== undefined) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.removeListener("spawn", finish);
        child.removeListener("error", finish);
        resolve();
      };
      const timer = setTimeout(finish, 1_000);
      timer.unref?.();
      child.once("spawn", finish);
      child.once("error", finish);
    });
  }

  private waitForClose(state: JobState, timeoutMs: number): Promise<boolean> {
    if (state.closed) return Promise.resolve(true);
    const child = state.child;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (closed: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.removeListener("close", onClose);
        resolve(closed);
      };
      const onClose = () => finish(true);
      const timer = setTimeout(() => finish(state.closed), timeoutMs);
      timer.unref?.();
      child.once("close", onClose);
    });
  }

  private snapshot(state: JobState): BackgroundJobSnapshot {
    const text = stripAnsi(state.chunks.join(""));
    const output = text.length > MAX_READ ? text.slice(-MAX_READ) : text;
    return {
      id: state.id,
      command: state.command,
      cwd: state.cwd,
      status: state.status,
      exitCode: state.exitCode,
      signal: state.signal,
      startedAt: state.startedAt,
      endedAt: state.endedAt,
      output,
      truncated: state.truncated || text.length > MAX_READ,
    };
  }
}

export function formatJob(job: BackgroundJobSnapshot): string {
  const seconds = Math.max(0, Math.round(((job.endedAt ?? Date.now()) - job.startedAt) / 1000));
  const exit =
    job.exitCode === null ? "" : ` exit=${job.exitCode}${job.signal ? ` signal=${job.signal}` : ""}`;
  return `${job.id}  ${job.status}${exit}  ${seconds}s  ${job.command}`;
}
