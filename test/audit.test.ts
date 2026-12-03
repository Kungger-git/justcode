import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Agent } from "../src/agent.ts";
import {
  AuditLog,
  formatAuditEvent,
  redact,
  summarizeArgs,
} from "../src/audit.ts";
import { defaultConfig } from "../src/config.ts";
import { PermissionManager } from "../src/permissions.ts";
import { Provider } from "../src/provider.ts";
import { Session } from "../src/session.ts";
import { createTools } from "../src/tools/index.ts";
import { startMockServer } from "./mock-server.ts";

process.env.XDG_DATA_HOME = mkdtempSync(path.join(tmpdir(), "justcode-audit-data-"));

function auditDir(): string {
  return mkdtempSync(path.join(tmpdir(), "justcode-audit-"));
}

test("redact hides secret keys and credential-shaped values", () => {
  const redacted = redact({
    apiKey: "sk-abcdefghijkl",
    authorization: "Bearer abcdefghijkl",
    nested: { password: "hunter2", note: "use sk-abcdefghijkl here" },
    input_tokens: 123,
  }) as Record<string, unknown>;

  assert.equal(redacted.apiKey, "[redacted]");
  assert.equal(redacted.authorization, "[redacted]");
  assert.deepEqual(redacted.nested, {
    password: "[redacted]",
    note: "use [redacted] here",
  });
  assert.equal(redacted.input_tokens, 123);
});

test("summarizeArgs keeps paths and digests instead of file contents", () => {
  const write = summarizeArgs("write", {
    path: "src/a.ts",
    content: "const secret = 'hello';",
  });
  assert.equal(write.path, "src/a.ts");
  assert.equal(typeof write.content, "object");
  assert.equal(
    JSON.stringify(write).includes("const secret"),
    false,
  );

  const edit = summarizeArgs("edit", {
    path: "src/a.ts",
    oldString: "old text",
    newString: "new text",
  });
  assert.equal(edit.path, "src/a.ts");
  assert.equal(JSON.stringify(edit).includes("old text"), false);

  const bash = summarizeArgs("bash", {
    command: "curl -H 'Authorization: Bearer abcdefghijkl' example.com",
  });
  assert.match(String(bash.command), /\[redacted\]/);
});

test("AuditLog appends JSONL and tails the newest entries", () => {
  const dir = auditDir();
  const log = new AuditLog("ses_test", { dir });
  log.event("tool_decision", { tool: "edit", decision: "ask", path: "a.ts" });
  log.event("tool_result", { tool: "edit", is_error: false, path: "a.ts" });

  const events = log.tail(10);
  assert.equal(events.length, 2);
  assert.equal(events[0].session, "ses_test");
  assert.equal(events[0].kind, "tool_decision");
  assert.equal(events[0].tool, "edit");
  assert.equal(events[1].kind, "tool_result");
  assert.ok(events.every((event) => typeof event.ts === "string"));

  const raw = readFileSync(log.path, "utf8");
  assert.match(raw, /"kind":"tool_decision"/);
});

test("AuditLog can be disabled and rotates oversized files", () => {
  const dir = auditDir();
  const disabled = new AuditLog("ses_disabled", { dir, enabled: false });
  disabled.event("test", { value: 1 });
  assert.equal(existsSync(disabled.path), false);

  const rotating = new AuditLog("ses_rotate", { dir, maxBytes: 10 });
  rotating.event("first", { value: "x".repeat(20) });
  rotating.event("second", { value: "y".repeat(20) });
  assert.equal(existsSync(`${rotating.path}.1`), true);
});

test("formatAuditEvent produces a readable one-line entry", () => {
  const line = formatAuditEvent({
    ts: "2026-12-03T12:34:56.000Z",
    session: "ses_test",
    kind: "tool_decision",
    tool: "edit",
    decision: "allow",
    summary: "src/a.ts",
  });
  assert.match(line, /12:34:56/);
  assert.match(line, /tool_decision/);
  assert.match(line, /edit/);
  assert.match(line, /allow/);
  assert.match(line, /src\/a\.ts/);
});

test("agent records tool decisions and results without file contents", async () => {
  const dir = auditDir();
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-audit-ws-"));
  const server = await startMockServer([
    {
      toolCalls: [
        {
          id: "call_1",
          name: "write",
          arguments: JSON.stringify({
            path: "secret.txt",
            content: "do not write this to the audit log\n",
          }),
        },
      ],
    },
    { content: "Done." },
  ]);

  try {
    const config = defaultConfig();
    config.baseUrl = server.baseUrl;
    config.yolo = true;
    const provider = new Provider({
      baseUrl: config.baseUrl,
      apiKey: "test",
      model: config.model,
      maxTokens: 256,
      temperature: 0,
      maxRetries: 0,
    });
    const log = new AuditLog("ses_agent", { dir });
    const session = Session.create(cwd, config.model);
    const agent = new Agent({
      provider,
      tools: createTools(),
      permissions: new PermissionManager(config, false),
      session,
      config,
      ui: { onText() {} },
      audit: log,
    });

    await agent.run("create secret.txt");

    const events = log.tail(50);
    assert.ok(events.some((event) => event.kind === "prompt"));
    assert.ok(
      events.some(
        (event) =>
          event.kind === "tool_decision" &&
          event.tool === "write" &&
          event.decision === "allow",
      ),
    );
    assert.ok(
      events.some(
        (event) => event.kind === "tool_result" && event.tool === "write",
      ),
    );

    const raw = readFileSync(log.path, "utf8");
    assert.equal(raw.includes("do not write this"), false);
  } finally {
    await server.close();
  }
});
