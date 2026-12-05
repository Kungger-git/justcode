import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CheckpointManager, formatCheckpoint, formatRewind } from "../src/checkpoints.ts";
import { Session } from "../src/session.ts";
import { snapshotTodos, resetTodos } from "../src/tools/todo.ts";

process.env.XDG_DATA_HOME = mkdtempSync(path.join(tmpdir(), "justcode-cp-data-"));

function workspace(): string {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-cp-ws-"));
  return cwd;
}

test("auto checkpoints capture file pre-images and rewind restores them", async () => {
  const cwd = workspace();
  writeFileSync(path.join(cwd, "existing.txt"), "before\n");
  const session = Session.create(cwd, "test-model");
  const manager = new CheckpointManager(session);

  manager.beginTurn("change files");
  await manager.ready();
  session.addMessage({ role: "user", content: "change files" });

  manager.captureFile("new.txt");
  writeFileSync(path.join(cwd, "new.txt"), "created\n");

  manager.captureFile("existing.txt");
  writeFileSync(path.join(cwd, "existing.txt"), "after\n");

  session.addMessage({ role: "assistant", content: "done" });
  session.inputTokens = 500;
  session.outputTokens = 50;

  const checkpoints = manager.history(10);
  assert.equal(checkpoints.length, 1);
  assert.equal(checkpoints[0].kind, "auto");
  assert.equal(checkpoints[0].fileCount, 2);
  assert.equal(checkpoints[0].partial, true);

  const result = await manager.rewind(checkpoints[0].id);
  assert.equal(existsSync(path.join(cwd, "new.txt")), false);
  assert.equal(readFileSync(path.join(cwd, "existing.txt"), "utf8"), "before\n");
  assert.equal(session.messages.length, 0);
  assert.equal(session.inputTokens, 0);
  assert.equal(session.outputTokens, 0);
  assert.deepEqual(result.removedFiles, ["new.txt"]);
  assert.deepEqual(result.restoredFiles, ["existing.txt"]);

  const remaining = manager.history(10);
  assert.equal(remaining.length, 2);
  assert.equal(remaining[0].id, result.preRewindId);
  assert.equal(remaining[0].kind, "rewind");
  assert.equal(remaining[1].id, checkpoints[0].id);
  assert.equal(remaining[1].kind, "auto");
});

test("rewinding a pre-rewind checkpoint reverses the rewind", async () => {
  const cwd = workspace();
  writeFileSync(path.join(cwd, "existing.txt"), "before\n");
  const session = Session.create(cwd, "test-model");
  const manager = new CheckpointManager(session);

  manager.beginTurn("change");
  await manager.ready();
  session.addMessage({ role: "user", content: "change" });
  manager.captureFile("existing.txt");
  writeFileSync(path.join(cwd, "existing.txt"), "after\n");
  session.addMessage({ role: "assistant", content: "done" });
  session.inputTokens = 100;

  const checkpoint = manager.history(1)[0];
  const first = await manager.rewind(checkpoint.id);
  assert.equal(readFileSync(path.join(cwd, "existing.txt"), "utf8"), "before\n");
  assert.equal(session.messages.length, 0);

  await manager.rewind(first.preRewindId);
  assert.equal(readFileSync(path.join(cwd, "existing.txt"), "utf8"), "after\n");
  assert.equal(session.messages.length, 2);
  assert.equal(session.inputTokens, 100);
});

test("manual checkpoints cover files changed by later turns", async () => {
  const cwd = workspace();
  writeFileSync(path.join(cwd, "data.txt"), "v1\n");
  const session = Session.create(cwd, "test-model");
  const manager = new CheckpointManager(session);

  const manual = manager.manual("baseline");
  assert.equal(manual.kind, "manual");

  manager.beginTurn("edit data");
  await manager.ready();
  session.addMessage({ role: "user", content: "edit data" });
  manager.captureFile("data.txt");
  writeFileSync(path.join(cwd, "data.txt"), "v2\n");

  const result = await manager.rewind(manual.id);
  assert.equal(readFileSync(path.join(cwd, "data.txt"), "utf8"), "v1\n");
  assert.deepEqual(result.restoredFiles, ["data.txt"]);
});

