import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import type { LspConfig } from "../src/config.ts";
import { LspClient } from "../src/lsp/client.ts";
import { LspManager } from "../src/lsp/manager.ts";

const FAKE_SERVER = `
let buffer = Buffer.alloc(0);
function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  process.stdout.write(Buffer.concat([
    Buffer.from("Content-Length: " + body.length + "\\r\\n\\r\\n", "ascii"),
    body,
  ]));
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf("\\r\\n\\r\\n");
    if (end === -1) return;
    const header = buffer.slice(0, end).toString("utf8");
    const match = /Content-Length: (\\d+)/i.exec(header);
    if (!match) return;
    const length = Number(match[1]);
    if (buffer.length < end + 4 + length) return;
    const body = buffer.slice(end + 4, end + 4 + length).toString("utf8");
    buffer = buffer.slice(end + 4 + length);
    const message = JSON.parse(body);
    if (message.method === "initialize") {
      send({ jsonrpc: "2.0", id: message.id, result: { capabilities: {} } });
    } else if (message.method === "textDocument/didOpen") {
      send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: {
          uri: message.params.textDocument.uri,
          diagnostics: [
            {
              range: { start: { line: 0, character: 2 }, end: { line: 0, character: 5 } },
              severity: 1,
              message: "fake error",
              source: "fake",
              code: "E1",
            },
            {
              range: { start: { line: 1, character: 0 } },
              severity: 3,
              message: "ignored hint",
            },
          ],
        },
      });
    } else if (message.method === "exit") {
      process.exit(0);
    }
  }
});
`;

function lspConfig(script: string, command = process.execPath): LspConfig {
  return {
    enabled: true,
    timeoutMs: 2_000,
    servers: {
      fake: {
        command,
        args: command === process.execPath ? [script] : [],
        extensions: [".fake"],
        languageId: "fake",
      },
    },
  };
}

/** Create a bare command on PATH that launches the fake LSP server. */
function bareLspCommand(cwd: string, script: string): {
  command: string;
  env: NodeJS.ProcessEnv;
} {
  const bin = path.join(cwd, "bin");
  mkdirSync(bin, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env };
  const existingPath = process.env.PATH ?? process.env.Path ?? "";
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path") delete env[key];
  }
  if (process.platform === "win32") {
    writeFileSync(
      path.join(bin, "fake-lsp.cmd"),
      `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
    );
    env.PATH = `${bin};${existingPath}`;
    env.PATHEXT = process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM";
    return { command: "fake-lsp", env };
  }
  const executable = path.join(bin, "fake-lsp");
  writeFileSync(
    executable,
    `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
  );
  chmodSync(executable, 0o755);
  env.PATH = `${bin}:${existingPath}`;
  return { command: "fake-lsp", env };
}

test("LSP client initializes and receives publishDiagnostics", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-lsp-client-"));
  const script = path.join(cwd, "fake-lsp.mjs");
  writeFileSync(script, FAKE_SERVER);
  const client = new LspClient({ command: process.execPath, args: [script], cwd });
  try {
    const diagnostics = new Promise<unknown[]>((resolve) => {
      client.onDiagnostics((_uri, entries) => resolve(entries));
    });
    await client.initialize(cwd, 2_000);
    client.notify("textDocument/didOpen", {
      textDocument: { uri: "file:///tmp/example.fake", languageId: "fake", version: 1, text: "" },
    });
    const entries = (await diagnostics) as Array<{ message: string }>;
    assert.equal(entries[0]?.message, "fake error");
  } finally {
    client.dispose();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("LSP manager lazily renders diagnostics for edited files", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-lsp-manager-"));
  const script = path.join(cwd, "fake-lsp.mjs");
  writeFileSync(script, FAKE_SERVER);
  writeFileSync(path.join(cwd, "main.fake"), "bad code\n");
  const manager = new LspManager(lspConfig(script));
  try {
    const text = await manager.diagnostics(["main.fake"], cwd);
    assert.ok(text);
    assert.match(text, /LSP diagnostics:/);
    assert.match(text, /main\.fake:1:3 error \[fake\] \(E1\): fake error/);
    assert.doesNotMatch(text, /ignored hint/);
  } finally {
    manager.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("LSP manager resolves a bare command name on PATH", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-lsp-path-"));
  const script = path.join(cwd, "fake-lsp.mjs");
  writeFileSync(script, FAKE_SERVER);
  writeFileSync(path.join(cwd, "main.fake"), "bad code\n");
  const bare = bareLspCommand(cwd, script);
  const manager = new LspManager(lspConfig(script, bare.command), bare.env);
  try {
    const text = await manager.diagnostics(["main.fake"], cwd);
    assert.ok(text);
    assert.match(text, /main\.fake:1:3 error \[fake\] \(E1\): fake error/);
  } finally {
    manager.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("LSP manager skips files outside the workspace and missing servers", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-lsp-skip-"));
  const script = path.join(cwd, "fake-lsp.mjs");
  writeFileSync(script, FAKE_SERVER);
  writeFileSync(path.join(cwd, "main.fake"), "bad code\n");
  const manager = new LspManager(lspConfig(script));
  try {
    assert.equal(await manager.diagnostics(["/etc/hosts"], cwd), undefined);
    assert.equal(await manager.diagnostics(["missing.unknown"], cwd), undefined);
  } finally {
    manager.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("disabled LSP configuration returns nothing", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-lsp-disabled-"));
  const config = defaultConfig().lsp;
  config.enabled = false;
  const manager = new LspManager(config);
  try {
    assert.equal(await manager.diagnostics(["main.ts"], cwd), undefined);
  } finally {
    manager.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
