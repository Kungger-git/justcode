#!/usr/bin/env node
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findTui } from "./tui-path.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const argv = process.argv.slice(2);
const cliIndex = argv.indexOf("--cli");
const acp = argv.includes("--acp");

// Node reads NODE_COMPILE_CACHE at startup, so it has to be set before the
// child process launches. The cache roughly halves cold module loading.
const env = { ...process.env };
if (!env.NODE_COMPILE_CACHE) {
  const cacheHome =
    process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache");
  env.NODE_COMPILE_CACHE = path.join(cacheHome, "justcode", "compile");
}

// On Windows process.execve is exposed but throws
// ERR_FEATURE_UNAVAILABLE_ON_PLATFORM. Treat any failure as "not replaced" so
// the caller falls through to spawning a child instead of crashing.
function replaceProcess(executable, args) {
  // Avoid even reading process.execve on Windows: it is present but unusable,
  // and merely referencing it emits an experimental-feature warning.
  if (process.platform === "win32") return;
  if (typeof process.execve !== "function") return;
  try {
    process.execve(executable, args, env);
  } catch {
    // Unsupported or failed; the caller spawns a child instead.
  }
}

if (acp) {
  const script = path.join(root, "src", "acp.ts");
  replaceProcess(process.execPath, [process.execPath, script, ...argv]);
  const child = spawn(process.execPath, [script, ...argv], {
    stdio: "inherit",
    env,
  });
  child.on("error", (error) => {
    console.error(`justcode: could not start the ACP server: ${error.message}`);
    process.exit(1);
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (!child.killed) child.kill(signal);
    });
  }
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
} else if (cliIndex !== -1) {
  argv.splice(cliIndex, 1);
  const script = path.join(root, "src", "cli.ts");

  // Replace the launcher instead of importing in-process: the compile cache is
  // only active for a process that was started with it.
  replaceProcess(process.execPath, [process.execPath, script, ...argv]);

  const child = spawn(process.execPath, [script, ...argv], {
    stdio: "inherit",
    env,
  });
  child.on("error", (error) => {
    console.error(`justcode: could not start the CLI: ${error.message}`);
    process.exit(1);
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (!child.killed) child.kill(signal);
    });
  }
  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });
} else {
  const binary = findTui({ root });
  if (!binary) {
    console.error("justcode: the Rust TUI has not been built yet.");
    console.error("");
    console.error("  Build it:  cargo build --release --manifest-path tui/Cargo.toml");
    console.error("  Or use:    justcode --cli");
    process.exit(1);
  }

  env.JUSTCODE_BACKEND =
    process.env.JUSTCODE_BACKEND ?? path.join(root, "src", "rpc.ts");

  // Replace the Node launcher with the TUI binary instead of spawning it, so
  // only the Rust TUI and its single backend Node process are alive.
  replaceProcess(binary, [binary, ...argv]);

  const child = spawn(binary, argv, {
    stdio: "inherit",
    env,
  });

  child.on("error", (error) => {
    console.error(`justcode: could not start ${binary}: ${error.message}`);
    process.exit(1);
  });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (!child.killed) child.kill(signal);
    });
  }

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });
}
