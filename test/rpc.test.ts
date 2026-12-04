import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

const rpcPath = path.resolve(import.meta.dirname, "..", "src", "rpc.ts");

test("session commands cannot run during a turn and retries arrive as notices", async () => {
  let posts = 0;
  const held: Array<import("node:http").ServerResponse> = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            data: [{ id: "test-model", context_length: 123456 }],
          }),
        );
        return;
      }
      posts++;
      if (posts === 1) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "try once more" } }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      held.push(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;

  const data = mkdtempSync(path.join(tmpdir(), "justcode-rpc-data-"));
  const home = mkdtempSync(path.join(tmpdir(), "justcode-rpc-home-"));
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-rpc-cwd-"));
  const child = spawn(
    process.execPath,
    [
      rpcPath,
      "--cwd",
      cwd,
      "--base-url",
      `http://127.0.0.1:${address.port}/v1`,
      "--api-key",
      "test",
      "--model",
      "test-model",
      "--build",
    ],
    {
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        XDG_DATA_HOME: data,
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  const events: Array<Record<string, unknown>> = [];
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    try {
      const value = JSON.parse(line) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        events.push(value as Record<string, unknown>);
      }
    } catch {
      // Ignore non-protocol output.
    }
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  const waitFor = async (
    predicate: (event: Record<string, unknown>) => boolean,
    label: string,
  ): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const found = events.find(predicate);
      if (found) return found;
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${label}; stderr: ${stderr}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  try {
    await waitFor((event) => event.type === "ready", "ready");

    // The endpoint's context_length replaces the configured default.
    await waitFor(
      (event) => event.type === "usage" && event.context_window === 123456,
      "context window from /models",
    );

    child.stdin.write(`${JSON.stringify({ type: "prompt", text: "hello" })}\n`);
    await waitFor((event) => event.type === "turn_start", "turn start");
    const retry = await waitFor(
      (event) => event.type === "notice" && /Request failed/.test(String(event.text)),
      "retry notice",
    );
    assert.match(String(retry.text), /retrying/i);

    child.stdin.write(
      `${JSON.stringify({ type: "prompt", text: "next task", mode: "queue" })}\n`,
    );
    const queued = await waitFor(
      (event) =>
        event.type === "queue" &&
        Array.isArray(event.queued) &&
        event.queued.includes("next task"),
      "queued prompt",
    );
    assert.deepEqual(queued.steering, []);

    child.stdin.write(
      `${JSON.stringify({ type: "prompt", text: "focus on failures", mode: "steer" })}\n`,
    );
    const steered = await waitFor(
      (event) =>
        event.type === "queue" &&
        Array.isArray(event.steering) &&
        event.steering.includes("focus on failures"),
      "steering prompt",
    );
    assert.deepEqual(steered.queued, ["next task"]);

    child.stdin.write(
      `${JSON.stringify({
        type: "command",
        id: "req_test",
        name: "session.clear",
        args: {},
      })}\n`,
    );
    const blocked = await waitFor(
      (event) =>
        event.type === "notice" &&
        /Wait for the current request to finish/.test(String(event.text)),
      "blocked notice",
    );
    assert.match(String(blocked.text), /Wait for the current request/);

    const response = await waitFor(
      (event) => event.type === "response" && event.id === "req_test",
      "session.clear response",
    );
    assert.equal(response.ok, false);
    assert.match(String(response.error), /Wait for the current request/);
  } finally {
    try {
      child.stdin.write(`${JSON.stringify({ type: "cancel" })}\n`);
      child.stdin.write(`${JSON.stringify({ type: "shutdown" })}\n`);
    } catch {
      // The child may already be gone.
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 2000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    for (const response of held) response.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
