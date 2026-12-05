import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { terminateProcess } from "../src/process.ts";
import { startMockServer } from "./mock-server.ts";

interface AcpClient {
  child: ChildProcessWithoutNullStreams;
  request(method: string, params?: unknown): Promise<any>;
  notify(method: string, params?: unknown): void;
  notifications: Array<{ method: string; params: any }>;
  waitForNotification(
    predicate: (notification: { method: string; params: any }) => boolean,
    timeoutMs?: number,
  ): Promise<{ method: string; params: any }>;
  close(): Promise<void>;
}

function startClient(cwd: string, baseUrl: string): AcpClient {
  const child = spawn(
    process.execPath,
    [
      path.join(import.meta.dirname, "..", "src", "acp.ts"),
      "--cwd",
      cwd,
      "--base-url",
      baseUrl,
      "--api-key",
      "test",
      "-m",
      "test-model",
      "--yolo",
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const notifications: Array<{ method: string; params: any }> = [];
  const pending = new Map<number, (value: any) => void>();
  const waiters: Array<() => void> = [];
  let nextId = 1;
  let stderr = "";

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line) as {
      id?: number;
      method?: string;
      params?: any;
      result?: any;
      error?: { message: string };
    };
    if (typeof message.id === "number") {
      const resolve = pending.get(message.id);
      if (!resolve) return;
      pending.delete(message.id);
      resolve(message);
      return;
    }
    if (message.method) {
      notifications.push({ method: message.method, params: message.params });
      for (let index = waiters.length - 1; index >= 0; index -= 1) {
        const wake = waiters[index];
        waiters.splice(index, 1);
        wake();
      }
    }
  });

  child.on("exit", (code) => {
    if (code !== 0 && code !== null) {
      for (const resolve of pending.values()) {
        resolve({ error: { message: `ACP server exited with ${code}: ${stderr}` } });
      }
    }
  });

  return {
    child,
    notifications,
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
    waitForNotification(predicate, timeoutMs = 5000) {
      return new Promise((resolve, reject) => {
        const match = notifications.find(predicate);
        if (match) {
          resolve(match);
          return;
        }
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for notification. stderr: ${stderr}`));
        }, timeoutMs);
        const wake = () => {
          const found = notifications.find(predicate);
          if (!found) {
            waiters.push(wake);
            return;
          }
          clearTimeout(timer);
          resolve(found);
        };
        waiters.push(wake);
      });
    },
    async close() {
      child.stdin.end();
      await terminateProcess(child);
    },
  };
}

test("ACP initialize, session/new, prompt, and close", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-acp-"));
  const data = mkdtempSync(path.join(tmpdir(), "justcode-acp-data-"));
  const config = mkdtempSync(path.join(tmpdir(), "justcode-acp-config-"));
  process.env.XDG_DATA_HOME = data;
  process.env.XDG_CONFIG_HOME = config;
  const server = await startMockServer([{ content: "hello from acp" }]);
  const client = startClient(cwd, server.baseUrl);
  try {
    const init = await client.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    assert.equal(init.result.protocolVersion, 1);
    assert.equal(init.result.agentInfo.name, "justcode");
    assert.equal(init.result.agentCapabilities.loadSession, true);

    const created = await client.request("session/new", { cwd, mcpServers: [] });
    assert.ok(created.result.sessionId);
    assert.equal(created.result.modes.currentModeId, "build");
    assert.deepEqual(
      created.result.modes.availableModes.map((mode: { id: string }) => mode.id),
      ["plan", "build", "auto"],
    );

    const prompt = await client.request("session/prompt", {
      sessionId: created.result.sessionId,
      prompt: [{ type: "text", text: "say hello" }],
    });
    assert.equal(prompt.result.stopReason, "end_turn");
    const chunks = client.notifications
      .filter(
        (notification) =>
          notification.method === "session/update" &&
          notification.params.sessionId === created.result.sessionId &&
          notification.params.update?.sessionUpdate === "agent_message_chunk",
      )
      .map((notification) => notification.params.update.content.text as string);
    assert.equal(chunks.join(""), "hello from acp");

    const setMode = await client.request("session/set_mode", {
      sessionId: created.result.sessionId,
      modeId: "auto",
    });
    assert.ok(setMode.result);
    const modeUpdate = await client.waitForNotification(
      (notification) =>
        notification.method === "session/update" &&
        notification.params.update?.sessionUpdate === "current_mode_update",
    );
    assert.equal(modeUpdate.params.update.currentModeId, "auto");

    const closed = await client.request("session/close", {
      sessionId: created.result.sessionId,
    });
    assert.ok(closed.result);
  } finally {
    await client.close();
    await server.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(config, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("ACP returns a JSON-RPC error for unknown methods", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-acp-err-"));
  const client = startClient(cwd, "http://127.0.0.1:9");
  try {
    const response = await client.request("nope/nothing", {});
    assert.match(response.error.message, /Unsupported ACP method/);
  } finally {
    await client.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
