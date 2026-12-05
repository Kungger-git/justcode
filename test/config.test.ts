import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  applyOpenRouterKey,
  defaultConfig,
  isOpenRouter,
  loadConfig,
} from "../src/config.ts";
import { readDotEnv } from "../src/dotenv.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function write(file: string, contents: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function setup(): { home: string; cwd: string } {
  return { home: tempDir("justcode-home-"), cwd: tempDir("justcode-cwd-") };
}

test("uses OpenRouter defaults", () => {
  const config = defaultConfig();
  assert.equal(config.baseUrl, DEFAULT_BASE_URL);
  assert.equal(config.model, DEFAULT_MODEL);
});

test("reads OPENROUTER_KEY from the home .env", () => {
  const { home, cwd } = setup();
  write(path.join(home, ".env"), "OPENROUTER_KEY=home-key\n");

  const config = loadConfig(cwd, { home, env: {} });

  assert.equal(config.apiKey, "home-key");
  assert.equal(config.baseUrl, "https://openrouter.ai/api/v1");
});

test("a project .env wins over the home .env", () => {
  const { home, cwd } = setup();
  write(path.join(home, ".env"), "OPENROUTER_KEY=home-key\n");
  write(path.join(cwd, ".env"), "OPENROUTER_KEY=project-key\n");

  const config = loadConfig(cwd, { home, env: {} });

  assert.equal(config.apiKey, "project-key");
});

test("the real environment wins over .env files", () => {
  const { home, cwd } = setup();
  write(path.join(home, ".env"), "OPENROUTER_KEY=file-key\n");

  const config = loadConfig(cwd, { home, env: { OPENROUTER_KEY: "env-key" } });

  assert.equal(config.apiKey, "env-key");
});

test("JUSTCODE_API_KEY wins over OPENROUTER_KEY", () => {
  const { home, cwd } = setup();
  write(path.join(home, ".env"), "OPENROUTER_KEY=file-key\n");

  const config = loadConfig(cwd, {
    home,
    env: { JUSTCODE_API_KEY: "explicit-key", OPENROUTER_KEY: "env-key" },
  });

  assert.equal(config.apiKey, "explicit-key");
});

test("an explicit config key wins over OPENROUTER_KEY", () => {
  const { home, cwd } = setup();
  write(path.join(home, ".env"), "OPENROUTER_KEY=file-key\n");
  write(path.join(cwd, "justcode.json"), JSON.stringify({ apiKey: "config-key" }));

  const config = loadConfig(cwd, { home, env: {} });

  assert.equal(config.apiKey, "config-key");
});

test("OPENROUTER_KEY is ignored for non-OpenRouter endpoints", () => {
  const { home, cwd } = setup();
  write(path.join(home, ".env"), "OPENROUTER_KEY=file-key\n");

  const config = loadConfig(cwd, {
    home,
    env: { JUSTCODE_BASE_URL: "https://example.com/v1" },
  });

  assert.equal(config.apiKey, undefined);
});

test("applyOpenRouterKey fills the key after --base-url selects OpenRouter", () => {
  const { home, cwd } = setup();
  write(path.join(home, ".env"), "OPENROUTER_KEY=file-key\n");
  const config = loadConfig(cwd, {
    home,
    env: { JUSTCODE_BASE_URL: "https://example.com/v1" },
  });
  assert.equal(config.apiKey, undefined);

  config.baseUrl = "https://openrouter.ai/api/v1";
  applyOpenRouterKey(config, { home, cwd, env: {} });

  assert.equal(config.apiKey, "file-key");
});

test("applyOpenRouterKey never replaces an explicit key", () => {
  const { home, cwd } = setup();
  write(path.join(home, ".env"), "OPENROUTER_KEY=file-key\n");
  const config = defaultConfig();
  config.apiKey = "cli-key";

  applyOpenRouterKey(config, { home, cwd, env: {} });

  assert.equal(config.apiKey, "cli-key");
});

test("loading config does not copy .env values into process.env", () => {
  const { home, cwd } = setup();
  write(path.join(home, ".env"), "OPENROUTER_KEY=file-key\n");
  const before = process.env.OPENROUTER_KEY;

  const config = loadConfig(cwd, { home, env: {} });

  assert.equal(config.apiKey, "file-key");
  assert.equal(process.env.OPENROUTER_KEY, before);
});

