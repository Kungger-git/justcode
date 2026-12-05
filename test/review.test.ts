import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { collectReview, inGitRepository, reviewPrompt } from "../src/review.ts";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function repository(): string {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-review-"));
  git(cwd, ["init", "-b", "main"]);
  git(cwd, ["config", "user.email", "test@example.com"]);
  git(cwd, ["config", "user.name", "Test"]);
  writeFileSync(path.join(cwd, "src.ts"), "export const value = 1;\n");
  git(cwd, ["add", "src.ts"]);
  git(cwd, ["commit", "-m", "initial"]);
  return cwd;
}

test("collects unstaged changes and builds a review prompt", () => {
  const cwd = repository();
  try {
    writeFileSync(path.join(cwd, "src.ts"), "export const value = 2;\n");
    const bundle = collectReview(cwd);
    assert.equal(bundle.empty, false);
    assert.match(bundle.command, /git diff HEAD/);
    assert.match(bundle.status, /src\.ts/);
    assert.match(bundle.diff, /-export const value = 1/);
    assert.match(bundle.diff, /\+export const value = 2/);
    const prompt = reviewPrompt(bundle);
    assert.match(prompt, /Do not modify files/);
    assert.match(prompt, /blocking, important, nit/);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("staged reviews ignore unstaged edits", () => {
  const cwd = repository();
  try {
    writeFileSync(path.join(cwd, "src.ts"), "export const value = 2;\n");
    git(cwd, ["add", "src.ts"]);
    writeFileSync(path.join(cwd, "src.ts"), "export const value = 3;\n");
    const staged = collectReview(cwd, { staged: true });
    assert.match(staged.command, /--cached/);
    assert.match(staged.diff, /\+export const value = 2/);
    assert.doesNotMatch(staged.diff, /value = 3/);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("reviews against a base ref and rejects unknown refs", () => {
  const cwd = repository();
  try {
    git(cwd, ["checkout", "-b", "feature"]);
    writeFileSync(path.join(cwd, "src.ts"), "export const value = 9;\n");
    git(cwd, ["commit", "-am", "feature change"]);
    const bundle = collectReview(cwd, { base: "main" });
    assert.match(bundle.command, /main\.\.\.HEAD/);
    assert.match(bundle.diff, /value = 9/);
    assert.throws(() => collectReview(cwd, { base: "nope" }), /Unknown git ref/);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("reports an empty review and rejects non-repositories", () => {
  const cwd = repository();
  const outside = mkdtempSync(path.join(tmpdir(), "justcode-review-none-"));
  try {
    const empty = collectReview(cwd);
    assert.equal(empty.empty, true);
    assert.match(empty.text, /nothing to review/i);
    assert.equal(inGitRepository(cwd), true);
    assert.equal(inGitRepository(outside), false);
    assert.throws(() => collectReview(outside), /Not inside a git repository/);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
