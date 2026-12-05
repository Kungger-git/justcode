import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertPublicUrl,
  fetchPublicUrl,
  isPrivateAddress,
} from "../src/tools/webfetch.ts";

test("private, loopback, link-local, and CGNAT addresses are rejected", () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  assert.equal(isPrivateAddress("93.184.216.34"), false);
  assert.equal(isPrivateAddress("2606:2800:220:1:248:1893:25c8:1946"), false);
});

test("URLs are rejected when DNS resolves to a private address", async () => {
  await assert.rejects(
    assertPublicUrl(new URL("http://localhost/")),
    /private network/i,
  );
  await assert.rejects(
    assertPublicUrl(new URL("http://10.0.0.8/")),
    /private network/i,
  );
  const privateLookup = (async () => [
    { address: "192.168.10.20", family: 4 },
  ]) as unknown as typeof import("node:dns/promises").lookup;
  await assert.rejects(
    assertPublicUrl(new URL("http://internal.example/"), privateLookup),
    /private network/i,
  );
});

test("every redirect target is checked before it is fetched", async () => {
  let fetches = 0;
  const fakeFetch = async () => {
    fetches++;
    return new Response(null, {
      status: 302,
      headers: { location: "http://127.0.0.1/secret" },
    });
  };

  await assert.rejects(
    fetchPublicUrl(
      "http://93.184.216.34/",
      {},
      { fetch: fakeFetch as typeof fetch },
    ),
    /private network/i,
  );
  assert.equal(fetches, 1);
});
