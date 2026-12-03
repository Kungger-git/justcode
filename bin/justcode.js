#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findTui } from "./tui-path.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const argv = process.argv.slice(2);
const cliIndex = argv.indexOf("--cli");

if (cliIndex !== -1) {
  argv.splice(cliIndex, 1);
  process.argv = [process.argv[0], path.join(root, "src", "cli.ts"), ...argv];
  await import(path.join(root, "src", "cli.ts"));
} else {
  const binary = findTui({ root });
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
