import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import {
  checkImports,
  checkInstallCommand,
  clearPackageCache,
  extractImports,
  parseInstallCommand,
} from "../src/package-check.ts";

function workspace(): string {
  return mkdtempSync(path.join(tmpdir(), "justcode-packages-"));
}

function response(status: number): Response {
  return new Response(status === 200 ? "{}" : "not found", { status });
}

test("install commands are parsed across package managers", () => {
  assert.deepEqual(
    parseInstallCommand("npm install left-pad @scope/pkg@1.2.0").map((entry) => entry.name),
    ["left-pad", "@scope/pkg"],
  );
  assert.deepEqual(
    parseInstallCommand("pip install requests==2.0 flask").map((entry) => entry.name),
    ["requests", "flask"],
  );
  assert.deepEqual(
    parseInstallCommand("cargo add serde@1 tokio").map((entry) => entry.name),
    ["serde", "tokio"],
  );
  assert.deepEqual(parseInstallCommand("npm install ./local"), []);
});

test("a missing package blocks the install by default", async () => {
  clearPackageCache();
  const config = defaultConfig();
  const result = await checkInstallCommand("npm install missing-package", config, {
    fetchImpl: async () => response(404),
  });
  assert.equal(result.blocked, true);
  assert.match(result.text, /did not find/);
});

test("a network failure is advisory by default", async () => {
  clearPackageCache();
  const config = defaultConfig();
  const result = await checkInstallCommand("npm install maybe-package", config, {
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(result.blocked, false);
  assert.match(result.warning ?? "", /Could not verify/);
});

test("new imports are extracted and checked against the manifest", async () => {
  const cwd = workspace();
  writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ dependencies: {} }));
  const config = defaultConfig();
  const result = await checkImports(
    "app.ts",
    "",
    'import leftPad from "left-pad";\nimport fs from "node:fs";\n',
    config,
    cwd,
    { fetchImpl: async () => response(404) },
  );
  assert.equal(result.blocked, false);
  assert.deepEqual(result.missing, ["left-pad (npm)"]);
  assert.match(result.warning ?? "", /do not exist/);
});

test("declared imports do not hit the registry", async () => {
  const cwd = workspace();
  writeFileSync(
    path.join(cwd, "package.json"),
    JSON.stringify({ dependencies: { "left-pad": "^1.0.0" } }),
  );
  const config = defaultConfig();
  const result = await checkImports("app.ts", "", 'import "left-pad";\n', config, cwd, {
    fetchImpl: async () => {
      throw new Error("should not be called");
    },
  });
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.checked, ["left-pad (npm)"]);
});

test("extractImports ignores builtins and relative paths", () => {
  const refs = extractImports(
    "app.ts",
    'import fs from "node:fs";\nimport x from "./x.ts";\nimport y from "@scope/pkg";\n',
  );
  assert.deepEqual(refs.map((ref) => ref.packageName), ["@scope/pkg"]);
});
