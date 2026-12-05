import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PostEditChecks, changedFiles, matchesGlob } from "../src/checks.ts";
import { defaultConfig } from "../src/config.ts";
import { HookRunner } from "../src/hooks.ts";
import { SkillRegistry } from "../src/skills.ts";
import { applyPatchTool } from "../src/tools/apply-patch.ts";
import { BackgroundJobs } from "../src/tools/background.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

test("apply_patch adds, updates, and deletes files in one call", async () => {
  const cwd = tempDir("justcode-patch-");
  writeFileSync(path.join(cwd, "b.txt"), "old\nkeep\n");
  writeFileSync(path.join(cwd, "c.txt"), "remove me\n");

  const patch = [
    "*** Begin Patch",
    "*** Add File: a.txt",
    "+one",
    "+two",
    "*** Update File: b.txt",
    "@@",
    "-old",
    "+new",
    " keep",
    "*** Delete File: c.txt",
    "*** End Patch",
  ].join("\n");

  const output = await applyPatchTool.execute(
    { patch },
    { cwd, config: defaultConfig() },
  );

  assert.equal(readFileSync(path.join(cwd, "a.txt"), "utf8"), "one\ntwo\n");
  assert.equal(readFileSync(path.join(cwd, "b.txt"), "utf8"), "new\nkeep\n");
  assert.equal(existsSync(path.join(cwd, "c.txt")), false);
  assert.match(typeof output === "string" ? output : output.text, /a\.txt|b\.txt|c\.txt/);
});

test("apply_patch validates every file before writing", async () => {
  const cwd = tempDir("justcode-patch-invalid-");
  writeFileSync(path.join(cwd, "keep.txt"), "unchanged\n");

  const patch = [
    "*** Begin Patch",
    "*** Add File: new.txt",
    "+created",
    "*** Update File: missing.txt",
    "@@",
    "-old",
    "+new",
    "*** End Patch",
  ].join("\n");

  await assert.rejects(
    applyPatchTool.execute({ patch }, { cwd, config: defaultConfig() }),
    /missing\.txt/,
  );
  assert.equal(readFileSync(path.join(cwd, "keep.txt"), "utf8"), "unchanged\n");
  assert.equal(existsSync(path.join(cwd, "new.txt")), false);
});

test("background jobs capture output and can be killed", async () => {
  const cwd = tempDir("justcode-jobs-");
  const jobs = new BackgroundJobs();
  try {
    const echo = jobs.start(
      `"${process.execPath}" -e "console.log('job-output')"`,
      { cwd },
    );
    let finished = await jobs.output(echo.id, 5000);
    const deadline = Date.now() + 5000;
    while (finished.status === "running" && Date.now() < deadline) {
      finished = await jobs.output(echo.id, 200);
    }
    assert.equal(finished.status, "done");
    assert.match(finished.output, /job-output/);

    const long = jobs.start(
      `"${process.execPath}" -e "setInterval(() => {}, 1000)"`,
      { cwd },
    );
    const killed = await jobs.kill(long.id);
    assert.equal(killed.status, "killed");
    assert.equal(jobs.list().length, 2);
  } finally {
    await jobs.dispose();
  }
});

test("killing a background job terminates its child process tree", async () => {
  const cwd = tempDir("justcode-jobs-tree-");
  const marker = path.join(cwd, "survived.txt");
  const jobs = new BackgroundJobs();
  const grandchild = [
    "const { writeFileSync } = require('node:fs');",
    `setTimeout(() => writeFileSync(${JSON.stringify(marker)}, "survived"), 1500);`,
  ].join("\n");
  const script = [
    "const { spawn } = require('node:child_process');",
    `spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: ["ignore", "inherit", "inherit"] });`,
    "console.log('ready');",
    "setInterval(() => {}, 1000);",
  ].join("\n");

  try {
    const job = jobs.start("", {
      cwd,
      shell: { command: process.execPath, args: ["-e", script] },
    });
    let snapshot = await jobs.output(job.id, 5000);
    const deadline = Date.now() + 5000;
    while (
      snapshot.status === "running" &&
      !snapshot.output.includes("ready") &&
      Date.now() < deadline
    ) {
      snapshot = await jobs.output(job.id, 200);
    }
    assert.match(snapshot.output, /ready/);

    await jobs.kill(job.id);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    assert.equal(existsSync(marker), false);
  } finally {
    await jobs.dispose();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("post-edit checks match globs and report failures", async () => {
  assert.equal(matchesGlob("src/tools/bash.ts", "src/**/*.ts"), true);
  assert.equal(matchesGlob("test/x.test.ts", "src/**/*.ts"), false);

  const cwd = tempDir("justcode-checks-");
  const checks = new PostEditChecks([
    {
      name: "fail",
      command: `"${process.execPath}" -e "console.error('boom'); process.exit(1)"`,
      globs: ["src/**/*.ts"],
      failOnError: true,
    },
  ]);
  const result = await checks.run(["src/tools/bash.ts"], { cwd });
  assert.ok(result);
  assert.equal(result!.failed, true);
  assert.match(result!.text, /fail: failed/);
  assert.match(result!.text, /boom/);

  const skipped = await checks.run(["README.md"], { cwd });
  assert.equal(skipped, undefined);
});

test("changedFiles understands patch headers", () => {
  const patch = [
    "*** Begin Patch",
    "*** Add File: a.txt",
    "+a",
    "*** Delete File: b.txt",
    "*** End Patch",
  ].join("\n");
  assert.deepEqual(changedFiles("apply_patch", { patch }), ["a.txt", "b.txt"]);
  assert.deepEqual(changedFiles("write", { path: "c.txt" }), ["c.txt"]);
  assert.deepEqual(changedFiles("bash", { command: "ls" }), []);
});

test("hooks with exit code 2 block and other failures only advise", async () => {
  const cwd = tempDir("justcode-hooks-");
  const blocker = new HookRunner([
    {
      event: "PreToolUse",
      matcher: "write",
      command: `"${process.execPath}" -e "process.exit(2)"`,
    },
  ]);
  const blocked = await blocker.run("PreToolUse", { cwd, tool: "write" });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.output, /Blocked by hook/);

  const advisory = new HookRunner([
    {
      event: "PostToolUse",
      command: `"${process.execPath}" -e "console.error('lint says no'); process.exit(3)"`,
    },
  ]);
  const advised = await advisory.run("PostToolUse", { cwd, tool: "edit" });
  assert.equal(advised.blocked, false);
  assert.match(advised.output, /lint says no/);
});

test("skills load SKILL.md frontmatter and expose an index", () => {
  const cwd = tempDir("justcode-skills-");
  const directory = path.join(cwd, ".justcode", "skills", "review");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path.join(directory, "SKILL.md"),
    [
      "---",
      "name: code-review",
      "description: Review a change for bugs",
      "allowed-tools: read, grep, bash",
      "---",
      "",
      "Read the diff and report concrete problems.",
    ].join("\n"),
  );

  const registry = new SkillRegistry(cwd, defaultConfig());
  const skill = registry.get("code-review");
  assert.ok(skill);
  assert.equal(skill!.description, "Review a change for bugs");
  assert.deepEqual(skill!.allowedTools, ["read", "grep", "bash"]);
  assert.match(skill!.body, /Read the diff/);
  assert.match(registry.promptIndex(), /code-review: Review a change for bugs/);
});
