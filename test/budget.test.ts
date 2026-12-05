import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BudgetExceededError, BudgetManager } from "../src/budget.ts";
import { defaultConfig } from "../src/config.ts";
import type { Pricing } from "../src/config.ts";

process.env.XDG_DATA_HOME = mkdtempSync(path.join(tmpdir(), "justcode-budget-"));

const pricing: Pricing = { input: 1, output: 2 };

function manager(configure: (config: ReturnType<typeof defaultConfig>) => void): BudgetManager {
  const config = defaultConfig();
  config.maxTokens = 1_000;
  configure(config);
  return new BudgetManager(config, () => pricing, [config.model]);
}

test("estimates use max pricing across the fallback chain", () => {
  const budget = manager((config) => {
    config.fallback.chain = ["expensive/model"];
  });
  const estimate = budget.estimate(
    [{ role: "user", content: "hello" }],
    "",
    ["cheap/model", "expensive/model"],
  );
  assert.equal(estimate.known, true);
  assert.ok(estimate.usd !== undefined && estimate.usd > 0);
});

test("reservations enforce the session cap and settle actual usage", () => {
  const budget = manager((config) => {
    config.budget.sessionUsd = 0.01;
    config.budget.reserve = true;
  });
  const estimate = budget.estimate([{ role: "user", content: "hello" }], "", ["m"]);
  const reservation = budget.reserve(estimate, "request");
  assert.ok(budget.snapshot().reserved_usd > 0);
  const cost = budget.settle(reservation, {
    model: "m",
    inputTokens: 10,
    outputTokens: 5,
  });
  assert.ok(cost !== undefined && cost > 0);
  assert.equal(budget.snapshot().reserved_usd, 0);
  assert.ok(budget.snapshot().spent_usd > 0);
});

test("a cap with unknown pricing fails closed by default", () => {
  const config = defaultConfig();
  config.maxTokens = 1_000;
  config.budget.sessionUsd = 1;
  const budget = new BudgetManager(config, () => undefined, ["unknown"]);
  const estimate = budget.estimate([{ role: "user", content: "hello" }], "", ["unknown"]);
  assert.throws(() => budget.reserve(estimate, "request"), BudgetExceededError);
});

test("a projection above the cap is rejected before the request", () => {
  const budget = manager((config) => {
    config.budget.sessionUsd = 0.000001;
  });
  const estimate = budget.estimate([{ role: "user", content: "hello" }], "", ["m"]);
  assert.throws(() => budget.reserve(estimate, "request"), /Session spend cap reached/);
});

test("missing usage charges the reserved worst case", () => {
  const budget = manager((config) => {
    config.budget.sessionUsd = 1;
  });
  const estimate = budget.estimate([{ role: "user", content: "hello" }], "", ["m"]);
  const reservation = budget.reserve(estimate, "request");
  const cost = budget.settle(reservation, undefined);
  assert.equal(cost, estimate.usd);
  assert.equal(budget.snapshot().spent_usd, estimate.usd);
});
