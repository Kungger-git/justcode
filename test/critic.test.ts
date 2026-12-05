import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import { Critic } from "../src/critic.ts";

function criticConfig(allowSameFamily = false) {
  const config = defaultConfig();
  config.critic.enabled = true;
  config.critic.model = "anthropic/claude-sonnet-4";
  config.critic.allowSameFamily = allowSameFamily;
  return config;
}

test("critic only reviews a different model family by default", () => {
  const critic = new Critic(criticConfig());
  assert.equal(critic.enabled, true);
  assert.equal(critic.canReview("openai/gpt-4.1"), true);
  assert.equal(critic.canReview("anthropic/claude-opus-4"), false);
  assert.equal(critic.handles("plan"), true);
  assert.equal(critic.handles("tests"), true);
});

test("allowSameFamily lets a critic review its own family", () => {
  const critic = new Critic(criticConfig(true));
  assert.equal(critic.canReview("anthropic/claude-opus-4"), true);
});

test("block severity controls whether findings stop the turn", () => {
  const critic = new Critic(criticConfig());
  const medium = {
    verdict: "revise" as const,
    findings: [{ severity: "medium" as const, issue: "missing test", suggestion: "add one" }],
  };
  assert.equal(critic.shouldBlock(medium), false);
  assert.equal(critic.shouldBlock({ ...medium, findings: [{ ...medium.findings[0], severity: "high" }] }), true);
  assert.match(critic.format("plan", medium), /MEDIUM: missing test/);
});

test("a disabled critic never runs", () => {
  const config = defaultConfig();
  const critic = new Critic(config);
  assert.equal(critic.enabled, false);
  assert.equal(critic.canReview("openai/gpt-4.1"), false);
});
