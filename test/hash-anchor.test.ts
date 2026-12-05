import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertFileHash,
  assertRegionHash,
  formatHash,
  hashContent,
  hashRegion,
  isRegionAnchor,
  normalizeHash,
} from "../src/hash-anchor.ts";

test("hashes are stable and accept the sha256 prefix", () => {
  const hash = hashContent("hello\n");
  assert.equal(hash.length, 64);
  assert.equal(normalizeHash(formatHash(hash)), hash);
  assert.equal(normalizeHash(hash.slice(0, 12)), hash.slice(0, 12));
  assert.throws(() => normalizeHash("not-a-hash"), /Invalid hash/);
});

test("region hashes cover the requested lines", () => {
  const content = "one\ntwo\nthree\nfour\n";
  assert.equal(hashRegion(content, 2, 3), hashContent("two\nthree"));
  assert.equal(isRegionAnchor({ startLine: 2, endLine: 3, hash: "abc" }), true);
  assert.equal(isRegionAnchor({ startLine: 3, endLine: 2, hash: "abc" }), false);
});

test("assertFileHash rejects a stale file with a clear message", () => {
  const original = "alpha\n";
  const expected = hashContent(original);
  assert.doesNotThrow(() => assertFileHash(original, expected, "a.txt"));
  assert.throws(
    () => assertFileHash("beta\n", expected, "a.txt"),
    /a\.txt no longer matches the expected hash/,
  );
});

test("assertRegionHash rejects a changed region", () => {
  const content = "one\ntwo\nthree\n";
  const anchor = { startLine: 2, endLine: 2, hash: hashRegion(content, 2, 2) };
  assert.doesNotThrow(() => assertRegionHash(content, anchor, "a.txt"));
  assert.throws(
    () => assertRegionHash("one\nTWO\nthree\n", anchor, "a.txt"),
    /Lines 2-2 of a\.txt/,
  );
});
