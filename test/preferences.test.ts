import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { applyArgsToConfig, createArgs, parseArgs } from "../src/args.ts";
import { loadConfig } from "../src/config.ts";
import { Controller } from "../src/controller.ts";
import {
  loadPreferences,
  preferencesPath,
  updatePreferences,
} from "../src/preferences.ts";
import { startMockServer } from "./mock-server.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

async function withEnv<T>(
  values: Record<string, string | undefined>,
  run: () => Promise<T> | T,
): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("preferences override config files but stay below env and flags", () => {
  const home = tempDir("justcode-pref-home-");
  const cwd = tempDir("justcode-pref-cwd-");
  const configRoot = tempDir("justcode-pref-config-");
  const env = { XDG_CONFIG_HOME: configRoot };
  writeFileSync(
    path.join(cwd, "justcode.json"),
    JSON.stringify({
      model: "project-model",
      reasoningEffort: "low",
      mode: "plan",
      showReasoning: false,
    }),
  );
  updatePreferences(
    {
      model: "remembered-model",
      reasoningEffort: "high",
      mode: "build",
      showReasoning: true,
    },
    { home, env },
  );

  const remembered = loadConfig(cwd, { home, env });
  assert.equal(remembered.model, "remembered-model");
  assert.equal(remembered.reasoningEffort, "high");
  assert.equal(remembered.mode, "build");
  assert.equal(remembered.showReasoning, true);

  const environment = loadConfig(cwd, {
    home,
    env: {
      ...env,
      JUSTCODE_MODEL: "env-model",
      JUSTCODE_REASONING_EFFORT: "minimal",
    },
  });
  assert.equal(environment.model, "env-model");
  assert.equal(environment.reasoningEffort, "minimal");

  const flagged = loadConfig(cwd, { home, env });
  const args = parseArgs(["--build", "--reasoning-effort", "max"]);
  args.model = "flag-model";
  applyArgsToConfig(flagged, args);
  assert.equal(flagged.model, "flag-model");
  assert.equal(flagged.reasoningEffort, "max");
  assert.equal(flagged.mode, "build");
});

test("clearing effort and malformed preference files are handled safely", () => {
  const home = tempDir("justcode-pref-home-");
  const cwd = tempDir("justcode-pref-cwd-");
  const env = { XDG_CONFIG_HOME: tempDir("justcode-pref-config-") };
  writeFileSync(path.join(cwd, "justcode.json"), JSON.stringify({ reasoningEffort: "low" }));
  updatePreferences({ reasoningEffort: null }, { home, env });
  assert.equal(loadConfig(cwd, { home, env }).reasoningEffort, undefined);

  writeFileSync(preferencesPath({ home, env }), "{not json");
  assert.deepEqual(loadPreferences({ home, env }), {});
  assert.equal(loadConfig(cwd, { home, env }).reasoningEffort, "low");
});

test("controller changes are remembered by the next launch", async () => {
  const home = tempDir("justcode-pref-home-");
  const cwd = tempDir("justcode-pref-cwd-");
  const configRoot = tempDir("justcode-pref-config-");
  const dataRoot = tempDir("justcode-pref-data-");
  const server = await startMockServer([{ content: "ok" }]);
  try {
    await withEnv(
      {
        HOME: home,
        XDG_CONFIG_HOME: configRoot,
        XDG_DATA_HOME: dataRoot,
      },
      async () => {
        const firstArgs = createArgs(cwd);
        firstArgs.baseUrl = server.baseUrl;
        firstArgs.apiKey = "test";
        firstArgs.model = "first-model";
        const first = new Controller({
          cwd,
          args: firstArgs,
          ui: { onText() {} },
          events: {},
          persistPreferences: true,
        });
        await first.command("model.set", { model: "second-model" });
        await first.command("reasoning.effort", { effort: "high" });
        await first.command("reasoning.set", { enabled: true });
        await first.command("mode.set", { mode: "build" });

        const nextArgs = createArgs(cwd);
        nextArgs.baseUrl = server.baseUrl;
        nextArgs.apiKey = "test";
        const second = new Controller({
          cwd,
          args: nextArgs,
          ui: { onText() {} },
          events: {},
          persistPreferences: true,
        });
        assert.equal(second.config.model, "second-model");
        assert.equal(second.config.reasoningEffort, "high");
        assert.equal(second.config.showReasoning, true);
        assert.equal(second.permissions.mode(), "build");
        assert.equal(second.session.model, "second-model");

        await second.command("reasoning.effort", { effort: "auto" });
        writeFileSync(
          path.join(cwd, "justcode.json"),
          JSON.stringify({ reasoningEffort: "low" }),
        );
        const thirdArgs = createArgs(cwd);
        thirdArgs.baseUrl = server.baseUrl;
        thirdArgs.apiKey = "test";
        const third = new Controller({
          cwd,
          args: thirdArgs,
          ui: { onText() {} },
          events: {},
        });
        assert.equal(third.config.reasoningEffort, undefined);
      },
    );
  } finally {
    await server.close();
  }
});

test("explicit CLI mode flags override the remembered mode", async () => {
  const home = tempDir("justcode-pref-home-");
  const cwd = tempDir("justcode-pref-cwd-");
  const configRoot = tempDir("justcode-pref-config-");
  const dataRoot = tempDir("justcode-pref-data-");
  updatePreferences({ mode: "auto", model: "remembered-model" }, { home, env: { XDG_CONFIG_HOME: configRoot } });
  const server = await startMockServer([{ content: "ok" }]);
  try {
    await withEnv(
      {
        HOME: home,
        XDG_CONFIG_HOME: configRoot,
        XDG_DATA_HOME: dataRoot,
      },
      () => {
        const args = parseArgs(["--build"], { allowCwd: true });
        args.cwd = cwd;
        args.baseUrl = server.baseUrl;
        args.apiKey = "test";
        const controller = new Controller({
          cwd,
          args,
          ui: { onText() {} },
          events: {},
        });
        assert.equal(controller.config.model, "remembered-model");
        assert.equal(controller.permissions.mode(), "build");
      },
    );
  } finally {
    await server.close();
  }
});
