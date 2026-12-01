#!/usr/bin/env node
import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function executable(file) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findTui() {
  const candidates = [
    process.env.JUSTCODE_TUI,
    path.join(root, "target", "release", "justcode-tui"),
    path.join(root, "target", "debug", "justcode-tui"),
    path.join(root, "tui", "target", "release", "justcode-tui"),
    path.join(root, "tui", "target", "debug", "justcode-tui"),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (executable(candidate)) return candidate;
  }

  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, "justcode-tui");
    if (executable(candidate)) return candidate;
  }

  return undefined;
}

const argv = process.argv.slice(2);
const cliIndex = argv.indexOf("--cli");

if (cliIndex !== -1) {
  argv.splice(cliIndex, 1);
  process.argv = [process.argv[0], path.join(root, "src", "cli.ts"), ...argv];
  await import(path.join(root, "src", "cli.ts"));
} else {
  const binary = findTui();
  if (!binary) {
    console.error("justcode: the Rust TUI has not been built yet.");
    console.error("");
    console.error("  Build it:  cargo build --release --manifest-path tui/Cargo.toml");
    console.error("  Or use:    justcode --cli");
    process.exit(1);
  }

  const child = spawn(binary, argv, {
    stdio: "inherit",
    env: {
      ...process.env,
      JUSTCODE_BACKEND:
        process.env.JUSTCODE_BACKEND ?? path.join(root, "src", "rpc.ts"),
    },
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
