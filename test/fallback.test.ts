import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Provider } from "../src/provider.ts";

function chunk(delta: Record<string, unknown>, finishReason?: string): string {
  return `data: ${JSON.stringify({
    choices: [{ delta, finish_reason: finishReason ?? null }],
  })}\n\n`;
}

async function startModelServer(): Promise<{
  baseUrl: string;
  seen: string[];
  close(): Promise<void>;
}> {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (part) => {
      body += part;
    });
    request.on("end", () => {
      let parsed: { model?: string; stream?: boolean } = {};
      try {
        parsed = JSON.parse(body) as { model?: string };
      } catch {
        // Treat an unreadable body as the weak model.
      }
      const model = parsed.model ?? "weak/model";
      seen.push(model);
      if (model === "weak/model") {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "upstream unavailable" } }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(chunk({ content: "recovered" }));
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
      );
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("provider falls back to the next model when nothing was emitted", async () => {
  const server = await startModelServer();
  const notices: string[] = [];
  try {
    const provider = new Provider({
      baseUrl: server.baseUrl,
      apiKey: "test",
      model: "weak/model",
      maxTokens: 128,
      temperature: 0,
      maxRetries: 0,
      fallbackChain: ["strong/model"],
      fallbackOnError: true,
      maxFallbacks: 2,
      onNotice: (text) => notices.push(text),
    });
    const result = await provider.stream({
      messages: [{ role: "user", content: "hi" }],
    });
    assert.equal(result.content, "recovered");
    assert.equal(provider.modelId, "strong/model");
    assert.deepEqual(server.seen, ["weak/model", "strong/model"]);
    assert.ok(notices.some((notice) => notice.includes("Escalated to strong/model")));
  } finally {
    await server.close();
  }
});

test("a provider with no chain does not retry another model", async () => {
  const server = await startModelServer();
  try {
    const provider = new Provider({
      baseUrl: server.baseUrl,
      apiKey: "test",
      model: "weak/model",
      maxTokens: 128,
      temperature: 0,
      maxRetries: 0,
    });
    await assert.rejects(() =>
      provider.stream({ messages: [{ role: "user", content: "hi" }] }),
    );
    assert.deepEqual(server.seen, ["weak/model"]);
  } finally {
    await server.close();
  }
});

test("restoreBaseModel returns to the first model and resets the escape budget", () => {
  const notices: string[] = [];
  const provider = new Provider({
    baseUrl: "http://127.0.0.1:1/v1",
    apiKey: "test",
    model: "weak/model",
    maxTokens: 128,
    temperature: 0,
    maxRetries: 0,
    fallbackChain: ["mid/model", "strong/model"],
    maxFallbacks: 1,
    onNotice: (text) => notices.push(text),
  });

  assert.equal(provider.escalate("first"), true);
  assert.equal(provider.modelId, "mid/model");
  assert.equal(provider.escalate("second"), false);

  provider.restoreBaseModel();
  assert.equal(provider.modelId, "weak/model");
  assert.equal(provider.escalate("after restore"), true);
  assert.equal(provider.modelId, "mid/model");
});

test("setFallbackChain keeps the active model and clears an escalated one", () => {
  const provider = new Provider({
    baseUrl: "http://127.0.0.1:1/v1",
    apiKey: "test",
    model: "weak/model",
    maxTokens: 128,
    temperature: 0,
    maxRetries: 0,
    fallbackChain: ["mid/model"],
  });
  provider.escalate("first");
  assert.equal(provider.modelId, "mid/model");

  provider.setFallbackChain(["other/model"]);
  assert.equal(provider.modelId, "weak/model");
  assert.deepEqual(provider.chainModels(), ["weak/model", "other/model"]);
  assert.equal(provider.escalate("after chain change"), true);
  assert.equal(provider.modelId, "other/model");
});
