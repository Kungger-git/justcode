import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { AgentUI } from "../src/agent.ts";
import { createArgs } from "../src/args.ts";
import { loadConfig } from "../src/config.ts";
import { Controller } from "../src/controller.ts";
import {
  discoverLocalModels,
  isRunaiBaseUrl,
  mergeModelLists,
  runaiBaseUrl,
} from "../src/models/local.ts";
import { Provider } from "../src/provider.ts";
import {
  runaiOutputBudget,
  toRunaiWireMessages,
} from "../src/providers/openai-chat.ts";
import { ensureRunaiServer } from "../src/runai-server.ts";
import { startMockServer } from "./mock-server.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function withEnv<T>(
  values: Record<string, string | undefined>,
  run: () => Promise<T> | T,
): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve()
    .then(run)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

interface RunaiMock {
  port: number;
  requests: Array<{ url: string; authorization?: string; body: Record<string, unknown> }>;
  close(): Promise<void>;
}

async function startRunaiMock(): Promise<RunaiMock> {
  const requests: RunaiMock["requests"] = [];
  const server = createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      const url = request.url ?? "";
      if (request.method === "GET" && url === "/health") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, service: "runai" }));
        return;
      }
      if (request.method === "GET" && url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            object: "list",
            data: [{ id: "qwen3.8-27b", object: "model", owned_by: "runai" }],
          }),
        );
        return;
      }
      if (request.method === "POST" && url === "/v1/chat/completions") {
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = {};
        }
        requests.push({
          url,
          authorization: request.headers.authorization,
          body,
        });
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        response.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "local answer" }, finish_reason: null }] })}\n\n`,
        );
        response.write(
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
        );
        response.write("data: [DONE]\n\n");
        response.end();
        return;
      }
      response.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("discovers GGUF models from the runai model directory with env limits", () => {
  const dir = tempDir("justcode-runai-models-");
  writeFileSync(path.join(dir, "qwen3.8-27b.gguf"), "fake");
  writeFileSync(path.join(dir, "tiny.GGUF"), "fake");
  writeFileSync(path.join(dir, "notes.txt"), "ignore");
  const models = discoverLocalModels({
    dir,
    env: { RUNAI_CONTEXT_SIZE: "8192", RUNAI_MAX_TOKENS: "4096" },
  });
  assert.deepEqual(
    models.map((model) => model.id),
    ["qwen3.8-27b", "tiny"],
  );
  assert.equal(models[0].source, "local");
  assert.equal(models[0].localPath, path.join(dir, "qwen3.8-27b.gguf"));
  assert.equal(models[0].contextWindow, 8192);
  assert.equal(models[0].maxOutputTokens, 4096);
  assert.deepEqual(models[0].pricing, { input: 0, output: 0 });
  assert.equal(models[0].capabilities.streaming, true);
});

test("missing model directory returns an empty list and local entries win merges", () => {
  assert.deepEqual(discoverLocalModels({ dir: path.join(tmpdir(), "missing-runai-dir-x") }), []);
  const remote = [
    { id: "qwen3.8-27b", capabilities: {}, contextWindow: 100 },
    { id: "remote", capabilities: {}, contextWindow: 1000 },
  ];
  const local = [
    { id: "qwen3.8-27b", capabilities: {}, contextWindow: 4096, source: "local" as const },
  ];
  const merged = mergeModelLists(remote, local);
  assert.deepEqual(
    merged.map((model) => model.id),
    ["qwen3.8-27b", "remote"],
  );
  assert.equal(merged[0].source, "local");
  assert.equal(merged[0].contextWindow, 4096);
});

test("runai wire messages rewrite tool results and native calls", () => {
  const messages = toRunaiWireMessages([
    { role: "system", content: "sys" },
    { role: "user", content: "do it" },
    {
      role: "assistant",
      content: "",
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "read", arguments: '{"path":"a.ts"}' },
        },
      ],
    },
    { role: "tool", tool_call_id: "call_1", content: "file body" },
  ]);
  assert.deepEqual(
    messages.map((message) => message.role),
    ["system", "user", "assistant", "user"],
  );
  assert.match(messages[2].content, /<tool_call>\{"name":"read","arguments":\{"path":"a\.ts"\}\}<\/tool_call>/);
  assert.match(messages[3].content, /^Tool result \(call_1\):\nfile body/);
  assert.equal(messages.some((message) => message.role === ("tool" as string)), false);

  const merged = toRunaiWireMessages([
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: "",
      tool_calls: [
        { id: "a", type: "function", function: { name: "read", arguments: "{}" } },
        { id: "b", type: "function", function: { name: "ls", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: "a", content: "one" },
    { role: "tool", tool_call_id: "b", content: "two" },
  ]);
  assert.deepEqual(
    merged.map((message) => message.role),
    ["user", "assistant", "user"],
  );
  assert.match(merged[2].content, /Tool result \(a\):\none\n\nTool result \(b\):\ntwo/);
});

test("runai output budget clamps max_tokens to the context window", () => {
  assert.equal(
    runaiOutputBudget([{ content: "hi" }], 2048, { contextSize: 4096, maxTokens: 2048 }),
    2048,
  );
  assert.equal(
    runaiOutputBudget([{ content: "x".repeat(6000) }], 2048, {
      contextSize: 4096,
      maxTokens: 2048,
    }),
    1968,
  );
  assert.equal(
    runaiOutputBudget([{ content: "x".repeat(20_000) }], 2048, {
      contextSize: 4096,
      maxTokens: 2048,
    }),
    1,
  );
  assert.equal(
    runaiOutputBudget([{ content: "hi" }], 4096, { contextSize: 4096, maxTokens: 1024 }),
    1024,
  );
});

test("runai connection failures produce an actionable non-retried error", async () => {
  const dead = createServer();
  await new Promise<void>((resolve) => dead.listen(0, "127.0.0.1", resolve));
  const deadPort = (dead.address() as AddressInfo).port;
  await new Promise<void>((resolve) => dead.close(() => resolve()));
  await withEnv({ RUNAI_PORT: String(deadPort) }, async () => {
    const provider = new Provider({
      baseUrl: runaiBaseUrl({ env: process.env }),
      model: "qwen3.5-4b",
      maxTokens: 512,
      temperature: 0,
      maxRetries: 0,
    });
    await assert.rejects(
      () =>
        provider.stream({
          messages: [{ role: "user", content: "hello" }],
        }),
      (error: unknown) =>
        error instanceof Error &&
        /Local runai model "qwen3\.5-4b" closed the connection/.test(error.message),
    );
  });
});

test("runai endpoint detection uses RUNAI_PORT", () => {
  assert.equal(isRunaiBaseUrl("http://localhost:11435/v1", { env: {} }), true);
  assert.equal(
    isRunaiBaseUrl("http://127.0.0.1:19001/v1", { env: { RUNAI_PORT: "19001" } }),
    true,
  );
  assert.equal(isRunaiBaseUrl("https://openrouter.ai/api/v1", { env: {} }), false);
});

test("config supports localModels overrides and env toggles", () => {
  const home = tempDir("justcode-local-config-home-");
  const cwd = tempDir("justcode-local-config-cwd-");
  const config = loadConfig(cwd, {
    home,
    env: {
      JUSTCODE_LOCAL_MODELS: "0",
      JUSTCODE_LOCAL_AUTOSERVE: "false",
      JUSTCODE_LOCAL_MODEL_DIR: "/tmp/justcode-models",
    },
  });
  assert.equal(config.localModels.enabled, false);
  assert.equal(config.localModels.autoServe, false);
  assert.equal(config.localModels.dir, "/tmp/justcode-models");
});

test("ensureRunaiServer reuses a running server and launches a detached one when needed", async () => {
  let up = true;
  const reused = await ensureRunaiServer({
    modelPath: "/tmp/model.gguf",
    check: async () => up,
  });
  assert.equal(reused.started, false);

  up = false;
  let launched: { command: string; args: string[] } | undefined;
  const started = await ensureRunaiServer({
    env: { RUNAI_PORT: "18888" },
    modelPath: "/tmp/model.gguf",
    command: "/usr/bin/runai",
    check: async () => up,
    launch: async (command, args) => {
      launched = { command, args };
      up = true;
    },
  });
  assert.equal(started.started, true);
  assert.equal(started.url, "http://127.0.0.1:18888/v1");
  assert.equal(launched?.command, "/usr/bin/runai");
  assert.deepEqual(launched?.args, [
    "serve",
    "--detach",
    "--port",
    "18888",
    "--model",
    "/tmp/model.gguf",
  ]);

  await assert.rejects(
    () =>
      ensureRunaiServer({
        modelPath: "/tmp/model.gguf",
        autoServe: false,
        check: async () => false,
      }),
    /not running/,
  );
});

test("controller lists local models and switches endpoints/keys/limits on selection", async () => {
  const dir = tempDir("justcode-runai-models-");
  writeFileSync(path.join(dir, "qwen3.8-27b.gguf"), "fake");
  const runai = await startRunaiMock();
  const remote = await startMockServer([{ content: "remote answer" }]);
  const cwd = tempDir("justcode-local-cwd-");
  try {
    await withEnv(
      {
        RUNAI_MODEL_DIR: dir,
        RUNAI_PORT: String(runai.port),
        RUNAI_API_KEY: "runai-secret",
        RUNAI_CONTEXT_SIZE: "4096",
        RUNAI_MAX_TOKENS: "2048",
      },
      async () => {
        const args = createArgs(cwd);
        args.baseUrl = remote.baseUrl;
        args.apiKey = "openrouter-secret";
        args.model = "remote-model";
        args.yolo = true;
        args.plan = false;
        const output: string[] = [];
        const ui: AgentUI = { onText: (text) => output.push(text) };
        const controller = new Controller({ cwd, args, ui, events: {} });

        const models = await controller.loadModels();
        assert.ok(models.some((model) => model.id === "qwen3.8-27b" && model.source === "local"));

        await controller.command("model.set", { model: "qwen3.8-27b" });
        assert.equal(controller.config.baseUrl, runaiBaseUrl({ env: process.env }));
        assert.equal(controller.config.apiKey, "runai-secret");
        assert.equal(controller.config.provider, "openai-chat");
        assert.equal(controller.config.contextWindow, 4096);
        assert.equal(controller.config.maxTokens, 2048);
        assert.equal(controller.session.model, "qwen3.8-27b");

        await controller.runPrompt("hello");
        assert.ok(output.join("").includes("local answer"));
        const request = runai.requests.at(-1);
        assert.equal(request?.authorization, "Bearer runai-secret");
        assert.equal(request?.body.model, "qwen3.8-27b");
        assert.equal(request?.body.tools, undefined);
        assert.equal(request?.body.stream_options, undefined);
        const messages = request?.body.messages as Array<{ role: string; content: string }>;
        assert.ok(messages.every((message) => ["system", "user", "assistant"].includes(message.role)));
        assert.equal(messages.at(-1)?.role, "user");
        assert.ok(
          typeof request?.body.max_tokens === "number" &&
            request.body.max_tokens >= 1 &&
            request.body.max_tokens <= 2048,
        );

        await controller.command("model.set", { model: "remote-model" });
        assert.equal(controller.config.baseUrl, remote.baseUrl);
        assert.equal(controller.config.apiKey, "openrouter-secret");
        assert.equal(controller.config.maxTokens, 8192);
        assert.equal(controller.config.contextWindow, 200_000);
        assert.equal(controller.session.model, "remote-model");
      },
    );
  } finally {
    await runai.close();
    await remote.close();
  }
});

test("starting with a local model id routes to runai and adds text tool instructions", async () => {
  const dir = tempDir("justcode-runai-models-");
  writeFileSync(path.join(dir, "qwen3.8-27b.gguf"), "fake");
  const runai = await startRunaiMock();
  const cwd = tempDir("justcode-local-start-cwd-");
  try {
    await withEnv(
      {
        RUNAI_MODEL_DIR: dir,
        RUNAI_PORT: String(runai.port),
        RUNAI_API_KEY: undefined,
      },
      () => {
        const args = createArgs(cwd);
        args.baseUrl = "https://openrouter.ai/api/v1";
        args.apiKey = "openrouter-secret";
        args.model = "qwen3.8-27b";
        args.plan = true;
        const controller = new Controller({
          cwd,
          args,
          ui: { onText() {} },
          events: {},
        });
        assert.equal(controller.config.baseUrl, runaiBaseUrl({ env: process.env }));
        assert.equal(controller.config.apiKey, undefined);
        assert.equal(controller.config.maxTokens, 2048);
        assert.match(controller.agent.systemPrompt, /Tool calling on this endpoint/);
        assert.match(controller.agent.systemPrompt, /<tool_call>/);
        // The compact local prompt does not duplicate the full native tool list.
        assert.doesNotMatch(controller.agent.systemPrompt, /## Tools\n/);
      },
    );
  } finally {
    await runai.close();
  }
});
