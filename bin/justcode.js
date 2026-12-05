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

if (acp) {
  const script = path.join(root, "src", "acp.ts");
  if (typeof process.execve === "function") {
    process.execve(process.execPath, [process.execPath, script, ...argv], env);
  }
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
  if (typeof process.execve === "function") {
    process.execve(process.execPath, [process.execPath, script, ...argv], env);
    // execve only returns on failure; fall through to spawn.
  }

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
  if (typeof process.execve === "function") {
    process.execve(binary, [binary, ...argv], env);
    // execve only returns on failure; fall through to spawn.
  }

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
