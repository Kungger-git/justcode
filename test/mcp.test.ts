import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { McpManager } from "../src/mcp/manager.ts";

const SERVER = `
const readline = require("node:readline");
const lines = readline.createInterface({ input: process.stdin });
lines.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  let result = {};
  if (message.method === "initialize") {
    result = {
      protocolVersion: "2024-11-05",
      capabilities: {},
      serverInfo: { name: "fake", version: "1" },
    };
  } else if (message.method === "tools/list") {
    result = {
      tools: [
        {
          name: "echo",
          description: "Echo some text",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
          },
          annotations: { readOnlyHint: true },
        },
      ],
    };
  } else if (message.method === "tools/call") {
    const text = message.params && message.params.arguments
      ? String(message.params.arguments.text || "")
      : "";
    result = { content: [{ type: "text", text: "echo:" + text }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
});
`;

/** Create a bare command on PATH that launches the fake MCP server. */
function bareMcpCommand(cwd: string, script: string): {
  command: string;
  env: Record<string, string>;
} {
  const bin = path.join(cwd, "bin");
  mkdirSync(bin, { recursive: true });
  const existingPath = process.env.PATH ?? process.env.Path ?? "";
  if (process.platform === "win32") {
    writeFileSync(
      path.join(bin, "fake-mcp.cmd"),
      `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
    );
    return {
      command: "fake-mcp",
      env: {
        PATH: `${bin};${existingPath}`,
        PATHEXT: process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM",
      },
    };
  }
  const executable = path.join(bin, "fake-mcp");
  writeFileSync(
    executable,
    `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
  );
  chmodSync(executable, 0o755);
  return { command: "fake-mcp", env: { PATH: `${bin}:${existingPath}` } };
}

test("MCP manager resolves a bare command name on PATH", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-mcp-path-"));
  const script = path.join(cwd, "server.cjs");
  writeFileSync(script, SERVER);
  const bare = bareMcpCommand(cwd, script);

  const manager = new McpManager({
    fake: {
      transport: "stdio",
      command: bare.command,
      args: [],
      env: bare.env,
    },
  });
  try {
    const states = await manager.discover();
    assert.equal(states[0].connected, true, states[0].error);
    assert.equal(await manager.call("fake", "echo", { text: "bare" }), "echo:bare");
  } finally {
    manager.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("MCP manager starts a stdio server, lists tools, and calls one", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-mcp-"));
  const script = path.join(cwd, "server.cjs");
  writeFileSync(script, SERVER);

  const manager = new McpManager({
    fake: {
      transport: "stdio",
      command: process.execPath,
      args: [script],
    },
  });
  try {
    const states = await manager.discover();
    assert.equal(states.length, 1);
    assert.equal(states[0].connected, true, states[0].error);
    assert.equal(states[0].tools.length, 1);

    const tools = manager.allTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, "mcp__fake__echo");
    assert.equal(tools[0].readOnly, true);

    const output = await manager.call("fake", "echo", { text: "hello" });
    assert.equal(output, "echo:hello");

    // Tools are invoked as tool.execute(...), so execute must not rely on `this`.
    const execute = tools[0].execute;
    const viaTool = await execute(
      { text: "from tool" },
      { cwd, config: (await import("../src/config.ts")).defaultConfig() },
    );
    assert.equal(viaTool, "echo:from tool");

    manager.activate(["mcp__fake__echo"]);
    assert.equal(manager.activeTools().length, 1);
    const matches = manager.search("echo");
    assert.equal(matches.length, 1);
    assert.equal(matches[0].name, "mcp__fake__echo");
  } finally {
    manager.close();
  }
});

test("MCP per-tool filters hide disabled tools while discovery still lists them", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-mcp-filter-"));
  const script = path.join(cwd, "server.cjs");
  writeFileSync(script, SERVER);

  const disabled = new McpManager({
    fake: {
      transport: "stdio",
      command: process.execPath,
      args: [script],
      disabledTools: ["echo"],
    },
  });
  const allowed = new McpManager({
    fake: {
      transport: "stdio",
      command: process.execPath,
      args: [script],
      enabledTools: ["echo"],
    },
  });
  const blocked = new McpManager({
    fake: {
      transport: "stdio",
      command: process.execPath,
      args: [script],
      enabledTools: ["other"],
    },
  });
  try {
    const states = await disabled.discover();
    assert.equal(states[0].tools.length, 1);
    assert.equal(disabled.allTools().length, 0);

    await allowed.discover();
    assert.deepEqual(
      allowed.allTools().map((tool) => tool.name),
      ["mcp__fake__echo"],
    );

    await blocked.discover();
    assert.equal(blocked.allTools().length, 0);
  } finally {
    disabled.close();
    allowed.close();
    blocked.close();
  }
});
