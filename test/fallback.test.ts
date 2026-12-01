import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import type { FallbackTarget } from "../src/config.ts";
import { FallbackProvider, createProvider } from "../src/provider.ts";
import type { FallbackSwitchHandler } from "../src/provider.ts";

interface Behaviour {
  status?: number;
  content?: string;
  retryAfter?: string;
}

interface Gateway {
  baseUrl: string;
  hits: string[];
  close(): Promise<void>;
}

function stream(response: ServerResponse, content: string): void {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
  });
  response.write(
    `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`,
  );
  response.write("data: [DONE]\n\n");
  response.end();
}

async function startGateway(
  behaviour: Record<string, Behaviour>,
  advertised: Array<string | { id: string; limit?: { context?: number } }> = [],
): Promise<Gateway> {
  const hits: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (part) => {
      body += part;
    });
    request.on("end", () => {
      if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        const data = advertised.map((model) => (typeof model === "string" ? { id: model } : model));
        response.end(JSON.stringify({ data }));
        return;
      }

      let model = "";
      let wantsStream = true;
      try {
        const parsed = JSON.parse(body) as { model?: string; stream?: boolean };
        model = parsed.model ?? "";
        wantsStream = parsed.stream !== false;
      } catch {
        response.writeHead(400).end("invalid json");
        return;
      }
      hits.push(model);

      const target = behaviour[model] ?? { status: 404 };
      if (target.status && target.status !== 200) {
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (target.retryAfter) headers["retry-after"] = target.retryAfter;
        response.writeHead(target.status, headers);
        response.end(
          JSON.stringify({
            error: {
              type: target.status === 429 ? "RateLimitError" : "ModelNotFound",
              message: `model ${model} unavailable`,
            },
          }),
        );
        return;
      }
      const content = target.content ?? `answer from ${model}`;
      if (!wantsStream) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
        return;
      }
      stream(response, content);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeProvider(
  gateway: Gateway,
  options: {
    model?: string;
    fallbacks?: FallbackTarget[];
    autoFallback?: boolean;
    discover?: () => Promise<FallbackTarget[]>;
    onSwitch?: FallbackSwitchHandler;
  } = {},
): FallbackProvider {
  return new FallbackProvider({
    baseUrl: gateway.baseUrl,
    model: options.model ?? "primary",
    maxTokens: 128,
    temperature: 0,
    maxRetries: 0,
    fallbacks: options.fallbacks ?? [],
    autoFallback: options.autoFallback ?? false,
    discover: options.discover,
    onSwitch: options.onSwitch,
  });
}

test("switches to a configured fallback when the primary model is missing", async () => {
  const gateway = await startGateway({
    primary: { status: 404 },
    backup: { content: "from backup" },
  });
  const switched: Array<{ model: string; previous: string }> = [];
  const provider = makeProvider(gateway, {
    fallbacks: [{ model: "backup" }],
    onSwitch: (target, previous) => switched.push({ model: target.model, previous }),
  });

  const text: string[] = [];
  const result = await provider.stream({
    messages: [{ role: "user", content: "hi" }],
    onText: (chunk) => text.push(chunk),
  });

  assert.equal(result.content, "from backup");
  assert.equal(text.join(""), "from backup");
  assert.deepEqual(gateway.hits, ["primary", "backup"]);
  assert.deepEqual(switched, [{ model: "backup", previous: "primary" }]);
  assert.equal(provider.options.model, "backup");

  // Later turns use the working model directly.
  await provider.stream({ messages: [{ role: "user", content: "again" }] });
  assert.deepEqual(gateway.hits, ["primary", "backup", "backup"]);

  await gateway.close();
});

test("discovers free models on the same endpoint when none are configured", async () => {
  const gateway = await startGateway(
    { primary: { status: 429 }, "other-free": { content: "free answer" } },
    ["primary", "other-free", "embed-model"],
  );
  let discovered = 0;
  const provider = makeProvider(gateway, {
    autoFallback: true,
    discover: async () => {
      discovered += 1;
      return [{ model: "other-free" }, { model: "embed-model" }];
    },
  });

  const result = await provider.stream({ messages: [{ role: "user", content: "hi" }] });

  assert.equal(result.content, "free answer");
  assert.equal(discovered, 1);
  assert.deepEqual(gateway.hits, ["primary", "other-free"]);
  assert.equal(provider.options.model, "other-free");

  await gateway.close();
});

test("auto-discovery only takes free models when a key is configured", async () => {
  const gateway = await startGateway(
    {
      primary: { status: 404 },
      "other-free": { content: "free answer" },
      "paid-one": { content: "paid answer" },
    },
    ["other-free", "paid-one"],
  );
  const provider = createProvider({
    ...defaultConfig(),
    baseUrl: gateway.baseUrl,
    apiKey: "secret",
    model: "primary",
    maxRetries: 0,
    autoFallback: true,
    fallbackModels: [],
  });

  const result = await provider.stream({ messages: [{ role: "user", content: "hi" }] });

  assert.equal(result.content, "free answer");
  assert.deepEqual(gateway.hits, ["primary", "other-free"]);
  await gateway.close();
});

