import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseCliArgs } from "../src/args.ts";
import { startMockServer } from "./mock-server.ts";

const cliPath = path.resolve(import.meta.dirname, "..", "src", "cli.ts");

test("output format flags parse and reject unknown values", () => {
  const args = parseCliArgs(["-p", "--output-format", "stream-json", "say hello"]);
  assert.equal(args.print, true);
  assert.equal(args.outputFormat, "stream-json");
  assert.equal(args.prompt, "say hello");

  assert.throws(
    () => parseCliArgs(["--output-format", "yaml", "hi"]),
    /Invalid output format/,
  );
});

async function runCli(
  format: string,
  server: { baseUrl: string },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const home = mkdtempSync(path.join(tmpdir(), "justcode-output-home-"));
  const data = mkdtempSync(path.join(tmpdir(), "justcode-output-data-"));
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-output-cwd-"));
  const child = spawn(
    process.execPath,
    [
      cliPath,
      "-p",
      "--output-format",
      format,
      "--base-url",
      server.baseUrl,
      "--api-key",
      "test",
      "--model",
      "test-model",
      "--build",
      "say hello",
    ],
    {
      cwd,
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        XDG_DATA_HOME: data,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const code = await new Promise<number | null>((resolve) =>
    child.on("exit", (value) => resolve(value)),
  );
  return { code, stdout, stderr };
}

test("json output is a single result object", async () => {
  const server = await startMockServer([{ content: "Hello from the model." }]);
  try {
    const result = await runCli("json", server);
    assert.equal(result.code, 0, result.stderr);
    const lines = result.stdout.trim().split("\n");
    assert.equal(lines.length, 1);
    const payload = JSON.parse(lines[0]) as Record<string, unknown>;
    assert.equal(payload.type, "result");
    assert.equal(payload.text, "Hello from the model.");
    assert.equal(payload.model, "test-model");
    assert.ok(payload.session_id);
    assert.ok(payload.usage);
  } finally {
    await server.close();
  }
});

test("stream-json emits incremental events and a final result", async () => {
  const server = await startMockServer([{ content: "Streaming output." }]);
  try {
    const result = await runCli("stream-json", server);
    assert.equal(result.code, 0, result.stderr);
    const events = result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(events.some((event) => event.type === "text"));
    const last = events[events.length - 1];
    assert.equal(last.type, "result");
    assert.equal(last.text, "Streaming output.");
  } finally {
    await server.close();
  }
});
