import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Agent } from "../src/agent.ts";
import { defaultConfig } from "../src/config.ts";
import { PermissionManager } from "../src/permissions.ts";
import { buildSystemPrompt, instructionFiles } from "../src/prompt.ts";
import { Provider } from "../src/provider.ts";
import { Session } from "../src/session.ts";
import { createTools } from "../src/tools/index.ts";
import { startMockServer } from "./mock-server.ts";

process.env.XDG_DATA_HOME = mkdtempSync(path.join(tmpdir(), "justcode-prompt-data-"));

test("the system prompt lists every built-in tool", () => {
  const prompt = buildSystemPrompt("/tmp", defaultConfig(), false, "test-model");
  for (const tool of [
    "read",
    "write",
    "edit",
    "multiedit",
    "apply_patch",
    "bash",
    "bash_output",
    "bash_kill",
    "grep",
    "glob",
    "ls",
    "webfetch",
    "websearch",
    "skill",
    "task",
    "todo",
    "ask_user",
    "tool_search",
  ]) {
    assert.match(prompt, new RegExp(`- ${tool}:`), tool);
  }
});

test("nested, global, and local AGENTS.md files are all included in order", () => {
  const previous = process.env.XDG_CONFIG_HOME;
  const previousHome = process.env.HOME;
  const home = mkdtempSync(path.join(tmpdir(), "justcode-prompt-home-"));
  const root = path.join(home, "root");
  mkdirSync(root, { recursive: true });
  process.env.XDG_CONFIG_HOME = home;
  process.env.HOME = home;
  try {
    const repo = path.join(root, "repo");
    const nested = path.join(repo, "packages", "api");
    mkdirSync(nested, { recursive: true });
    mkdirSync(path.join(home, "justcode"), { recursive: true });
    writeFileSync(path.join(home, "justcode", "AGENTS.md"), "GLOBAL RULE\n");
    writeFileSync(path.join(home, "justcode", "AGENTS.local.md"), "GLOBAL LOCAL\n");
    writeFileSync(path.join(repo, "AGENTS.md"), "REPO RULE\n");
    writeFileSync(path.join(repo, "AGENTS.local.md"), "REPO LOCAL\n");
    writeFileSync(path.join(nested, "AGENTS.md"), "NESTED RULE\n");

    const files = instructionFiles(nested);
    assert.deepEqual(
      files.map((file) => path.relative(home, file)),
      [
        path.join("justcode", "AGENTS.md"),
        path.join("justcode", "AGENTS.local.md"),
        path.relative(home, path.join(repo, "AGENTS.md")),
        path.relative(home, path.join(repo, "AGENTS.local.md")),
        path.relative(home, path.join(nested, "AGENTS.md")),
      ].map((file) => path.normalize(file)),
    );

    const prompt = buildSystemPrompt(nested, defaultConfig(), false, "test-model");
    const globalAt = prompt.indexOf("GLOBAL RULE");
    const repoAt = prompt.indexOf("REPO RULE");
    const localAt = prompt.indexOf("REPO LOCAL");
    const nestedAt = prompt.indexOf("NESTED RULE");
    assert.ok(globalAt >= 0 && repoAt > globalAt);
    assert.ok(localAt > repoAt && nestedAt > localAt);
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("local system prompts can truncate long project instructions", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-prompt-local-"));
  try {
    writeFileSync(path.join(cwd, "AGENTS.md"), "RULE ".repeat(1000));
    const prompt = buildSystemPrompt(cwd, defaultConfig(), false, "local-model", {
      compactTools: true,
      maxInstructionsChars: 100,
    });
    assert.match(prompt, /truncated to fit the local model context window/);
    assert.ok(prompt.length < 5000);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("project instructions are re-sent after compaction", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-prompt-compact-"));
  writeFileSync(path.join(cwd, "AGENTS.md"), "Always mention the instruction file.\n");
  const server = await startMockServer([
    { content: "first" },
    { content: "summary of earlier work" },
    { content: "second" },
  ]);
  try {
    const config = defaultConfig();
    config.baseUrl = server.baseUrl;
    config.yolo = true;
    config.maxTokens = 512;
    const provider = new Provider({
      baseUrl: server.baseUrl,
      apiKey: "test",
      model: "test-model",
      maxTokens: 512,
      temperature: 0,
      maxRetries: 0,
    });
    const session = Session.create(cwd, "test-model");
    const agent = new Agent({
      provider,
      tools: createTools(),
      permissions: new PermissionManager(config, false),
      session,
      config,
      ui: { onText() {} },
    });

    await agent.run("first task");
    const first = JSON.parse(server.bodies.at(-1) ?? "{}") as {
      messages?: Array<{ role: string; content: string }>;
    };
    assert.match(first.messages?.[0]?.content ?? "", /Always mention the instruction file/);

    for (let index = 0; index < 30; index++) {
      session.addMessage({ role: "user", content: `step ${index} ${"x".repeat(300)}` });
      session.addMessage({ role: "assistant", content: `ok ${index} ${"y".repeat(300)}` });
    }
    await session.compact(provider, config);
    await agent.run("after compaction");
    const after = JSON.parse(server.bodies.at(-1) ?? "{}") as {
      messages?: Array<{ role: string; content: string }>;
    };
    assert.match(after.messages?.[0]?.content ?? "", /Always mention the instruction file/);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
