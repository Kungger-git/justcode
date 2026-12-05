import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import type { WorktreeConfig } from "../src/config.ts";
import {
  branchFor,
  createWorktree,
  findWorktree,
  listWorktrees,
  removeWorktree,
  worktreePath,
} from "../src/worktree.ts";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function repository(): string {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-worktree-"));
  git(cwd, ["init", "-b", "main"]);
  git(cwd, ["config", "user.email", "test@example.com"]);
  git(cwd, ["config", "user.name", "Test"]);
  writeFileSync(path.join(cwd, "README.md"), "hello\n");
  git(cwd, ["add", "README.md"]);
  git(cwd, ["commit", "-m", "initial"]);
  return cwd;
}

function worktreeConfig(): WorktreeConfig {
  return { ...defaultConfig().worktree, dir: ".worktrees", branchPrefix: "jc/" };
}

test("creates, finds, and removes a worktree on a prefixed branch", () => {
  const cwd = repository();
  const config = worktreeConfig();
  try {
    assert.equal(branchFor(config, "feature one"), "jc/feature-one");
    assert.equal(worktreePath(cwd, config, "feature"), path.join(cwd, ".worktrees", "feature"));

    const created = createWorktree(cwd, config, "feature");
    assert.equal(created.name, "feature");
    assert.equal(created.branch, "jc/feature");
    assert.equal(created.main, false);
    assert.equal(created.current, false);
    assert.ok(created.path.endsWith(path.join(".worktrees", "feature")));

    const listed = listWorktrees(cwd, config);
    assert.equal(listed.filter((entry) => entry.main).length, 1);
    assert.ok(listed.some((entry) => entry.name === "feature"));

    const found = findWorktree(cwd, config, "feature");
    assert.equal(found?.path, created.path);

    const removed = removeWorktree(cwd, config, "feature");
    assert.equal(removed.path, created.path);
    assert.equal(findWorktree(cwd, config, "feature"), undefined);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("refuses to remove the main worktree and rejects invalid names", () => {
  const cwd = repository();
  const config = worktreeConfig();
  try {
    const main = listWorktrees(cwd, config).find((entry) => entry.main);
    assert.ok(main);
    assert.throws(() => removeWorktree(cwd, config, main.name), /main worktree/);
    assert.throws(() => worktreePath(cwd, config, ".."), /must contain letters/);
    assert.equal(findWorktree(cwd, config, "missing"), undefined);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("dirty worktrees require --force to remove", () => {
  const cwd = repository();
  const config = worktreeConfig();
  try {
    const created = createWorktree(cwd, config, "dirty");
    writeFileSync(path.join(created.path, "untracked.txt"), "work in progress\n");
    assert.throws(() => removeWorktree(cwd, config, "dirty"), /uncommitted changes/);
    const removed = removeWorktree(cwd, config, "dirty", true);
    assert.equal(removed.name, "dirty");
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
