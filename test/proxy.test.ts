import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { fetchWithProxy, proxyFor } from "../src/proxy.ts";

test("proxyFor honors HTTPS_PROXY, HTTP_PROXY, and NO_PROXY", () => {
  const env = {
    HTTPS_PROXY: "http://proxy.example:8080",
    HTTP_PROXY: "http://plain.example:3128",
    NO_PROXY: ".internal.example,localhost",
  };
  assert.equal(
    proxyFor(new URL("https://api.example.com/v1"), env)?.href,
    "http://proxy.example:8080/",
  );
  assert.equal(
    proxyFor(new URL("http://api.example.com/v1"), env)?.href,
    "http://plain.example:3128/",
  );
  assert.equal(
    proxyFor(new URL("https://service.internal.example/"), env),
    undefined,
  );
  assert.equal(proxyFor(new URL("http://127.0.0.1:3000/"), env), undefined);
});

test("fetchWithProxy sends HTTP requests through the configured proxy", async () => {
  let seenUrl: string | undefined;
  const server = createServer((request, response) => {
    seenUrl = request.url;
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("proxied");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const response = await fetchWithProxy(
      "http://example.com/path?q=1",
      {},
      { HTTP_PROXY: `http://127.0.0.1:${port}` },
    );
    assert.equal(await response.text(), "proxied");
    assert.equal(seenUrl, "http://example.com/path?q=1");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
