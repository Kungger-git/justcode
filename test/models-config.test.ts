import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { parseModelsPayload, parsePricing } from "../src/models/parse.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

test("parses OpenRouter models with context, capabilities, and cache pricing", () => {
  const models = parseModelsPayload({
    data: [
      {
        id: "anthropic/claude-sonnet-4",
        name: "Claude Sonnet 4",
        context_length: 200000,
        top_provider: { max_completion_tokens: 64000 },
        pricing: {
          prompt: 0.000003,
          completion: 0.000015,
          input_cache_read: 0.0000003,
          input_cache_write: 0.00000375,
        },
        supported_parameters: ["tools", "reasoning"],
        architecture: { input_modalities: ["text", "image"] },
      },
    ],
  });

  assert.equal(models.length, 1);
  const model = models[0];
  assert.equal(model.id, "anthropic/claude-sonnet-4");
  assert.equal(model.contextWindow, 200000);
  assert.equal(model.maxOutputTokens, 64000);
  assert.equal(model.pricing?.input, 3);
  assert.equal(model.pricing?.output, 15);
  assert.equal(model.pricing?.cacheRead, 0.3);
  assert.equal(model.pricing?.cacheWrite, 3.75);
  assert.equal(model.capabilities.tools, true);
  assert.equal(model.capabilities.reasoning, true);
  assert.equal(model.capabilities.vision, true);
});

test("parses generic per-million pricing and ignores unusable data", () => {
  assert.deepEqual(parsePricing({ input: 1.5, output: 4 }), { input: 1.5, output: 4 });
  assert.equal(parsePricing({ input: "nope", output: -1 }), undefined);
  assert.equal(parsePricing(null), undefined);

  const models = parseModelsPayload([{ id: "small", context_window: 4096 }]);
  assert.equal(models[0].contextWindow, 4096);
  assert.equal(models[0].pricing, undefined);
});

test("validates MCP, hooks, checks, skills, and permission rules from config", () => {
  const home = tempDir("justcode-config-home-");
  const cwd = tempDir("justcode-config-cwd-");
  mkdirSync(path.join(home, ".config", "justcode"), { recursive: true });
  writeFileSync(
    path.join(home, ".config", "justcode", "config.json"),
    JSON.stringify({
      provider: "anthropic",
      smallModel: "small-model",
      mcpToolSearchThreshold: 5,
      skillsDirs: ["./team-skills"],
      websearch: { provider: "tavily", apiKey: "key" },
      permissions: {
        "bash(npm test*)": "allow",
        "write(docs/*)": "deny",
      },
      mcpServers: {
        docs: {
          transport: "stdio",
          command: "docs-server",
          args: ["--stdio"],
          env: { TOKEN: "x" },
        },
        remote: { transport: "http", url: "https://example.test/mcp" },
      },
      hooks: [
        { event: "PreToolUse", matcher: "write", command: "lint-hook" },
      ],
      postEditChecks: [
        { command: "npm test", globs: ["src/**/*.ts"], timeoutMs: 5000 },
      ],
    }),
  );

  const config = loadConfig(cwd, { home, env: {} });
  assert.equal(config.provider, "anthropic");
  assert.equal(config.smallModel, "small-model");
  assert.equal(config.mcpToolSearchThreshold, 5);
  assert.deepEqual(config.skillsDirs, ["./team-skills"]);
  assert.equal(config.websearch?.provider, "tavily");
  assert.equal(config.mcpServers.docs.command, "docs-server");
  assert.deepEqual(config.mcpServers.docs.args, ["--stdio"]);
  assert.equal(config.mcpServers.remote.url, "https://example.test/mcp");
  assert.equal(config.hooks[0].event, "PreToolUse");
  assert.equal(config.postEditChecks[0].name, "npm");
  assert.deepEqual(config.postEditChecks[0].globs, ["src/**/*.ts"]);
  assert.deepEqual(
    config.permissionRules.slice(-2).map((rule) => [rule.tool, rule.pattern, rule.mode]),
    [
      ["bash", "npm test*", "allow"],
      ["write", "docs/*", "deny"],
    ],
  );
  assert.ok(
    config.permissionRules.some(
      (rule) => rule.pattern === ".env" && rule.mode === "deny",
    ),
  );
});

test("rejects malformed MCP server configuration", () => {
  const home = tempDir("justcode-config-bad-home-");
  const cwd = tempDir("justcode-config-bad-cwd-");
  mkdirSync(path.join(home, ".config", "justcode"), { recursive: true });
  writeFileSync(
    path.join(home, ".config", "justcode", "config.json"),
    JSON.stringify({ mcpServers: { broken: { transport: "stdio" } } }),
  );

  assert.throws(
    () => loadConfig(cwd, { home, env: {} }),
    /mcpServers\.broken\.command is required/,
  );
});
