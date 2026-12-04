import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Agent } from "../src/agent.ts";
import type { AgentUI } from "../src/agent.ts";
import { CheckpointManager } from "../src/checkpoints.ts";
import { defaultConfig } from "../src/config.ts";
import { PermissionManager } from "../src/permissions.ts";
import { Provider } from "../src/provider.ts";
import { Session } from "../src/session.ts";
import type { TurnUsage } from "../src/session.ts";
import { createTools } from "../src/tools/index.ts";
import { startMockServer } from "./mock-server.ts";

process.env.XDG_DATA_HOME = mkdtempSync(path.join(tmpdir(), "justcode-data-"));

function workspace(): string {
  return mkdtempSync(path.join(tmpdir(), "justcode-ws-"));
}

function configFor(baseUrl: string) {
  const config = defaultConfig();
  config.baseUrl = baseUrl;
  config.yolo = true;
  config.maxTokens = 512;
  return config;
}

function uiFor(texts: string[], toolsSeen: string[]): AgentUI {
  return {
    onText(text) {
      texts.push(text);
    },
    onToolStart(_id, name) {
      toolsSeen.push(name);
    },
  };
}

test("agent executes a tool call and returns the final answer", async () => {
  const cwd = workspace();
  const server = await startMockServer([
    {
      toolCalls: [
        {
          id: "call_1",
          name: "write",
          arguments: JSON.stringify({ path: "out.txt", content: "hello from tool\n" }),
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    },
    { content: "Created out.txt. Done.", usage: { prompt_tokens: 120, completion_tokens: 10 } },
  ]);

  try {
    const config = configFor(server.baseUrl);
    const provider = new Provider({
      baseUrl: config.baseUrl,
      apiKey: "test",
      model: config.model,
      maxTokens: config.maxTokens,
      temperature: 0,
      maxRetries: 0,
    });
    const session = Session.create(cwd, config.model);
    const texts: string[] = [];
    const toolsSeen: string[] = [];
    const agent = new Agent({
      provider,
      tools: createTools(),
      permissions: new PermissionManager(config, false),
      session,
      config,
      ui: uiFor(texts, toolsSeen),
    });

    await agent.run("create out.txt");

    assert.equal(readFileSync(path.join(cwd, "out.txt"), "utf8"), "hello from tool\n");
    assert.deepEqual(toolsSeen, ["write"]);
    assert.equal(texts.join(""), "Created out.txt. Done.");
    assert.equal(session.inputTokens, 220);
    assert.equal(session.outputTokens, 30);
    assert.equal(server.requests, 2);
    assert.equal(session.messages.at(-1)?.role, "assistant");
  } finally {
    await server.close();
  }
});

test("agent reports per-turn token usage and cost", async () => {
  const cwd = workspace();
  const server = await startMockServer([
    {
      toolCalls: [
        {
          id: "call_1",
          name: "write",
          arguments: JSON.stringify({ path: "out.txt", content: "hello\n" }),
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    },
    { content: "Done.", usage: { prompt_tokens: 120, completion_tokens: 10 } },
  ]);

  try {
    const config = configFor(server.baseUrl);
    const provider = new Provider({
      baseUrl: config.baseUrl,
      apiKey: "test",
      model: config.model,
      maxTokens: 512,
      temperature: 0,
      maxRetries: 0,
    });
    const session = Session.create(cwd, config.model);
    const turns: TurnUsage[] = [];
    const agent = new Agent({
      provider,
      tools: createTools(),
      permissions: new PermissionManager(config, false),
      session,
      config,
      pricing: { input: 1, output: 2 },
      ui: {
        onText() {},
        onTurnUsage(usage) {
          turns.push(usage);
        },
      },
    });

    await agent.run("create out.txt");

    assert.equal(turns.length, 1);
    assert.equal(turns[0].index, 1);
    assert.equal(turns[0].inputTokens, 220);
    assert.equal(turns[0].outputTokens, 30);
    assert.ok(Math.abs((turns[0].cost ?? 0) - 0.00028) < 1e-9);
    assert.equal(session.recentTurns(10)[0].index, 1);
  } finally {
    await server.close();
  }
});

test("agent checkpoints a turn and rewinds the change", async () => {
  const cwd = workspace();
  writeFileSync(path.join(cwd, "note.txt"), "original\n");
  const server = await startMockServer([
    {
      toolCalls: [
        {
          id: "call_1",
          name: "write",
          arguments: JSON.stringify({ path: "note.txt", content: "changed\n" }),
        },
      ],
    },
    { content: "Updated note.txt." },
  ]);

  try {
    const config = configFor(server.baseUrl);
    const provider = new Provider({
      baseUrl: config.baseUrl,
      apiKey: "test",
      model: config.model,
      maxTokens: 512,
      temperature: 0,
      maxRetries: 0,
    });
    const session = Session.create(cwd, config.model);
    const checkpoints = new CheckpointManager(session);
    const agent = new Agent({
      provider,
      tools: createTools(),
      permissions: new PermissionManager(config, false),
      session,
      config,
      checkpoints,
      ui: { onText() {} },
    });

    await agent.run("change note.txt");
    assert.equal(readFileSync(path.join(cwd, "note.txt"), "utf8"), "changed\n");

    const list = checkpoints.history(10);
    assert.equal(list.length, 1);
    assert.equal(list[0].fileCount, 1);

    checkpoints.rewind(list[0].id);
    assert.equal(readFileSync(path.join(cwd, "note.txt"), "utf8"), "original\n");
    assert.equal(session.messages.length, 0);
  } finally {
    await server.close();
  }
});

test("agent reports unknown tools back to the model", async () => {
  const cwd = workspace();
  const server = await startMockServer([
    { toolCalls: [{ id: "call_9", name: "nope", arguments: "{}" }] },
    { content: "Recovered." },
  ]);

  try {
    const config = configFor(server.baseUrl);
    const provider = new Provider({
      baseUrl: config.baseUrl,
      apiKey: "test",
      model: config.model,
      maxTokens: 512,
      temperature: 0,
      maxRetries: 0,
    });
    const session = Session.create(cwd, config.model);
    const agent = new Agent({
      provider,
      tools: createTools(),
      permissions: new PermissionManager(config, false),
      session,
      config,
      ui: uiFor([], []),
    });

    await agent.run("do it");
    const toolMessage = session.messages.find((message) => message.role === "tool");
    assert.match(toolMessage?.content ?? "", /unknown tool "nope"/);
  } finally {
    await server.close();
  }
});

test("plan mode blocks write tools", async () => {
  const cwd = workspace();
  const server = await startMockServer([
    {
      toolCalls: [
        {
          id: "call_1",
          name: "write",
          arguments: JSON.stringify({ path: "blocked.txt", content: "no" }),
        },
      ],
    },
    { content: "I cannot write in plan mode." },
  ]);

  try {
    const config = configFor(server.baseUrl);
    const provider = new Provider({
      baseUrl: config.baseUrl,
      apiKey: "test",
      model: config.model,
      maxTokens: 512,
      temperature: 0,
      maxRetries: 0,
    });
    const session = Session.create(cwd, config.model);
    const agent = new Agent({
      provider,
      tools: createTools(),
      permissions: new PermissionManager(config, true),
      session,
      config,
      ui: uiFor([], []),
    });

    await agent.run("write a file");
    const toolMessage = session.messages.find((message) => message.role === "tool");
    assert.match(toolMessage?.content ?? "", /plan mode/);
    assert.throws(() => readFileSync(path.join(cwd, "blocked.txt"), "utf8"));
  } finally {
    await server.close();
  }
});

test("cancelling mid-tool leaves every tool call with a result", async () => {
  const cwd = workspace();
  const server = await startMockServer([
    {
      toolCalls: [
        { id: "call_1", name: "slow", arguments: "{}" },
        { id: "call_2", name: "slow", arguments: "{}" },
      ],
    },
    { content: "Recovered after the cancel." },
  ]);

  try {
    const config = configFor(server.baseUrl);
    const provider = new Provider({
      baseUrl: config.baseUrl,
      apiKey: "test",
      model: config.model,
      maxTokens: 512,
      temperature: 0,
      maxRetries: 0,
    });
    const session = Session.create(cwd, config.model);
    const controller = new AbortController();
    const tools = [
      ...createTools(),
      {
        name: "slow",
        description: "wait until cancelled",
        readOnly: false,
        parameters: { type: "object", properties: {} },
        async execute(_args: Record<string, unknown>, ctx: { signal?: AbortSignal }) {
          return await new Promise<string>((_resolve, reject) => {
            const abort = () => reject(new DOMException("Command aborted", "AbortError"));
            if (ctx.signal?.aborted) {
              abort();
              return;
            }
            ctx.signal?.addEventListener("abort", abort, { once: true });
          });
        },
      },
    ];
    const agent = new Agent({
      provider,
      tools,
      permissions: new PermissionManager(config, false),
      session,
      config,
      ui: {
        onText() {},
        onToolStart(_id, name) {
          if (name === "slow") controller.abort();
        },
      },
    });

    await assert.rejects(agent.run("do both", controller.signal));
    const firstTurnResults = session.messages.filter((message) => message.role === "tool");
    assert.deepEqual(
      firstTurnResults.map((message) => message.tool_call_id).sort(),
      ["call_1", "call_2"],
    );
    assert.ok(firstTurnResults.every((message) => /cancelled/i.test(message.content ?? "")));

    await agent.run("try again");
    assert.equal(session.messages.at(-1)?.content, "Recovered after the cancel.");
    assert.equal(server.requests, 2);
  } finally {
    await server.close();
  }
});

test("plan mode allows the plan-safe todo tool", async () => {
  const cwd = workspace();
  const server = await startMockServer([
    {
      toolCalls: [
        {
          id: "call_1",
          name: "todo",
          arguments: JSON.stringify({ action: "add", text: "inspect the parser" }),
        },
      ],
    },
    { content: "Added a todo." },
  ]);

  try {
    const config = configFor(server.baseUrl);
    const provider = new Provider({
      baseUrl: config.baseUrl,
      apiKey: "test",
      model: config.model,
      maxTokens: 512,
      temperature: 0,
      maxRetries: 0,
    });
    const session = Session.create(cwd, config.model);
    const agent = new Agent({
      provider,
      tools: createTools(),
      permissions: new PermissionManager(config, true),
      session,
      config,
      ui: uiFor([], []),
    });

    await agent.run("plan the work");
    const toolMessage = session.messages.find((message) => message.role === "tool");
    assert.match(toolMessage?.content ?? "", /Added #1/);
    assert.doesNotMatch(toolMessage?.content ?? "", /plan mode/);
  } finally {
    await server.close();
  }
});

test("edit tool applies a whitespace-tolerant match", async () => {
  const cwd = workspace();
  writeFileSync(path.join(cwd, "sample.ts"), "function greet() {\n  return “hi”;\n}\n");

  const config = configFor("http://127.0.0.1:1/v1");
  const result = await createTools()
    .find((tool) => tool.name === "edit")
    ?.execute(
      {
        path: "sample.ts",
        oldString: 'function greet() {\n  return "hi";\n}',
        newString: 'function greet() {\n  return "hello";\n}',
      },
      { cwd, config },
    );

  assert.match(result ?? "", /1 replacement/);
  assert.match(readFileSync(path.join(cwd, "sample.ts"), "utf8"), /hello/);
});

test("read tool refuses paths outside the workspace", async () => {
  const cwd = workspace();
  const config = configFor("http://127.0.0.1:1/v1");
  await assert.rejects(
    createTools()
      .find((tool) => tool.name === "read")
      ?.execute({ path: "../../etc/passwd" }, { cwd, config }) ?? Promise.resolve(""),
    /outside the workspace/,
  );
});
