import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Provider } from "../src/provider.ts";

interface Captured {
  method: string;
  authorization: string | undefined;
  body: string;
}

async function captureServer(): Promise<{
  baseUrl: string;
  requests: Captured[];
  close(): Promise<void>;
}> {
  const requests: Captured[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      requests.push({
        method: request.method ?? "",
        authorization: request.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      response.writeHead(200, { "content-type": "application/json" });
      if (request.method === "GET") {
        response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
      } else {
        response.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "ok" } }],
          }),
        );
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function providerFor(baseUrl: string, apiKey?: string): Provider {
  return new Provider({
    baseUrl,
    apiKey,
    model: "test-model",
    maxTokens: 64,
    temperature: 0,
    maxRetries: 0,
  });
}

test("provider omits the Authorization header when no key is configured", async () => {
  const server = await captureServer();
  try {
    const provider = providerFor(server.baseUrl);
    await provider.complete([{ role: "user", content: "hi" }]);
    await provider.listModels();
    assert.equal(server.requests.length, 2);
    for (const request of server.requests) {
      assert.equal(request.authorization, undefined);
    }
  } finally {
    await server.close();
  }
});

test("provider sends a bearer token when a key is configured", async () => {
  const server = await captureServer();
  try {
    const provider = providerFor(server.baseUrl, "test");
    await provider.complete([{ role: "user", content: "hi" }]);
    await provider.listModels();
    assert.equal(server.requests.length, 2);
    for (const request of server.requests) {
      assert.equal(request.authorization, "Bearer test");
    }
  } finally {
    await server.close();
  }
});

