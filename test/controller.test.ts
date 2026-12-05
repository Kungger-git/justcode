import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { AgentUI } from "../src/agent.ts";
import { createArgs } from "../src/args.ts";
import { Controller } from "../src/controller.ts";
import { startMockServer } from "./mock-server.ts";

process.env.XDG_DATA_HOME = mkdtempSync(path.join(tmpdir(), "justcode-controller-data-"));
process.env.XDG_CONFIG_HOME = mkdtempSync(path.join(tmpdir(), "justcode-controller-config-"));

function controllerFor(
  cwd: string,
  baseUrl: string,
  plan = false,
  ui: AgentUI = { onText() {} },
): Controller {
  const args = createArgs(cwd);
  args.baseUrl = baseUrl;
  args.apiKey = "test";
  args.model = "test-model";
  args.yolo = true;
  args.plan = plan;
  return new Controller({
    cwd,
    args,
    ui,
    events: {},
  });
}

test("context.get reports a token breakdown and the compact threshold", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-controller-context-"));
  const server = await startMockServer([{ content: "ok" }]);
  try {
    const controller = controllerFor(cwd, server.baseUrl);
    controller.session.addMessage({ role: "user", content: "hello" });
    controller.session.addMessage({ role: "assistant", content: "hi" });
    const data = (await controller.command("context.get")) as {
      system: number;
      messages: number;
      tools: number;
      total: number;
      context_window: number;
      threshold: number;
      remaining: number;
      by_role: { user: number; assistant: number; tool: number };
    };
    assert.ok(data.system > 0);
    assert.ok(data.messages > 0);
    assert.ok(data.tools > 0);
    assert.equal(data.total, data.system + data.messages + data.tools);
    assert.ok(data.context_window > 0);
    assert.ok(data.threshold > 0);
    assert.ok(data.remaining > 0);
    assert.ok(data.by_role.user > 0);
    assert.ok(data.by_role.assistant > 0);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("budget, fallback, and critic commands update runtime state", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-controller-runtime-"));
  const server = await startMockServer([{ content: "ok" }]);
  try {
    const controller = controllerFor(cwd, server.baseUrl);

    const budget = (await controller.command("budget.set", { sessionUsd: 2.5 })) as {
      session_cap_usd: number | null;
    };
    assert.equal(budget.session_cap_usd, 2.5);
    assert.equal(controller.config.budget.sessionUsd, 2.5);

    const fallback = (await controller.command("fallback.set", {
      chain: ["strong/model"],
    })) as { chain: string[] };
    assert.deepEqual(fallback.chain, ["strong/model"]);
    assert.deepEqual(controller.config.fallback.chain, ["strong/model"]);

    const critic = (await controller.command("critic.set", {
      model: "anthropic/claude-sonnet-4",
      enabled: true,
    })) as { enabled: boolean; model: string | null };
    assert.equal(critic.enabled, true);
    assert.equal(critic.model, "anthropic/claude-sonnet-4");

    await controller.command("goal.set", { judgeModel: "test/judge" });
    await assert.rejects(
      () => controller.command("goal.start", { objective: "finish" }),
      /same model family/,
    );
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("btw.ask answers without adding anything to the session", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-controller-btw-"));
  const server = await startMockServer([{ content: "a side answer" }]);
  try {
    const controller = controllerFor(cwd, server.baseUrl);
    controller.session.addMessage({ role: "user", content: "main question" });
    const before = controller.session.messages.length;

    const data = (await controller.command("btw.ask", {
      question: "what about the other thing?",
    })) as { answer: string };
    assert.equal(data.answer, "a side answer");
    assert.equal(controller.session.messages.length, before);

    const body = JSON.parse(server.bodies.at(-1) ?? "{}") as {
      messages?: Array<{ role: string; content: string }>;
    };
    assert.equal(body.messages?.at(-1)?.content, "what about the other thing?");
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("sessions can be renamed, exported, and deleted through the controller", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-controller-session-"));
  const server = await startMockServer([{ content: "ok" }]);
  try {
    const controller = controllerFor(cwd, server.baseUrl);
    controller.session.addMessage({ role: "user", content: "remember this" });
    controller.session.save();

    const renamed = (await controller.command("session.rename", {
      title: "Important notes",
    })) as { title: string };
    assert.equal(renamed.title, "Important notes");
    assert.equal(controller.session.title, "Important notes");

    const exported = (await controller.command("session.export", {
      path: "notes.md",
    })) as { path: string };
    const markdown = readFileSync(exported.path, "utf8");
    assert.match(markdown, /^# Important notes/m);
    assert.match(markdown, /remember this/);

    const deleted = (await controller.command("session.delete", {})) as {
      deleted: string;
      current: boolean;
    };
    assert.equal(deleted.current, true);
    assert.notEqual(controller.session.id, deleted.deleted);
    assert.equal(controller.session.messages.length, 0);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("review.start runs in plan mode and restores the previous mode", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-controller-review-"));
  const server = await startMockServer([{ content: "The change looks sound." }]);
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd });
    execFileSync("git", ["config", "user.name", "Test"], { cwd });
    writeFileSync(path.join(cwd, "app.ts"), "export const value = 1;\n");
    execFileSync("git", ["add", "app.ts"], { cwd });
    execFileSync("git", ["commit", "-m", "initial"], { cwd });
    writeFileSync(path.join(cwd, "app.ts"), "export const value = 2;\n");

    const controller = controllerFor(cwd, server.baseUrl);
    assert.equal(controller.permissions.mode(), "build");
    const result = (await controller.command("review.start")) as {
      command: string;
      empty: boolean;
    };
    await controller.checkpoints.ready();
    assert.equal(result.empty, false);
    assert.match(result.command, /git diff HEAD/);
    assert.equal(controller.permissions.mode(), "build");
    const body = JSON.parse(server.bodies.at(-1) ?? "{}") as {
      messages?: Array<{ role: string; content: string }>;
    };
    const prompt = body.messages?.at(-1)?.content ?? "";
    assert.match(prompt, /Review the following changes/);
    assert.match(prompt, /\+export const value = 2/);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("rewind lists external edits and asks for confirmation", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-controller-rewind-"));
  const server = await startMockServer([{ content: "ok" }]);
  const asked: Array<{ tool: string; args: Record<string, unknown> }> = [];
  try {
    writeFileSync(path.join(cwd, "app.ts"), "before\n");
    const controller = controllerFor(cwd, server.baseUrl, false, {
      onText() {},
      async askPermission(tool, _summary, args) {
        asked.push({ tool, args });
        return "deny";
      },
    });
    controller.checkpoints.beginTurn("start");
    await controller.checkpoints.ready();
    const checkpoint = controller.checkpoints.history(1)[0];

    // Simulate an edit made outside justcode, such as a shell command.
    writeFileSync(path.join(cwd, "app.ts"), "outside edit\n");

    const result = (await controller.command("checkpoint.rewind", {
      id: checkpoint.id,
    })) as { cancelled?: boolean };
    assert.equal(result.cancelled, true);
    assert.equal(readFileSync(path.join(cwd, "app.ts"), "utf8"), "outside edit\n");
    assert.equal(asked.length, 1);
    assert.equal(asked[0].tool, "rewind");
    assert.deepEqual(asked[0].args.files, ["app.ts"]);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("mcp.tool.set toggles a server tool and mcp.list reports it", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-controller-mcp-"));
  const server = await startMockServer([{ content: "ok" }]);
  try {
    const controller = controllerFor(cwd, server.baseUrl);
    controller.config.mcpServers.fake = {
      transport: "stdio",
      command: "node",
      args: [],
      enabledTools: ["echo", "search"],
    };

    const result = (await controller.command("mcp.tool.set", {
      server: "fake",
      tool: "echo",
      enabled: false,
    })) as { enabled: boolean };
    assert.equal(result.enabled, false);
    assert.deepEqual(controller.config.mcpServers.fake.enabledTools, ["search"]);
    assert.deepEqual(controller.config.mcpServers.fake.disabledTools, ["echo"]);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
