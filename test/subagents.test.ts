import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import {
  ConcurrencyLimiter,
  discoverAgents,
  findAgent,
  summarizeAgent,
} from "../src/subagents.ts";

function configWith(dirs: string[]) {
  const config = defaultConfig();
  config.agents = { dirs, maxConcurrency: 2 };
  return config;
}

function writeAgent(dir: string, name: string, body: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), body, "utf8");
}

test("discovers project and configured agents with frontmatter", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-agents-"));
  const project = path.join(cwd, ".justcode", "agents");
  const extra = mkdtempSync(path.join(tmpdir(), "justcode-agents-extra-"));
  try {
    writeAgent(
      project,
      "reviewer.md",
      [
        "---",
        "description: Reviews diffs",
        "model: small-model",
        "tools: read, grep",
        "concurrency: 3",
        "max_iterations: 7",
        "---",
        "You review code carefully.",
      ].join("\n"),
    );
    writeAgent(extra, "tester.md", "Run the tests and report failures.");

    const agents = discoverAgents(cwd, configWith([extra]));
    assert.deepEqual(
      agents.map((agent) => agent.name),
      ["reviewer", "tester"],
    );
    const reviewer = findAgent(agents, "reviewer");
    assert.ok(reviewer);
    assert.equal(reviewer.description, "Reviews diffs");
    assert.equal(reviewer.model, "small-model");
    assert.deepEqual(reviewer.tools, ["read", "grep"]);
    assert.equal(reviewer.concurrency, 3);
    assert.equal(reviewer.maxIterations, 7);
    assert.equal(reviewer.source, "project");

    const tester = findAgent(agents, "tester");
    assert.ok(tester);
    assert.equal(tester.description, "");
    assert.equal(tester.maxIterations, 20);
    assert.equal(tester.source, "config");

    const summary = summarizeAgent(reviewer, 2);
    assert.equal(summary.concurrency, 3);
    assert.equal(summarizeAgent(tester, 2).concurrency, 2);
  } finally {
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(extra, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("project agents override global agents with the same name", () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-agents-override-"));
  const home = mkdtempSync(path.join(tmpdir(), "justcode-agents-home-"));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = home;
  const project = path.join(cwd, ".justcode", "agents");
  const global = path.join(home, "justcode", "agents");
  try {
    writeAgent(
      global,
      "helper.md",
      "---\ndescription: global helper\n---\nglobal instructions",
    );
    writeAgent(
      project,
      "helper.md",
      "---\ndescription: project helper\n---\nproject instructions",
    );
    const agents = discoverAgents(cwd, configWith([]));
    const helper = findAgent(agents, "helper");
    assert.ok(helper);
    assert.equal(helper.description, "project helper");
    assert.equal(helper.instructions, "project instructions");
    assert.equal(helper.source, "project");
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("concurrency limiter caps parallel work and releases slots", async () => {
  const limiter = new ConcurrencyLimiter(2);
  const releaseA = await limiter.acquire();
  const releaseB = await limiter.acquire();
  assert.equal(limiter.running, 2);

  let thirdStarted = false;
  const third = limiter.acquire().then((release) => {
    thirdStarted = true;
    return release;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(thirdStarted, false);

  releaseA();
  const releaseC = await third;
  assert.equal(thirdStarted, true);
  assert.equal(limiter.running, 2);
  releaseB();
  releaseC();
  assert.equal(limiter.running, 0);
});

test("concurrency limiter rejects waiters when the signal aborts", async () => {
  const limiter = new ConcurrencyLimiter(1);
  const release = await limiter.acquire();
  const controller = new AbortController();
  const waiting = limiter.acquire(controller.signal);
  controller.abort();
  await assert.rejects(waiting, /aborted/i);
  release();
  assert.equal(limiter.running, 0);
});
