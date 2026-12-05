import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BudgetManager } from "../src/budget.ts";
import { defaultConfig } from "../src/config.ts";
import { Provider } from "../src/provider.ts";
import { Session } from "../src/session.ts";
import { todoTool } from "../src/tools/todo.ts";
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

test("todo lists are scoped to a session and survive a reload", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-todos-"));
  const config = defaultConfig();
  const session = Session.create(cwd, "test-model");
  const other = Session.create(cwd, "test-model");

  await todoTool.execute(
    { action: "add", text: "inspect the parser" },
    { cwd, config, services: { session } },
  );

  assert.deepEqual(session.todos, [
    { id: 1, text: "inspect the parser", status: "pending" },
  ]);
  assert.deepEqual(other.todos, []);
  assert.deepEqual(Session.load(session.id).todos, session.todos);
  assert.deepEqual(Session.load(other.id).todos, []);
});

test("records Anthropic cache tokens in the prompt total", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-cache-"));
  const session = Session.create(cwd, "test-model");
  session.addUsage({
    input_tokens: 100,
    cache_read_input_tokens: 50,
    cache_creation_input_tokens: 25,
    output_tokens: 10,
  });
  assert.equal(session.inputTokens, 175);
  assert.equal(session.outputTokens, 10);
  assert.equal(session.cacheReadTokens, 50);
  assert.equal(session.cacheWriteTokens, 25);
  assert.equal(session.lastPromptTokens, 175);
  assert.equal(session.contextTokens(), 175);
});

test("absorbUsage adds a subagent's totals without changing the context meter", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-child-"));
  const parent = Session.create(cwd, "test-model");
  parent.addUsage({ prompt_tokens: 100, completion_tokens: 10 });
  const child = new Session({ cwd, model: "test-model", persist: false });
  child.addUsage({
    prompt_tokens: 40,
    completion_tokens: 5,
    prompt_tokens_details: { cached_tokens: 20 },
  });
  parent.absorbUsage(child);
  assert.equal(parent.inputTokens, 140);
  assert.equal(parent.outputTokens, 15);
  assert.equal(parent.cacheReadTokens, 20);
  assert.equal(parent.lastPromptTokens, 100);
  assert.equal(parent.contextTokens(), 100);
});

test("ephemeral sessions never write messages to SQLite", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-ephemeral-"));
  const session = new Session({ cwd, model: "test-model", persist: false });
  session.addMessage({ role: "user", content: "child only" });
  session.save();
  assert.equal(
    Session.list(100).some((entry) => entry.id === session.id),
    false,
  );
});

test("compaction uses the provider's reported prompt size", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-context-"));
  const session = Session.create(cwd, "test-model");
  for (let i = 0; i < 10; i++) {
    session.addMessage({ role: "user", content: "short" });
  }
  const config = defaultConfig();
  config.contextWindow = 1000;
  config.compactAt = 0.5;
  config.maxTokens = 100;
  assert.equal(session.shouldCompact(config), false);
  session.addUsage({ prompt_tokens: 900, completion_tokens: 10 });
  assert.equal(session.shouldCompact(config), true);
  assert.equal(session.contextTokens(), 900);
});

test("compaction trusts a small reported prompt size over a large estimate", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-context-small-"));
  const session = Session.create(cwd, "test-model");
  for (let i = 0; i < 20; i++) {
    session.addMessage({ role: "user", content: "x".repeat(2000) });
  }
  const config = defaultConfig();
  config.contextWindow = 1000;
  config.compactAt = 0.5;
  config.maxTokens = 100;
  assert.ok(session.estimatedTokens() > 400);
  session.addUsage({ prompt_tokens: 100, completion_tokens: 10 });
  assert.equal(session.shouldCompact(config), false);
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

test("sessions can be renamed, exported, and deleted", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-session-manage-"));
  const session = Session.create(cwd, "test-model");
  session.addMessage({ role: "user", content: "explain the parser" });
  session.addMessage({
    role: "assistant",
    content: "It parses tokens.",
    reasoning: "consider the grammar",
    tool_calls: [
      {
        id: "call_1",
        type: "function",
        function: { name: "read", arguments: '{"path":"src/parser.ts"}' },
      },
    ],
  });
  session.addMessage({
    role: "tool",
    tool_call_id: "call_1",
    content: "export const parser = true;",
  });
  session.save();

  Session.rename(session.id, "Parser notes");
  assert.equal(Session.load(session.id).title, "Parser notes");

  const markdown = Session.exportMarkdown(session.id);
  assert.match(markdown, /^# Parser notes/m);
  assert.match(markdown, /explain the parser/);
  assert.match(markdown, /It parses tokens\./);
  assert.match(markdown, /consider the grammar/);
  assert.match(markdown, /Tool call: read/);
  assert.match(markdown, /export const parser = true;/);

  assert.equal(Session.delete(session.id), true);
  assert.throws(() => Session.load(session.id), /Session not found/);
  assert.equal(Session.delete(session.id), false);
});

test("compaction drops context without calling the model when the budget is exhausted", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-compact-budget-"));
  const provider = providerFor("http://127.0.0.1:1/v1");
  const session = Session.create(cwd, "test-model");
  for (let i = 0; i < 20; i++) {
    session.addMessage({ role: "user", content: `message ${i} `.repeat(50) });
  }

  const config = defaultConfig();
  config.budget.sessionUsd = 0.000001;
  const budget = new BudgetManager(config, () => ({ input: 1, output: 1 }), [
    "test-model",
  ]);

  const compacted = await session.compact(provider, config, undefined, budget);
  assert.equal(compacted, true);
  assert.match(session.messages[0].content ?? "", /dropped/);
  assert.equal(budget.snapshot().spent_usd, 0);
});
