import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import { bashTool, selectShell, truncateMiddle } from "../src/tools/bash.ts";

test("selects $SHELL, then bash, then powershell", () => {
  const configured = selectShell(
    "linux",
    { SHELL: "/custom/zsh", PATH: "/bin" },
    (candidate) => candidate === "/custom/zsh" || candidate === "bash",
  );
  assert.equal(configured.command, "/custom/zsh");
  assert.deepEqual(configured.args, ["-c"]);

  const bash = selectShell(
    "win32",
    { PATH: "C:\\Windows" },
    (candidate) => candidate === "bash",
  );
  assert.equal(bash.command, "bash");
  assert.equal(bash.powershell, false);

  const powershell = selectShell(
    "win32",
    { PATH: "C:\\Windows" },
    (candidate) => candidate === "powershell",
  );
  assert.equal(powershell.command, "powershell");
  assert.equal(powershell.powershell, true);
  assert.deepEqual(powershell.args, ["-NoProfile", "-Command"]);

  const posixFallback = selectShell("linux", { PATH: "/bin" }, (candidate) =>
    candidate === "/bin/sh",
  );
  assert.equal(posixFallback.command, "/bin/sh");
});

test("Windows skips WSL bash and prefers Git Bash", () => {
  const wsl = "C:\\Windows\\System32\\bash.exe";
  const git = "C:\\Program Files\\Git\\bin\\bash.exe";
  const both = selectShell(
    "win32",
    { PATH: "C:\\Windows\\System32", ProgramFiles: "C:\\Program Files" },
    (candidate) =>
      candidate.toLowerCase() === wsl.toLowerCase() ||
      candidate.toLowerCase() === git.toLowerCase(),
  );
  assert.equal(both.command.toLowerCase(), git.toLowerCase());
  assert.equal(both.powershell, false);

  const onlyWsl = selectShell(
    "win32",
    { PATH: "C:\\Windows\\System32" },
    (candidate) => candidate.toLowerCase() === wsl.toLowerCase(),
  );
  assert.equal(onlyWsl.powershell, true);
  assert.doesNotMatch(onlyWsl.command, /system32[\\/]bash\.exe/i);
});

test("oversized output keeps both the head and the tail", () => {
  const text = `${"a".repeat(1000)}${"z".repeat(1000)}`;
  const truncated = truncateMiddle(text, 200);
  assert.ok(truncated.startsWith("a"));
  assert.ok(truncated.endsWith("z"));
  assert.match(truncated, /output truncated/);
  assert.ok(truncated.length <= 200);
});

test("bash does not spawn a command after cancellation", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-bash-"));
  const controller = new AbortController();
  controller.abort();
  const marker = path.join(cwd, "should-not-exist");

  await assert.rejects(
    bashTool.execute(
      {
        command: `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')"`,
      },
      { cwd, config: defaultConfig(), signal: controller.signal },
    ),
    (error: unknown) =>
      error instanceof Error &&
      (error.name === "AbortError" || /abort/i.test(error.message)),
  );
  assert.equal(existsSync(marker), false);
});

test("bash blocks an install whose package does not exist", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-bash-"));
  const config = defaultConfig();
  const marker = path.join(cwd, "should-not-exist");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("not found", { status: 404 });
  try {
    await assert.rejects(
      bashTool.execute(
        {
          command: `npm install definitely-not-a-real-package && node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')"`,
        },
        { cwd, config },
      ),
      /did not find/,
    );
    assert.equal(existsSync(marker), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
