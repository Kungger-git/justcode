import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Provider } from "../src/provider.ts";

interface Captured {
  method: string;
  authorization: string | undefined;
}

async function captureServer(): Promise<{
  baseUrl: string;
  requests: Captured[];
  close(): Promise<void>;
}> {
  const requests: Captured[] = [];
  const server = createServer((request, response) => {
    requests.push({
      method: request.method ?? "",
      authorization: request.headers.authorization,
    });
    request.resume();
    request.on("end", () => {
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
