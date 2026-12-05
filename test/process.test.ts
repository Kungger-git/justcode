import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  commandCandidates,
  commandForSpawn,
  isBatchFile,
  platformPath,
  resolveCommand,
} from "../src/process.ts";

test("resolves Windows commands through PATHEXT", () => {
  const env = {
    PATH: "C:\\Windows;C:\\Tools",
    PATHEXT: ".EXE;.CMD;.BAT",
  };
  const resolved = resolveCommand("npx", {
    platform: "win32",
    env,
    exists: (candidate) => candidate === "C:\\Tools\\npx.CMD",
  });
  assert.equal(resolved, "C:\\Tools\\npx.CMD");

  const explicit = commandCandidates("npx.cmd", { platform: "win32", env });
  assert.deepEqual(explicit, ["C:\\Windows\\npx.cmd", "C:\\Tools\\npx.cmd"]);
});

test("uses the path implementation of the inspected platform", () => {
  assert.equal(
    platformPath("linux").join("/usr/bin", "bwrap"),
    "/usr/bin/bwrap",
  );
  assert.equal(
    platformPath("win32").join("C:\\Tools", "npx.cmd"),
    "C:\\Tools\\npx.cmd",
  );
});

test("launches .cmd and .bat files through cmd.exe with quoting", () => {
  const spec = commandForSpawn(
    "C:\\Program Files\\nodejs\\npx.cmd",
    ["--yes", "a b", 'say "hi"'],
    { platform: "win32", env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" } },
  );
  assert.equal(spec.command, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual(spec.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.match(spec.args[3], /npx\.cmd/);
  assert.match(spec.args[3], /a\^\^\^ b/);
  assert.equal(spec.windowsVerbatimArguments, true);
  assert.equal(isBatchFile("C:\\Tools\\run.CMD", "win32"), true);
  assert.equal(isBatchFile("C:\\Tools\\run.exe", "win32"), false);
  assert.equal(isBatchFile("/usr/bin/run", "linux"), false);

  const direct = commandForSpawn("C:\\Tools\\run.exe", ["--version"], {
    platform: "win32",
  });
  assert.deepEqual(direct, { command: "C:\\Tools\\run.exe", args: ["--version"] });
});

test(
  "cmd shims receive escaped arguments unchanged",
  { skip: process.platform !== "win32" },
  () => {
    const base = mkdtempSync(path.join(tmpdir(), "justcode-cmd-"));
    const root = path.join(base, "Program Files (x86)");
    mkdirSync(root, { recursive: true });
    const printer = path.join(root, "print-args.cjs");
    writeFileSync(
      printer,
      "process.stdout.write(JSON.stringify(process.argv.slice(2)))\n",
    );
    const shim = path.join(root, "echo-args.cmd");
    writeFileSync(
      shim,
      `@echo off\r\n"${process.execPath}" "${printer}" %*\r\n`,
    );

    const args = [
      "C:\\Program Files ^^^(x86^^^)\\x",
      "50%",
      "with space\\",
      '" & echo INJECTED & "',
      "&& echo INJECTED",
      "| echo INJECTED",
      "%PATH%",
      "!PATH!",
      '^ & | < > ( ) [ ] ` * ? ; ,',
      'a"b',
      'two\\"quotes"',
    ];

    try {
      const spec = commandForSpawn(shim, args, { platform: "win32" });
      const result = spawnSync(spec.command, spec.args, {
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
        encoding: "utf8",
        windowsHide: true,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), args);
    } finally {
      rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