test("recognises OpenRouter hosts", () => {
  assert.equal(isOpenRouter("https://openrouter.ai/api/v1"), true);
  assert.equal(isOpenRouter("openrouter.ai/api/v1"), true);
  assert.equal(isOpenRouter("https://eu.openrouter.ai/api/v1"), true);
  assert.equal(isOpenRouter("https://example.com/v1"), false);
  assert.equal(isOpenRouter("not a url"), false);
});

test("JUSTCODE_REASONING_EFFORT sets and validates the effort", () => {
  const { home, cwd } = setup();

  const high = loadConfig(cwd, { home, env: { JUSTCODE_REASONING_EFFORT: "max" } });
  assert.equal(high.reasoningEffort, "max");

  const off = loadConfig(cwd, { home, env: { JUSTCODE_REASONING_EFFORT: "off" } });
  assert.equal(off.reasoningEffort, "none");

  assert.throws(
    () => loadConfig(cwd, { home, env: { JUSTCODE_REASONING_EFFORT: "turbo" } }),
    /JUSTCODE_REASONING_EFFORT/,
  );
});

test("config reasoningEffort is validated", () => {
  const { home, cwd } = setup();
  write(path.join(cwd, "justcode.json"), JSON.stringify({ reasoningEffort: "medium" }));
  assert.equal(loadConfig(cwd, { home, env: {} }).reasoningEffort, "medium");

  write(path.join(cwd, "justcode.json"), JSON.stringify({ reasoningEffort: "turbo" }));
  assert.throws(() => loadConfig(cwd, { home, env: {} }), /Invalid reasoningEffort/);
});

test("parses .env quoting, export, and comments", () => {
  const { cwd } = setup();
  const file = path.join(cwd, ".env");
  write(
    file,
    [
      "# comment",
      "export OPENROUTER_KEY=\"quoted\\nkey\"",
      "OTHER='single value'",
      "PLAIN=value # trailing",
      "EMPTY=",
      "NOT A LINE",
    ].join("\n"),
  );

  const values = readDotEnv(file);

  assert.equal(values.OPENROUTER_KEY, "quoted\nkey");
  assert.equal(values.OTHER, "single value");
  assert.equal(values.PLAIN, "value");
  assert.equal(values.EMPTY, "");
  assert.equal("NOT" in values, false);
});

test("named profiles set the endpoint, key, and model", () => {
  const { home, cwd } = setup();
  write(
    path.join(home, ".config", "justcode", "config.json"),
    JSON.stringify({
      profile: "work",
      profiles: {
        work: {
          baseUrl: "https://work.example/v1/",
          apiKey: "work-key",
          model: "work-model",
          provider: "anthropic",
        },
      },
    }),
  );

  const config = loadConfig(cwd, { home, env: {} });
  assert.equal(config.baseUrl, "https://work.example/v1");
  assert.equal(config.apiKey, "work-key");
  assert.equal(config.model, "work-model");
  assert.equal(config.provider, "anthropic");
});

test("JUSTCODE_PROFILE selects a profile and the environment still wins", () => {
  const { home, cwd } = setup();
  write(
    path.join(cwd, "justcode.json"),
    JSON.stringify({
      profiles: {
        fast: { baseUrl: "https://fast.example/v1", model: "fast-model" },
      },
    }),
  );

  const selected = loadConfig(cwd, { home, env: { JUSTCODE_PROFILE: "fast" } });
  assert.equal(selected.baseUrl, "https://fast.example/v1");
  assert.equal(selected.model, "fast-model");

  const overridden = loadConfig(cwd, {
    home,
    env: { JUSTCODE_PROFILE: "fast", JUSTCODE_MODEL: "env-model" },
  });
  assert.equal(overridden.model, "env-model");
});

test("an unknown profile is a clear error", () => {
  const { home, cwd } = setup();
  write(path.join(cwd, "justcode.json"), JSON.stringify({ profile: "missing", profiles: {} }));
  assert.throws(() => loadConfig(cwd, { home, env: {} }), /Unknown profile "missing"/);
});

