import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  discoverCommands,
  expandCommand,
  findCommand,
} from "../src/commands.ts";
import { defaultConfig, loadConfig } from "../src/config.ts";
import { expandMentions, fuzzyScore, listFiles } from "../src/mentions.ts";
import { PermissionManager } from "../src/permissions.ts";

function workspace(): string {
  return mkdtempSync(path.join(tmpdir(), "justcode-wave1-"));
}

test("discovers project and global Markdown commands", () => {
  const cwd = workspace();
  const home = workspace();
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = home;
  try {
    const projectDir = path.join(cwd, ".justcode", "commands");
    const globalDir = path.join(home, "justcode", "commands", "team");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(globalDir, { recursive: true });
    writeFileSync(
      path.join(projectDir, "review.md"),
      "---\ndescription: Review project code\nmodel: deepseek/deepseek-v4.1-flash-1017\n---\nReview $ARGUMENTS for bugs.\n",
    );
    writeFileSync(
      path.join(globalDir, "release.md"),
      "---\ndescription: Team release\n---\nPrepare release $1.\n",
    );

    const commands = discoverCommands(cwd);
    assert.deepEqual(
      commands.map((command) => command.name),
      ["review", "team/release"],
    );
    assert.equal(findCommand(commands, "/review")?.description, "Review project code");
    assert.equal(commands[0].model, "deepseek/deepseek-v4.1-flash-1017");
    assert.equal(commands[0].source, "project");
    assert.equal(commands[1].source, "global");
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("expands command arguments and appends when no placeholder exists", () => {
  const base = {
    description: "",
    source: "project" as const,
    path: "/tmp/command.md",
  };
  assert.equal(
    expandCommand({ ...base, name: "a", template: "Review $ARGUMENTS." }, "src/a.ts"),
    "Review src/a.ts.",
  );
  assert.equal(
    expandCommand({ ...base, name: "b", template: "Compare $1 with $2." }, "one two"),
    "Compare one with two.",
  );
  assert.equal(
    expandCommand({ ...base, name: "c", template: "Summarize the tree." }, "src"),
    "Summarize the tree.\n\nsrc",
  );
});

test("attaches mentioned workspace files and ignores paths outside it", () => {
  const cwd = workspace();
  try {
    mkdirSync(path.join(cwd, "src"), { recursive: true });
    writeFileSync(path.join(cwd, "src", "auth.ts"), "export const token = 1;\n");
    const text = "Explain @src/auth.ts and @../outside.txt";
    const expanded = expandMentions(text, cwd);
    assert.match(expanded, /<attached_file path="src\/auth\.ts">/);
    assert.match(expanded, /export const token = 1;/);
    assert.doesNotMatch(expanded, /<attached_file path="[^"]*outside/);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("read-only tools and MCP tools are allowed by default", () => {
  const config = defaultConfig();
  for (const tool of ["bash_output", "webfetch", "websearch", "skill", "task"]) {
    assert.equal(config.permissions[tool], "allow", tool);
  }
  const permissions = new PermissionManager(config, false);
  assert.equal(permissions.decide("mcp__fake__echo", true), "allow");
  assert.equal(permissions.decide("tool_search", true), "allow");
  assert.equal(permissions.decide("write", false), "ask");
});

test("does not follow symlinks outside the workspace", (t) => {
  const cwd = workspace();
  const outside = workspace();
  try {
    writeFileSync(path.join(outside, "secret.txt"), "TOP SECRET\n");
    try {
      symlinkSync(path.join(outside, "secret.txt"), path.join(cwd, "link.txt"));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        t.skip("creating symlinks is not permitted on this platform");
        return;
      }
      throw error;
    }
    const expanded = expandMentions("read @link.txt", cwd);
    assert.doesNotMatch(expanded, /TOP SECRET/);
    assert.doesNotMatch(expanded, /<attached_files>/);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("file picker ranks direct matches and lists workspace files", () => {
  assert.ok((fuzzyScore("src/auth.ts", "auth") ?? -1) > 0);
  assert.equal(fuzzyScore("src/auth.ts", "zzz"), undefined);

  const cwd = workspace();
  try {
    mkdirSync(path.join(cwd, "src"), { recursive: true });
    writeFileSync(path.join(cwd, "src", "auth.ts"), "");
    writeFileSync(path.join(cwd, "README.md"), "");
    writeFileSync(path.join(cwd, ".env"), "SECRET=1\n");
    writeFileSync(path.join(cwd, ".env.example"), "SECRET=\n");
    const files = listFiles(cwd, "auth");
    assert.deepEqual(files, ["src/auth.ts"]);
    const all = listFiles(cwd);
    assert.ok(all.includes("README.md"));
    assert.ok(all.includes(".env.example"));
    assert.ok(!all.includes(".env"));
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("plan mode denies writes but allows reads, and build mode asks", () => {
  const config = defaultConfig();
  const permissions = new PermissionManager(config, true);
  assert.equal(permissions.mode(), "plan");
  assert.equal(permissions.decide("write", false), "deny");
  assert.equal(permissions.decide("edit", false), "deny");
  assert.equal(permissions.decide("read", true), "allow");

  permissions.setMode("build");
  assert.equal(permissions.mode(), "build");
  assert.equal(permissions.decide("write", false), "ask");
  assert.equal(permissions.decide("bash", false), "ask");

  permissions.setMode("plan");
  assert.equal(permissions.mode(), "plan");
  assert.equal(permissions.decide("write", false), "deny");

  assert.equal(permissions.setMode("accept-edits"), false);
  assert.equal(permissions.mode(), "plan");
});

test("pricing config is validated and can clear", () => {
  const cwd = workspace();
  const home = workspace();
  try {
    writeFileSync(
      path.join(cwd, "justcode.json"),
      JSON.stringify({ pricing: { input: 0.02, output: 0.2 } }),
    );
    const config = loadConfig(cwd, { home, env: {} });
    assert.deepEqual(config.pricing, { input: 0.02, output: 0.2 });

    writeFileSync(path.join(cwd, "justcode.json"), JSON.stringify({ pricing: { input: -1 } }));
    assert.throws(() => loadConfig(cwd, { home, env: {} }), /pricing\.input/);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
