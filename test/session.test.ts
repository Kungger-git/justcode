import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import { Provider } from "../src/provider.ts";
import { Session } from "../src/session.ts";
import { startMockServer } from "./mock-server.ts";

process.env.XDG_DATA_HOME = mkdtempSync(path.join(tmpdir(), "justcode-session-"));

function providerFor(baseUrl: string): Provider {
  return new Provider({
    baseUrl,
    apiKey: "test",
    model: "test-model",
    maxTokens: 512,
    temperature: 0,
    maxRetries: 0,
  });
}

test("sessions persist and reload", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-cwd-"));
  const session = Session.create(cwd, "test-model");
  session.addMessage({ role: "user", content: "hello there" });
  session.addMessage({ role: "assistant", content: "hi" });
  session.save();

  const loaded = Session.load(session.id);
  assert.equal(loaded.id, session.id);
  assert.equal(loaded.title, "hello there");
  assert.deepEqual(loaded.messages, [
    { role: "user", content: "hello there" },
    { role: "assistant", content: "hi" },
  ]);
  assert.equal(Session.latest(cwd)?.id, session.id);
});

test("fork copies a session without mutating the original", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-fork-"));
  const session = Session.create(cwd, "test-model");
  session.addMessage({ role: "user", content: "keep this" });
  session.addMessage({ role: "assistant", content: "sure" });
  session.save();

  const fork = Session.fork(session.id);
  assert.notEqual(fork.id, session.id);
  assert.equal(fork.title, "keep this (fork)");
  assert.equal(fork.cwd, cwd);
  assert.equal(fork.model, "test-model");
  assert.deepEqual(fork.messages, session.messages);

  fork.addMessage({ role: "user", content: "only in the fork" });
  fork.save();
  const reloaded = Session.load(fork.id);
  assert.equal(reloaded.messages.length, 3);
  assert.equal(Session.load(session.id).messages.length, 2);
});

test("records per-turn usage and clears it on reset", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-turns-"));
  const session = Session.create(cwd, "test-model");
  const first = session.recordTurn({
    model: "test-model",
    inputTokens: 100,
    outputTokens: 20,
    cost: 0.01,
    durationMs: 50,
  });
  const second = session.recordTurn({
    model: "test-model",
    inputTokens: 200,
    outputTokens: 40,
    durationMs: 75,
  });

  assert.equal(first.index, 1);
  assert.equal(second.index, 2);
  const turns = session.recentTurns(10);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].index, 2);
  assert.equal(turns[0].inputTokens, 200);
  assert.equal(turns[0].cost, undefined);
  assert.equal(turns[1].cost, 0.01);

  session.reset();
  assert.deepEqual(session.recentTurns(10), []);
});

test("loading a session fills cancelled results for unmatched tool calls", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-cancel-"));
  const session = Session.create(cwd, "test-model");
  session.addMessage({ role: "user", content: "do two things" });
  session.addMessage({
    role: "assistant",
    content: "",
    tool_calls: [
      {
        id: "call_1",
        type: "function",
        function: { name: "read", arguments: '{"path":"a.txt"}' },
      },
      {
        id: "call_2",
        type: "function",
        function: { name: "read", arguments: '{"path":"b.txt"}' },
      },
    ],
  });
  session.addMessage({ role: "tool", content: "a", tool_call_id: "call_1" });
  session.save();

  const loaded = Session.load(session.id);
  const results = loaded.messages.filter(
    (message) => message.role === "tool" && message.tool_call_id === "call_2",
  );
  assert.equal(results.length, 1);
  assert.match(results[0].content ?? "", /cancelled/i);
});

test("compaction summarizes older messages and keeps recent ones", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-compact-"));
  const server = await startMockServer([{ content: "The user asked to fix tests; a.ts was edited." }]);
  try {
    const session = Session.create(cwd, "test-model");
    for (let i = 0; i < 30; i++) {
      session.addMessage({ role: "user", content: `step ${i} ` + "x".repeat(400) });
      session.addMessage({ role: "assistant", content: `ok ${i} ` + "y".repeat(400) });
    }

    const config = defaultConfig();
    config.contextWindow = 6000;
    config.compactAt = 0.5;
    config.maxTokens = 512;

    assert.equal(session.shouldCompact(config), true);
    const compacted = await session.compact(providerFor(server.baseUrl), config);
    assert.equal(compacted, true);
    assert.equal(session.messages.length, 9);
    assert.match(session.messages[0].content ?? "", /Summary of the earlier conversation/);
    assert.match(session.messages[0].content ?? "", /fix tests/);
    assert.equal(session.messages.at(-1)?.role, "assistant");
  } finally {
    await server.close();
  }
});

test("compaction falls back to dropping messages when the model fails", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-compact-fail-"));
  const provider = providerFor("http://127.0.0.1:1/v1");
  const session = Session.create(cwd, "test-model");
  for (let i = 0; i < 20; i++) {
    session.addMessage({ role: "user", content: `message ${i} `.repeat(50) });
  }

  const config = defaultConfig();
  const compacted = await session.compact(provider, config);
  assert.equal(compacted, true);
  assert.match(session.messages[0].content ?? "", /dropped/);
  assert.equal(session.messages.length, 9);
});