test("checkpoint snapshots include todo state", () => {
  const cwd = workspace();
  const session = Session.create(cwd, "test-model");
  const manager = new CheckpointManager(session);

  resetTodos();
  const db = snapshotTodos();
  assert.deepEqual(db, []);

  const checkpoint = session.createCheckpoint({
    kind: "manual",
    label: "todos",
    todos: [{ id: 1, text: "keep me", status: "pending" }],
  });
  assert.equal(checkpoint.todos.length, 1);
  assert.deepEqual(session.getCheckpoint(checkpoint.id)?.todos, [
    { id: 1, text: "keep me", status: "pending" },
  ]);
});

test("clean git rewind reverts bash changes and is reversible", async () => {
  const cwd = workspace();
  writeFileSync(path.join(cwd, "a.txt"), "v1\n");
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd });
    execFileSync("git", ["config", "user.name", "Test"], { cwd });
    execFileSync("git", ["add", "."], { cwd });
    execFileSync("git", ["commit", "-qm", "init"], { cwd });
  } catch {
    return; // git is unavailable; the non-git path is covered elsewhere.
  }

  const session = Session.create(cwd, "test-model");
  const manager = new CheckpointManager(session);
  manager.beginTurn("bash edits");
  await manager.ready();
  session.addMessage({ role: "user", content: "bash edits" });

  // Simulate changes made by bash: no captureFile calls.
  writeFileSync(path.join(cwd, "a.txt"), "v2\n");
  writeFileSync(path.join(cwd, "b.txt"), "new\n");

  const checkpoint = manager.history(1)[0];
  assert.equal(checkpoint.gitClean, true);
  const preview = await manager.previewRewind(checkpoint.id);
  assert.deepEqual(preview.files, ["a.txt", "b.txt"]);
  const result = await manager.rewind(checkpoint.id);
  assert.equal(readFileSync(path.join(cwd, "a.txt"), "utf8"), "v1\n");
  assert.equal(existsSync(path.join(cwd, "b.txt")), false);

  await manager.rewind(result.preRewindId);
  assert.equal(readFileSync(path.join(cwd, "a.txt"), "utf8"), "v2\n");
  assert.equal(readFileSync(path.join(cwd, "b.txt"), "utf8"), "new\n");
});

test("checkpoint formatting is readable", () => {
  const summary = {
    id: 7,
    sessionId: "ses_test",
    label: "fix parser",
    kind: "auto" as const,
    createdAt: new Date("2026-12-03T12:34:56.000Z").getTime(),
    messageIndex: 4,
    inputTokens: 100,
    outputTokens: 20,
    fileCount: 2,
    partial: true,
    gitClean: false,
  };
  const line = formatCheckpoint(summary);
  assert.match(line, /#7/);
  assert.match(line, /12:34:56/);
  assert.match(line, /fix parser/);
  assert.match(line, /2 files/);
  assert.match(line, /partial/);

  const text = formatRewind({
    checkpoint: summary,
    preRewindId: 8,
    restoredFiles: ["a.txt"],
    removedFiles: ["b.txt"],
    warnings: ["careful"],
    partial: true,
  });
  assert.match(text, /#7/);
  assert.match(text, /1 file restored/);
  assert.match(text, /#8/);
});

test("unsafe or symlinked targets are skipped", async () => {
  const cwd = workspace();
  writeFileSync(path.join(cwd, "real.txt"), "real\n");
  const session = Session.create(cwd, "test-model");
  const manager = new CheckpointManager(session);

  manager.beginTurn("edit outside");
  await manager.ready();
  manager.captureFile("/etc/passwd");
  manager.captureFile("..");

  const checkpoint = manager.history(1)[0];
  assert.equal(checkpoint.fileCount, 0);
  assert.equal(checkpoint.partial, true);
});

test("checkpoint rows are scoped to their session", () => {
  const cwd = workspace();
  mkdirSync(path.join(cwd, "sub"));
  const first = Session.create(cwd, "model-a");
  const second = Session.create(cwd, "model-b");
  const a = first.createCheckpoint({ kind: "manual", label: "a" });
  assert.equal(first.getCheckpoint(a.id)?.label, "a");
  assert.equal(second.getCheckpoint(a.id), undefined);
  assert.equal(second.listCheckpoints(10).length, 0);
});
