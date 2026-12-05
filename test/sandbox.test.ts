import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import type { SandboxConfig } from "../src/config.ts";
import {
  bubblewrapArgs,
  detectSandbox,
  sandboxCommand,
  seatbeltProfile,
} from "../src/sandbox.ts";

function sandbox(overrides: Partial<SandboxConfig> = {}): SandboxConfig {
  return { ...defaultConfig().sandbox, ...overrides };
}

const shell = { command: "/bin/bash", args: ["-c"] };

test("detects bubblewrap and sandbox-exec", () => {
  const linux = detectSandbox({
    platform: "linux",
    env: { PATH: "/usr/bin:/bin" },
    exists: (candidate) => candidate === "/usr/bin/bwrap",
  });
  assert.equal(linux.backend, "bubblewrap");

  const mac = detectSandbox({
    platform: "darwin",
    env: { PATH: "/usr/bin:/bin" },
    exists: (candidate) => candidate === "/usr/bin/sandbox-exec",
  });
  assert.equal(mac.backend, "seatbelt");

  const windows = detectSandbox({
    platform: "win32",
    env: { PATH: "C:\\Windows" },
    exists: () => false,
  });
  assert.equal(windows.backend, "none");
  assert.match(windows.notice ?? "", /Windows/);
});

test("bubblewrap binds the workspace read-write and can drop the network", () => {
  const args = bubblewrapArgs({
    cwd: "/work/project",
    shell,
    command: "npm test",
    config: sandbox({ network: false, writablePaths: ["/data/cache"] }),
    exists: () => true,
  });
  assert.ok(args.includes("--ro-bind"));
  assert.ok(args.includes("--unshare-net"));
  const binds = args.join(" ");
  assert.match(binds, /--bind \/work\/project \/work\/project/);
  assert.match(binds, /--bind \/data\/cache \/data\/cache/);
  assert.deepEqual(args.slice(-4), ["--", "/bin/bash", "-c", "npm test"]);
});

test("seatbelt profile denies by default and allows the workspace", () => {
  const profile = seatbeltProfile({
    cwd: "/work/project",
    shell,
    command: "ls",
    config: sandbox({ network: true }),
  });
  assert.match(profile, /\(deny default\)/);
  assert.match(profile, /\(allow file-read\*\)/);
  assert.match(profile, /\/work\/project/);
  assert.match(profile, /\(allow network\*\)/);
});

test("required mode fails closed when no helper is available", () => {
  assert.throws(
    () =>
      sandboxCommand({
        cwd: "/work",
        shell,
        command: "ls",
        config: sandbox({ mode: "required" }),
        platform: "linux",
        env: { PATH: "/usr/bin" },
        exists: () => false,
      }),
    /Sandbox required but unavailable/,
  );
});

test("auto mode falls back with a notice and off mode never wraps", () => {
  const auto = sandboxCommand({
    cwd: "/work",
    shell,
    command: "ls",
    config: sandbox({ mode: "auto" }),
    platform: "linux",
    env: { PATH: "/usr/bin" },
    exists: () => false,
  });
  assert.equal(auto.sandboxed, false);
  assert.deepEqual(auto.args, ["-c", "ls"]);
  assert.match(auto.notice ?? "", /unsandboxed/);

  const off = sandboxCommand({
    cwd: "/work",
    shell,
    command: "ls",
    config: sandbox({ mode: "off" }),
    platform: "linux",
    env: { PATH: "/usr/bin" },
    exists: () => true,
  });
  assert.equal(off.sandboxed, false);
  assert.equal(off.notice, undefined);
});
