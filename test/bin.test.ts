import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { findTui, tuiExecutableName } from "../bin/tui-path.js";

test("the TUI executable name includes .exe on Windows", () => {
  assert.equal(tuiExecutableName("win32"), "justcode-tui.exe");
  assert.equal(tuiExecutableName("linux"), "justcode-tui");
  assert.equal(tuiExecutableName("darwin"), "justcode-tui");
});

test("findTui locates justcode-tui.exe in the build directory on Windows", () => {
  const root = mkdtempSync(path.join(tmpdir(), "justcode-tui-root-"));
  const release = path.join(root, "target", "release");
  mkdirSync(release, { recursive: true });
  const binary = path.join(release, "justcode-tui.exe");
  writeFileSync(binary, "");

  assert.equal(
    findTui({ root, platform: "win32", env: { PATH: "" }, pathEnv: "" }),
    binary,
  );
});

test("the npm test script runs every test file and type-checks on Windows", () => {
  const packageJson = JSON.parse(
    readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8"),
  ) as { scripts?: { test?: string } };
  const script = packageJson.scripts?.test ?? "";
  assert.match(script, /node --test "test\/\*\*\/\*\.test\.ts"/);
  assert.match(script, /tsc --noEmit/);
});

test("findTui searches PATH for the platform executable name", () => {
  const root = mkdtempSync(path.join(tmpdir(), "justcode-tui-empty-"));
  const bin = mkdtempSync(path.join(tmpdir(), "justcode-tui-bin-"));
  const binary = path.join(bin, "justcode-tui.exe");
  writeFileSync(binary, "");

  assert.equal(
    findTui({
      root,
      platform: "win32",
      env: { PATH: bin },
      pathEnv: bin,
    }),
    binary,
  );

  const posixRoot = mkdtempSync(path.join(tmpdir(), "justcode-tui-posix-"));
  const posixRelease = path.join(posixRoot, "target", "debug");
  mkdirSync(posixRelease, { recursive: true });
  const posixBinary = path.join(posixRelease, "justcode-tui");
  writeFileSync(posixBinary, "");
  chmodSync(posixBinary, 0o755);
  assert.equal(
    findTui({
      root: posixRoot,
      platform: "linux",
      env: { PATH: "" },
      pathEnv: "",
    }),
    posixBinary,
  );
});