test("streaming requests ask for usage and models expose context_length", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            data: [{ id: "test-model", context_length: 123456 }],
          }),
        );
        return;
      }
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
        })}\n\n`,
      );
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const provider = new Provider({
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: "test-model",
    maxTokens: 64,
    temperature: 0,
    maxRetries: 0,
    idleTimeoutMs: 1000,
  });
  try {
    const result = await provider.stream({ messages: [{ role: "user", content: "hi" }] });
    assert.equal(result.content, "ok");
    assert.deepEqual(bodies[0].stream_options, { include_usage: true });
    const models = await provider.listModels();
    assert.equal(models[0].context, 123456);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("the SSE parser accepts CRLF event separators", async () => {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const event = `data: ${JSON.stringify({
        choices: [{ delta: { content: "crlf" }, finish_reason: "stop" }],
      })}\r\n\r\n`;
      const done = "data: [DONE]\r\n\r\n";
      response.write(event.slice(0, 20));
      response.write(event.slice(20));
      response.end(done);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const provider = new Provider({
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: "test-model",
    maxTokens: 64,
    temperature: 0,
    maxRetries: 0,
    idleTimeoutMs: 1000,
  });
  try {
    const result = await provider.stream({ messages: [{ role: "user", content: "hi" }] });
    assert.equal(result.content, "crlf");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("mid-stream error chunks are retried when nothing was emitted", async () => {
  let requests = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      requests++;
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (requests === 1) {
        response.end(
          `data: ${JSON.stringify({ error: { message: "upstream failed" } })}\n\n`,
        );
        return;
      }
      response.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "recovered" }, finish_reason: "stop" }],
        })}\n\n`,
      );
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const notices: string[] = [];
  const provider = new Provider({
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: "test-model",
    maxTokens: 64,
    temperature: 0,
    maxRetries: 1,
    idleTimeoutMs: 1000,
    onNotice: (text) => notices.push(text),
  });
  const stderr = process.stderr.write;
  let stderrWrites = 0;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderrWrites++;
    return true;
  }) as typeof process.stderr.write;
  try {
    const result = await provider.stream({ messages: [{ role: "user", content: "hi" }] });
    assert.equal(result.content, "recovered");
    assert.equal(requests, 2);
    assert.equal(stderrWrites, 0);
    assert.ok(notices.some((notice) => /retrying/i.test(notice)));
  } finally {
    process.stderr.write = stderr;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("an idle stream times out and is retried instead of cancelled", async () => {
  let requests = 0;
  const stalled: Array<import("node:http").ServerResponse> = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      requests++;
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (requests === 1) {
        stalled.push(response);
        return;
      }
      response.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "after idle" }, finish_reason: "stop" }],
        })}\n\n`,
      );
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const provider = new Provider({
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: "test-model",
    maxTokens: 64,
    temperature: 0,
    maxRetries: 1,
    idleTimeoutMs: 50,
    onNotice: () => {},
  });
  try {
    const result = await provider.stream({ messages: [{ role: "user", content: "hi" }] });
    assert.equal(result.content, "after idle");
    assert.equal(requests, 2);
  } finally {
    for (const response of stalled) response.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("provider sends reasoning_effort when configured and can change it", async () => {
  const server = await captureServer();
  try {
    const provider = new Provider({
      baseUrl: server.baseUrl,
      model: "test-model",
      maxTokens: 64,
      temperature: 0,
      maxRetries: 0,
      reasoningEffort: "high",
    });
    await provider.complete([{ role: "user", content: "hi" }]);
    assert.equal(JSON.parse(server.requests[0].body).reasoning_effort, "high");

    provider.setReasoningEffort("none");
    await provider.complete([{ role: "user", content: "hi" }]);
    assert.equal(JSON.parse(server.requests[1].body).reasoning_effort, "none");

    provider.setReasoningEffort(undefined);
    await provider.complete([{ role: "user", content: "hi" }]);
    assert.equal("reasoning_effort" in JSON.parse(server.requests[2].body), false);
  } finally {
    await server.close();
  }
});

test("Anthropic requests map reasoning effort, cache the prompt, and round-trip usage", async () => {
  const bodies: Array<Record<string, any>> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any>);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ content: [{ type: "text", text: "ok" }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const provider = new Provider({
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    provider: "anthropic",
    model: "claude-test",
    maxTokens: 8192,
    temperature: 0,
    maxRetries: 0,
    reasoningEffort: "medium",
    roundTripReasoning: true,
    sessionId: "ses_test",
  });
  try {
    await provider.complete([
      { role: "system", content: "you are helpful" },
      { role: "user", content: "hello" },
    ]);
    const body = bodies[0];
    assert.deepEqual(body.thinking, { type: "enabled", budget_tokens: 4096 });
    assert.equal(body.temperature, 1);
    assert.deepEqual(body.system, [
      {
        type: "text",
        text: "you are helpful",
        cache_control: { type: "ephemeral" },
      },
    ]);
    assert.deepEqual(body.messages.at(-1).content, [
      { type: "text", text: "hello", cache_control: { type: "ephemeral" } },
    ]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Responses requests store encrypted reasoning and a prompt cache key", async () => {
  const bodies: Array<Record<string, any>> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any>);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const provider = new Provider({
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    provider: "openai-responses",
    model: "gpt-test",
    maxTokens: 1024,
    temperature: 0,
    maxRetries: 0,
    roundTripReasoning: true,
    sessionId: "ses_test",
  });
  try {
    await provider.complete([{ role: "user", content: "hello" }]);
    const body = bodies[0];
    assert.equal(body.store, false);
    assert.deepEqual(body.include, ["reasoning.encrypted_content"]);
    assert.equal(body.prompt_cache_key, "ses_test");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("OpenRouter requests carry a sticky session id and cache breakpoints", async () => {
  const bodies: Array<Record<string, any>> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, any>);
    return new Response(
      JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const provider = new Provider({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "test",
      model: "anthropic/claude-sonnet-4",
      maxTokens: 64,
      temperature: 0,
      maxRetries: 0,
    });
    provider.setSessionId("ses_test");
    await provider.complete([
      { role: "system", content: "sys" },
      { role: "user", content: "first" },
      { role: "assistant", content: "reply" },
      { role: "user", content: "latest" },
    ]);
    const body = bodies[0];
    assert.equal(body.session_id, "ses_test");
    assert.deepEqual(body.messages[0].content, [
      { type: "text", text: "sys", cache_control: { type: "ephemeral" } },
    ]);
    assert.deepEqual(body.messages[3].content, [
      { type: "text", text: "latest", cache_control: { type: "ephemeral" } },
    ]);
    // Only the system prefix and newest user turn are marked.
    assert.equal(typeof body.messages[1].content, "string");
    assert.equal(typeof body.messages[2].content, "string");
  } finally {
    globalThis.fetch = original;
  }
});

test("a 429 with Retry-After waits and resumes automatically", async () => {
  let requests = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      requests++;
      if (requests === 1) {
        response.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "0",
        });
        response.end(JSON.stringify({ error: { message: "rate limited" } }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "resumed" }, finish_reason: "stop" }],
        })}\n\n`,
      );
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const notices: string[] = [];
  const provider = new Provider({
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: "test-model",
    maxTokens: 64,
    temperature: 0,
    maxRetries: 0,
    idleTimeoutMs: 1000,
    onNotice: (text) => notices.push(text),
  });
  try {
    const result = await provider.stream({ messages: [{ role: "user", content: "hi" }] });
    assert.equal(result.content, "resumed");
    assert.equal(requests, 2);
    assert.ok(notices.some((notice) => /Rate limited/i.test(notice)));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("a rate limit longer than the configured maximum fails instead of waiting", async () => {
  let requests = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      requests++;
      response.writeHead(429, {
        "content-type": "application/json",
        "retry-after": "3600",
      });
      response.end(JSON.stringify({ error: { message: "rate limited" } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const provider = new Provider({
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: "test-model",
    maxTokens: 64,
    temperature: 0,
    maxRetries: 0,
    maxRateLimitWaitMs: 1000,
    onNotice: () => {},
  });
  try {
    await assert.rejects(
      provider.stream({ messages: [{ role: "user", content: "hi" }] }),
      /rate limited/i,
    );
    assert.equal(requests, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
