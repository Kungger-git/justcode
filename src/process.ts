import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/** Path implementation that matches the platform being inspected. */
export function platformPath(platform: NodeJS.Platform = process.platform): typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

function envValue(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform,
): string | undefined {
  if (env[key] !== undefined) return env[key];
  if (platform === "win32") {
    const match = Object.keys(env).find((name) => name.toLowerCase() === key.toLowerCase());
    if (match !== undefined) return env[match];
  }
  return undefined;
}

function pathDirectories(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const value = envValue(env, "PATH", platform) ?? "";
  const delimiter = platform === "win32" ? ";" : ":";
  return value
    .split(delimiter)
    .filter((directory) => directory.length > 0);
}

/** Candidate absolute paths for a command, honouring Windows PATHEXT. */
export function commandCandidates(
  command: string,
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  } = {},
): string[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const paths = platformPath(platform);
  const windows = platform === "win32";

  if (
    paths.isAbsolute(command) ||
    command.includes(paths.sep) ||
    (windows && command.includes("/"))
  ) {
    return [command];
  }

  const directories = pathDirectories(env, platform);
  if (!windows) {
    return [...new Set(directories.map((directory) => paths.join(directory, command)))];
  }

  const extensions = (envValue(env, "PATHEXT", platform) ?? ".EXE;.CMD;.BAT;.COM")
    .split(";")
    .map((extension) => extension.trim())
    .filter((extension) => extension.length > 0);
  const lower = command.toLowerCase();
  const hasExtension = extensions.some((extension) =>
    lower.endsWith(extension.toLowerCase()),
  );
  return [
    ...new Set(
      directories.flatMap((directory) =>
        extensions.map((extension) =>
          paths.join(directory, hasExtension ? command : command + extension),
        ),
      ),
    ),
  ];
}

/** Find an executable on PATH, including .exe/.cmd/.bat on Windows. */
export function resolveCommand(
  command: string,
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    exists?: (candidate: string) => boolean;
  } = {},
): string | undefined {
  const exists = options.exists ?? existsSync;
  return commandCandidates(command, options).find((candidate) => exists(candidate));
}

export function isBatchFile(
  command: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "win32") return false;
  const extension = path.win32.extname(command).toLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

// cmd.exe parses its /c argument itself, so each token needs quoting for both
// cmd and the child's C runtime. This follows cross-spawn's escaping rules:
// backslashes before quotes (and trailing backslashes) are doubled, the value
// is quoted, and cmd metacharacters are caret-escaped. Batch files are parsed
// a second time by cmd, so their arguments need the caret escaping twice.
const CMD_META_CHARS = /([()\][%!^"`<>&|;, *?])/g;

function escapeCmdCommand(value: string): string {
  return value.replace(CMD_META_CHARS, "^$1");
}

function escapeCmdArgument(value: string, doubleEscapeMetaChars: boolean): string {
  let escaped = `${value}`;
  // Sequence of backslashes followed by a double quote: double the
  // backslashes and escape the quote.
  escaped = escaped.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  // Trailing backslashes will precede the closing quote we add below, so
  // double them as well.
  escaped = escaped.replace(/(?=(\\+?)?)\1$/, "$1$1");
  escaped = `"${escaped}"`;
  escaped = escaped.replace(CMD_META_CHARS, "^$1");
  if (doubleEscapeMetaChars) escaped = escaped.replace(CMD_META_CHARS, "^$1");
  return escaped;
}

export interface SpawnCommand {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

/**
 * Prepare a command for spawn. Windows refuses to spawn .cmd/.bat files
 * directly, so route them through cmd.exe with every token quoted.
 */
export function commandForSpawn(
  command: string,
  args: string[],
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  } = {},
): SpawnCommand {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (!isBatchFile(command, platform)) return { command, args };

  const comspec = envValue(env, "ComSpec", platform) ?? "cmd.exe";
  // cmd parses the command path once and each batch argument twice.
  const line = [
    escapeCmdCommand(command),
    ...args.map((arg) => escapeCmdArgument(arg, true)),
  ].join(" ");
  return {
    command: comspec,
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function waitForExitSync(pid: number, timeoutMs = 2_000): void {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isRunning(pid)) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}

/**
 * Kill a process and its children. On Windows this uses taskkill /T /F and
 * waits for the tree to disappear so callers can safely remove its files.
 */
export function killProcessTree(
  child: ChildProcess,
  options: {
    platform?: NodeJS.Platform;
    signal?: NodeJS.Signals;
  } = {},
): void {
  const platform = options.platform ?? process.platform;
  const pid = child.pid;
  if (pid === undefined) return;

  if (platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 10_000,
      });
    } catch {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
    }
    waitForExitSync(pid);
    return;
  }

  const signal = options.signal ?? "SIGTERM";
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }
}

/**
 * Asynchronous variant used when a caller can wait for the child's exit event.
 * It always removes the whole tree on Windows.
 */
export async function terminateProcess(
  child: ChildProcess,
  options: {
    platform?: NodeJS.Platform;
    signal?: NodeJS.Signals;
    timeoutMs?: number;
  } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const pid = child.pid;
  if (pid === undefined) return;

  if (platform === "win32") {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.once("error", () => {
          try {
            child.kill();
          } catch {
            // Already gone.
          }
          done();
        });
        killer.once("exit", done);
      } catch {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        done();
      }
    });
  } else {
    const signal = options.signal ?? "SIGTERM";
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // Already gone.
      }
    }
  }

  if (child.exitCode !== null || child.signalCode !== null) return;
  const timeoutMs = options.timeoutMs ?? 5_000;
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      done();
    }, timeoutMs);
    timer.unref?.();
    child.once("exit", done);
  });
}
