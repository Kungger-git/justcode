import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import {
  createGoalState,
  followUpPrompt,
  goalPrompt,
  isTestCommand,
  judgeGoal,
} from "../src/goal.ts";
import type { Provider } from "../src/provider.ts";

test("test commands are recognised across common runners", () => {
  assert.equal(isTestCommand("npm test"), true);
  assert.equal(isTestCommand("pnpm run test -- --watch=false"), true);
  assert.equal(isTestCommand("pytest -q"), true);
  assert.equal(isTestCommand("cargo test"), true);
  assert.equal(isTestCommand("npm install"), false);
});

test("goal state starts running with a bounded history", () => {
  const state = createGoalState("ship it", 3);
  assert.equal(state.status, "running");
  assert.equal(state.maxIterations, 3);
  assert.deepEqual(state.history, []);
  assert.match(goalPrompt("ship it"), /ship it/);
});

test("follow-up prompts include blockers and the next step", () => {
  const prompt = followUpPrompt({
    done: false,
    score: 0.4,
    blockers: ["tests fail"],
    next: "fix the parser",
    evidence: [],
  });
  assert.match(prompt, /tests fail/);
  assert.match(prompt, /fix the parser/);
});

test("judgeGoal parses a strict JSON verdict", async () => {
  const provider = {
    complete: async () =>
      JSON.stringify({
        done: false,
        score: 0.6,
        blockers: ["missing test"],
        next: "add a test",
        evidence: ["src/a.ts"],
      }),
  } as unknown as Provider;
  const verdict = await judgeGoal({
    provider,
    model: "judge/model",
    config: defaultConfig(),
    objective: "finish the task",
    iteration: 1,
    context: { transcript: "assistant: working" },
  });
  assert.equal(verdict.done, false);
  assert.equal(verdict.score, 0.6);
  assert.deepEqual(verdict.blockers, ["missing test"]);
  assert.equal(verdict.next, "add a test");
});
