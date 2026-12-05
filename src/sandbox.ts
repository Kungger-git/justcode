import { existsSync } from "node:fs";
import path from "node:path";
import type { SandboxConfig } from "./config.ts";

export type SandboxBackend = "bubblewrap" | "seatbelt" | "none";

export interface SandboxResolution {
  backend: SandboxBackend;
  /** Human-readable reason when the sandbox is unavailable. */
  notice?: string;
}

export interface SandboxCommand {
  command: string;
  args: string[];
  backend: SandboxBackend;
  sandboxed: boolean;
  /** A one-time note to surface in the UI; undefined when nothing is noteworthy. */
  notice?: string;
}

export interface SandboxInput {
  /** Workspace directory that stays writable. */
  cwd: string;
  shell: { command: string; args: string[] };
  command: string;
  config: SandboxConfig;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (candidate: string) => boolean;
}

const notices = new Set<string>();

/** Only report a given sandbox notice once per process. */
export function takeSandboxNotice(text: string | undefined): string | undefined {
  if (!text || notices.has(text)) return undefined;
  notices.add(text);
  return text;
}

function which(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (candidate: string) => boolean,
): string | undefined {
  if (path.isAbsolute(command) || command.includes(path.sep)) {
    return exists(command) ? command : undefined;
  }
  const directories = (env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .filter((directory) => directory.length > 0);
  const extensions =
    platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
      : [""];
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = path.join(directory, command + extension);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Detect the sandbox helper available on this platform. */
export function detectSandbox(input: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (candidate: string) => boolean;
} = {}): SandboxResolution {
  const platform = input.platform ?? process.platform;
  const env = input.env ?? process.env;
  const exists = input.exists ?? existsSync;
  if (platform === "win32") {
    return {
      backend: "none",
      notice: "Bash sandboxing is not supported on Windows; commands run unsandboxed.",
    };
  }
  if (platform === "darwin") {
    const binary = which("sandbox-exec", env, platform, exists) ?? "/usr/bin/sandbox-exec";
    if (exists(binary)) return { backend: "seatbelt" };
    return {
      backend: "none",
      notice: "sandbox-exec is unavailable; commands run unsandboxed.",
    };
  }
  if (which("bwrap", env, platform, exists)) return { backend: "bubblewrap" };
  return {
    backend: "none",
    notice: "bubblewrap (bwrap) is not installed; commands run unsandboxed.",
  };
}

function abs(pathname: string, cwd: string): string {
  return path.isAbsolute(pathname) ? pathname : path.resolve(cwd, pathname);
}

function writablePaths(cwd: string, config: SandboxConfig): string[] {
  const entries = new Set<string>([cwd, "/tmp", "/var/tmp"]);
  for (const entry of config.writablePaths) {
    const resolved = abs(entry, cwd);
    if (resolved) entries.add(resolved);
  }
  return [...entries];
}

/** Build the bubblewrap argv for a sandboxed shell command. */
export function bubblewrapArgs(input: SandboxInput): string[] {
  const paths = writablePaths(input.cwd, input.config);
  const args = [
    "--die-with-parent",
    "--new-session",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
  ];
  if (!input.config.network) args.push("--unshare-net");
  const exists = input.exists ?? existsSync;
  for (const entry of paths) {
    if (!exists(entry)) continue;
    args.push("--bind", entry, entry);
  }
  args.push("--chdir", input.cwd, "--", input.shell.command, ...input.shell.args, input.command);
  return args;
}

function seatbeltString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Generate a Seatbelt profile that denies writes outside the workspace. */
export function seatbeltProfile(input: SandboxInput): string {
  const paths = writablePaths(input.cwd, input.config);
  const writes = paths
    .map((entry) => `  (subpath "${seatbeltString(entry)}")`)
    .join("\n");
  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process*)",
    "(allow signal (target self))",
    "(allow sysctl-read)",
    "(allow mach-lookup)",
    "(allow ipc-posix-shm)",
    "(allow file-read*)",
    "(allow file-write-data (literal \"/dev/null\") (literal \"/dev/stdout\") (literal \"/dev/stderr\"))",
    `(allow file-write*\n${writes}\n)`,
  ];
  if (input.config.network) lines.push("(allow network*)");
  return lines.join("\n");
}

/**
 * Wrap a shell invocation in the configured sandbox. `mode: "required"` throws
 * when no helper is available; `mode: "auto"` returns the unwrapped command and
 * a notice; `mode: "off"` never wraps.
 */
export function sandboxCommand(input: SandboxInput): SandboxCommand {
  if (input.config.mode === "off") {
    return {
      command: input.shell.command,
      args: [...input.shell.args, input.command],
      backend: "none",
      sandboxed: false,
    };
  }
  const platform = input.platform ?? process.platform;
  const env = input.env ?? process.env;
  const exists = input.exists ?? existsSync;
  const detected = detectSandbox({ platform, env, exists });
  if (detected.backend === "none") {
    if (input.config.mode === "required") {
      throw new Error(
        detected.notice
          ? `Sandbox required but unavailable: ${detected.notice}`
          : "Sandbox required but no sandbox helper is available.",
      );
    }
    return {
      command: input.shell.command,
      args: [...input.shell.args, input.command],
      backend: "none",
      sandboxed: false,
      notice: detected.notice,
    };
  }
  if (detected.backend === "bubblewrap") {
    return {
      command: which("bwrap", env, platform, exists) ?? "bwrap",
      args: bubblewrapArgs(input),
      backend: "bubblewrap",
      sandboxed: true,
    };
  }
  const binary = which("sandbox-exec", env, platform, exists) ?? "/usr/bin/sandbox-exec";
  return {
    command: binary,
    args: ["-p", seatbeltProfile(input), input.shell.command, ...input.shell.args, input.command],
    backend: "seatbelt",
    sandboxed: true,
  };
}

/** Convenience wrapper used by the tools and the shell command. */
export function sandboxForShell(
  cwd: string,
  command: string,
  config: SandboxConfig,
  shell: { command: string; args: string[] },
): SandboxCommand {
  return sandboxCommand({ cwd, shell, command, config });
}
