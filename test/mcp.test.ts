import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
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

    manager.activate(["mcp__fake__echo"]);
    assert.equal(manager.activeTools().length, 1);
    const matches = manager.search("echo");
    assert.equal(matches.length, 1);
    assert.equal(matches[0].name, "mcp__fake__echo");
  } finally {
    manager.close();
  }
});