test("bell is parsed from config and the environment", () => {
  const { home, cwd } = setup();
  assert.equal(defaultConfig().bell, false);

  write(path.join(cwd, "justcode.json"), JSON.stringify({ bell: true }));
  assert.equal(loadConfig(cwd, { home, env: {} }).bell, true);

  assert.equal(loadConfig(cwd, { home, env: { JUSTCODE_BELL: "1" } }).bell, true);
});

test("MCP servers accept per-tool enable and disable lists", () => {
  const { home, cwd } = setup();
  write(
    path.join(cwd, "justcode.json"),
    JSON.stringify({
      mcpServers: {
        fake: {
          transport: "stdio",
          command: "node",
          enabledTools: ["echo"],
          disabledTools: ["danger"],
        },
      },
    }),
  );
  const config = loadConfig(cwd, { home, env: {} });
  assert.deepEqual(config.mcpServers.fake.enabledTools, ["echo"]);
  assert.deepEqual(config.mcpServers.fake.disabledTools, ["danger"]);
});

test("new feature sections have safe defaults", () => {
  const config = defaultConfig();
  assert.deepEqual(config.fallback.chain, []);
  assert.equal(config.fallback.onProviderError, true);
  assert.equal(config.critic.enabled, false);
  assert.equal(config.critic.model, undefined);
  assert.equal(config.toolRepair.enabled, true);
  assert.equal(config.toolRepair.nudgeRetries, 2);
  assert.equal(config.budget.sessionUsd, undefined);
  assert.equal(config.budget.unknownPricing, "block");
  assert.equal(config.goal.judgeModel, undefined);
  assert.equal(config.packageCheck.installMode, "block");
  assert.equal(config.packageCheck.importMode, "warn");
});

test("new feature sections validate and merge", () => {
  const { home, cwd } = setup();
  write(
    path.join(cwd, "justcode.json"),
    JSON.stringify({
      fallback: { chain: ["openai/gpt-4.1", "anthropic/claude-sonnet-4"], escalateAfter: 3 },
      critic: { enabled: true, model: "anthropic/claude-sonnet-4", on: ["tests"] },
      toolRepair: { enabled: false, nudgeRetries: 0 },
      budget: { sessionUsd: 5, turnUsd: 0.5, unknownPricing: "warn" },
      goal: { judgeModel: "openai/gpt-4.1", maxIterations: 4 },
      packageCheck: { enabled: false, registries: { npm: "https://example.test/" } },
    }),
  );
  const config = loadConfig(cwd, { home, env: {} });
  assert.deepEqual(config.fallback.chain, ["openai/gpt-4.1", "anthropic/claude-sonnet-4"]);
  assert.equal(config.fallback.escalateAfter, 3);
  assert.equal(config.critic.enabled, true);
  assert.deepEqual(config.critic.on, ["tests"]);
  assert.equal(config.toolRepair.enabled, false);
  assert.equal(config.budget.sessionUsd, 5);
  assert.equal(config.budget.unknownPricing, "warn");
  assert.equal(config.goal.maxIterations, 4);
  assert.equal(config.packageCheck.enabled, false);
  assert.equal(config.packageCheck.registries.npm, "https://example.test");

  write(
    path.join(cwd, "justcode.json"),
    JSON.stringify({ budget: { sessionUsd: -1 } }),
  );
  assert.throws(() => loadConfig(cwd, { home, env: {} }), /budget\.sessionUsd/);
});

test("secret deny rules survive a user permissionRules list", () => {
  const { home, cwd } = setup();
  write(
    path.join(cwd, "justcode.json"),
    JSON.stringify({ permissionRules: [{ tool: "bash", pattern: "npm*", mode: "allow" }] }),
  );
  const config = loadConfig(cwd, { home, env: {} });
  assert.ok(config.permissionRules.some((rule) => rule.mode === "deny" && rule.pattern === ".env"));
  assert.ok(
    config.permissionRules.some(
      (rule) => rule.tool === "bash" && rule.pattern === "npm*" && rule.mode === "allow",
    ),
  );
});
