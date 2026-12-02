import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  DEFAULT_BASE_URL,
  DEFAULT_FALLBACK_MODELS,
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
  assert.deepEqual(config.fallbackModels, DEFAULT_FALLBACK_MODELS);
  assert.equal(config.autoFallback, true);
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
  assert.deepEqual(config.fallbackModels, []);
});

test("custom fallback models survive a non-OpenRouter endpoint", () => {
  const { home, cwd } = setup();
  write(
    path.join(cwd, "justcode.json"),
    JSON.stringify({
      baseUrl: "http://127.0.0.1:11434/v1",
      fallbackModels: ["qwen2.5-coder:14b"],
    }),
  );

  const config = loadConfig(cwd, { home, env: {} });

  assert.deepEqual(config.fallbackModels, ["qwen2.5-coder:14b"]);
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
