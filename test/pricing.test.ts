import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig, estimateCostWithPricing } from "../src/config.ts";
import { PricingResolver } from "../src/pricing.ts";
import { parseModelPricing } from "../src/provider.ts";
import type { Provider } from "../src/provider.ts";

test("parses OpenRouter per-token prices as per-million prices", () => {
  assert.deepEqual(
    parseModelPricing({ prompt: "0.000002", completion: "0.00002" }),
    { input: 2, output: 20 },
  );
});

test("parses generic per-million prices", () => {
  assert.deepEqual(
    parseModelPricing({ input: 2.5, output: 10 }),
    { input: 2.5, output: 10 },
  );
});

test("ignores unusable pricing data", () => {
  assert.equal(parseModelPricing(undefined), undefined);
  assert.equal(parseModelPricing({}), undefined);
  assert.equal(parseModelPricing({ prompt: "not-a-number" }), undefined);
});

test("estimateCostWithPricing handles known, free, and unknown pricing", () => {
  assert.equal(estimateCostWithPricing(undefined, 1_000_000, 1_000_000), undefined);
  assert.equal(
    estimateCostWithPricing({ input: 2, output: 10 }, 1_000_000, 1_000_000),
    12,
  );
  assert.equal(
    estimateCostWithPricing({ input: 0, output: 0 }, 1_000_000, 1_000_000),
    0,
  );
});

test("estimateCostWithPricing charges cache reads and writes separately", () => {
  const cost = estimateCostWithPricing(
    { input: 2, output: 10, cacheRead: 0.5, cacheWrite: 3 },
    1_000_000,
    0,
    { cachedInputTokens: 400_000, cacheWriteTokens: 100_000 },
  );
  assert.equal(cost, 1.5);
});

test("PricingResolver prefers config pricing and caches endpoint pricing", async () => {
  const config = defaultConfig();
  const fake = {
    async listModels() {
      return [{ id: "model-a", pricing: { input: 1, output: 2 } }];
    },
  } as unknown as Provider;

  config.pricing = { input: 3, output: 4 };
  const resolver = new PricingResolver(config, fake);
  assert.deepEqual(await resolver.resolve("model-a"), { input: 3, output: 4 });

  config.pricing = undefined;
  assert.deepEqual(await resolver.resolve("model-a"), { input: 1, output: 2 });
  assert.deepEqual(resolver.cached("model-a"), { input: 1, output: 2 });
  assert.equal(resolver.cached("other"), undefined);
});