test("keyless endpoints may discover any chat model", async () => {
  const gateway = await startGateway(
    { primary: { status: 404 }, "llama-local": { content: "local answer" } },
    [{ id: "llama-local", limit: { context: 32768 } }, "text-embedding-3"],
  );
  const switched: FallbackTarget[] = [];
  const provider = createProvider(
    {
      ...defaultConfig(),
      baseUrl: gateway.baseUrl,
      apiKey: undefined,
      model: "primary",
      maxRetries: 0,
      autoFallback: true,
      fallbackModels: [],
    },
    (target) => switched.push(target),
  );

  const result = await provider.stream({ messages: [{ role: "user", content: "hi" }] });

  assert.equal(result.content, "local answer");
  assert.deepEqual(gateway.hits, ["primary", "llama-local"]);
  assert.equal(switched[0]?.context, 32768);
  await gateway.close();
});

test("does not switch after the model has already streamed text", async () => {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (part) => {
      body += part;
    });
    request.on("end", () => {
      hits.push((JSON.parse(body) as { model: string }).model);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "partial" } }] })}\n\n`,
      );
      // Drop the connection after the first token, so the answer cannot be
      // restarted on another model without duplicating output.
      setTimeout(() => response.destroy(), 10);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  const provider = new FallbackProvider({
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: "primary",
    maxTokens: 64,
    temperature: 0,
    maxRetries: 0,
    fallbacks: [{ model: "backup" }],
  });

  const text: string[] = [];
  await assert.rejects(() =>
    provider.stream({
      messages: [{ role: "user", content: "hi" }],
      onText: (chunk) => text.push(chunk),
    }),
  );
  assert.equal(text.join(""), "partial");
  assert.deepEqual(hits, ["primary"]);

  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("reports every model it tried when all of them fail", async () => {
  const gateway = await startGateway({
    primary: { status: 404 },
    backup: { status: 403 },
  });
  const provider = makeProvider(gateway, {
    fallbacks: [{ model: "backup" }],
    onSwitch: () => {
      throw new Error("should not switch");
    },
  });

  await assert.rejects(
    () => provider.stream({ messages: [{ role: "user", content: "hi" }] }),
    (error: Error) => {
      assert.match(error.message, /No model worked/);
      assert.match(error.message, /primary/);
      assert.match(error.message, /backup/);
      return true;
    },
  );
  assert.equal(provider.options.model, "primary");
  await gateway.close();
});

test("reports a rate limit after trying every fallback", async () => {
  const gateway = await startGateway({
    primary: { status: 429, retryAfter: "600" },
    backup: { status: 429, retryAfter: "600" },
  });
  const provider = makeProvider(gateway, { fallbacks: [{ model: "backup" }] });

  await assert.rejects(
    () => provider.stream({ messages: [{ role: "user", content: "hi" }] }),
    (error: Error) => {
      assert.match(error.message, /No model worked/);
      assert.match(error.message, /primary/);
      assert.match(error.message, /backup/);
      return true;
    },
  );
  await gateway.close();
});

test("falls back across endpoints with their own keys", async () => {
  const primary = await startGateway({ primary: { status: 403 } });
  const backup = await startGateway({ remote: { content: "remote answer" } });
  const provider = new FallbackProvider({
    baseUrl: primary.baseUrl,
    apiKey: "primary-key",
    model: "primary",
    maxTokens: 128,
    temperature: 0,
    maxRetries: 0,
    fallbacks: [{ model: "remote", baseUrl: backup.baseUrl, apiKey: "backup-key" }],
  });

  const result = await provider.stream({ messages: [{ role: "user", content: "hi" }] });

  assert.equal(result.content, "remote answer");
  assert.equal(provider.options.baseUrl, backup.baseUrl);
  assert.equal(provider.options.apiKey, "backup-key");
  assert.deepEqual(primary.hits, ["primary"]);
  assert.deepEqual(backup.hits, ["remote"]);

  await primary.close();
  await backup.close();
});

test("complete() uses the fallback model too", async () => {
  const gateway = await startGateway({ primary: { status: 404 }, backup: { content: "summary" } });
  const provider = makeProvider(gateway, { fallbacks: [{ model: "backup" }] });

  const answer = await provider.complete([{ role: "user", content: "summarise" }]);

  assert.equal(answer, "summary");
  assert.deepEqual(gateway.hits, ["primary", "backup"]);
  assert.equal(provider.options.model, "backup");
  await gateway.close();
});
