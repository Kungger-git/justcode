import assert from "node:assert/strict";
import { test } from "node:test";
import { differentModelFamily, modelFamily, sameModelFamily } from "../src/model-family.ts";

test("modelFamily extracts the vendor from common model ids", () => {
  assert.equal(modelFamily("openai/gpt-4.1"), "openai");
  assert.equal(modelFamily("anthropic:claude-sonnet-4"), "anthropic");
  assert.equal(modelFamily("claude-sonnet-4"), "anthropic");
  assert.equal(modelFamily("gpt-4.1"), "openai");
  assert.equal(modelFamily("google/gemini-2.5-pro"), "google");
  assert.equal(modelFamily("acme/unknown-model"), "acme");
  assert.equal(modelFamily(""), "");
});

test("sameModelFamily compares vendors, not versions", () => {
  assert.equal(sameModelFamily("openai/gpt-4.1", "openai/gpt-4.1-mini"), true);
  assert.equal(sameModelFamily("claude-sonnet-4", "claude-opus-4"), true);
  assert.equal(sameModelFamily("claude-sonnet-4", "anthropic/claude-opus-4"), true);
  assert.equal(sameModelFamily("gpt-4.1", "openai/gpt-4.1-mini"), true);
  assert.equal(differentModelFamily("openai/gpt-4.1", "anthropic/claude-sonnet-4"), true);
  assert.equal(differentModelFamily("", "openai/gpt-4.1"), false);
});
