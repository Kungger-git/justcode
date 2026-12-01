import { spawn } from "node:child_process";
import { numberArg, stringArg } from "./types.ts";
import type { Tool } from "./types.ts";

const MAX_CAPTURE = 512 * 1024;
const MAX_OUTPUT = 48 * 1024;
const DEFAULT_TIMEOUT = 120_000;
const MAX_TIMEOUT = 600_000;

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
}

export const bashTool: Tool = {
  name: "bash",
  description:
    "Run a shell command in the working directory and return its combined output. " +
    "Use it for builds, tests, git, and file inspection. Commands have a timeout (default 120s). " +
    "Avoid interactive commands. Prefer dedicated tools for reading, searching, and editing files.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to run" },
      timeout: { type: "number", description: "Timeout in milliseconds (default 120000, max 600000)" },
      description: { type: "string", description: "Short description of what the command does" },
    },
    required: ["command"],
    additionalProperties: false,
  },
  summarize(args) {
    const description = typeof args.description === "string" ? args.description : "";
    return description || String(args.command ?? "");
  },
  async execute(args, ctx) {
    const command = stringArg(args, "command");
    const timeout = Math.min(MAX_TIMEOUT, Math.max(1000, Math.floor(numberArg(args, "timeout", DEFAULT_TIMEOUT))));

    return await new Promise<string>((resolve, reject) => {
      const child = spawn(process.env.SHELL || "/bin/sh", ["-c", command], {
        cwd: ctx.cwd,
        env: process.env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let truncated = false;
      let timedOut = false;
      let aborted = false;

      const append = (target: "out" | "err", chunk: string) => {
        if (target === "out") {
          if (stdout.length < MAX_CAPTURE) stdout += chunk;
          else truncated = true;
        } else {
          if (stderr.length < MAX_CAPTURE) stderr += chunk;
          else truncated = true;
        }
      };

      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => append("out", chunk));
      child.stderr?.on("data", (chunk: string) => append("err", chunk));

      const killGroup = () => {
        if (child.pid === undefined) return;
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
        const out = stripAnsi(stdout).trimEnd();
        const err = stripAnsi(stderr).trimEnd();
        if (out.length > 0) sections.push(out);
        if (err.length > 0) sections.push(`[stderr]\n${err}`);
        if (out.length === 0 && err.length === 0) sections.push("(no output)");
        if (truncated) sections.push("[output truncated]");

        let output = sections.join("\n");
        if (output.length > MAX_OUTPUT) {
          output = `${output.slice(0, MAX_OUTPUT)}\n… output truncated at ${MAX_OUTPUT} characters.`;
        }
        resolve(output);
      });
    });
  },
};
