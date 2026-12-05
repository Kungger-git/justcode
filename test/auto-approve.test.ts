import assert from "node:assert/strict";
import { test } from "node:test";
import { RiskClassifier } from "../src/auto-approve.ts";
import { defaultConfig } from "../src/config.ts";
import type { Provider } from "../src/provider.ts";

function config() {
  const value = defaultConfig();
  value.autoApprove = {
    model: "classifier",
    timeoutMs: 100,
    maxRisk: "low",
    tools: ["bash"],
  };
  return value;
}

function fakeProvider(reply: string | (() => Promise<string>)): {
  provider: Provider;
  calls: () => number;
} {
  let calls = 0;
  const complete = async () => {
    calls += 1;
    return typeof reply === "function" ? await reply() : reply;
  };
  return { provider: { complete } as unknown as Provider, calls: () => calls };
}

test("classifies and allows low-risk calls", async () => {
  const fake = fakeProvider('{"risk":"low","reason":"runs tests"}');
  const classifier = new RiskClassifier(config(), fake.provider);
  const verdict = await classifier.classify("bash", { command: "npm test" }, "npm test");
  assert.equal(verdict?.risk, "low");
  assert.equal(classifier.allows(verdict), true);
});

test("does not allow risk above maxRisk", async () => {
  const fake = fakeProvider('{"risk":"high","reason":"deletes files"}');
  const classifier = new RiskClassifier(config(), fake.provider);
  const verdict = await classifier.classify("bash", { command: "rm -rf /" }, "rm -rf /");
  assert.equal(verdict?.risk, "high");
  assert.equal(classifier.allows(verdict), false);
});

test("fails closed on malformed responses and timeouts", async () => {
  const malformed = new RiskClassifier(config(), fakeProvider("not json").provider);
  assert.equal(await malformed.classify("bash", { command: "ls" }, "ls"), undefined);

  const slow = new RiskClassifier(
    config(),
    {
      complete: (_messages: unknown, opts?: { signal?: AbortSignal }) =>
        new Promise<string>((resolve, reject) => {
          const timer = setTimeout(
            () => resolve('{"risk":"low","reason":"late"}'),
            250,
          );
          opts?.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new Error("aborted"));
            },
            { once: true },
          );
        }),
    } as unknown as Provider,
  );
  assert.equal(await slow.classify("bash", { command: "ls" }, "ls"), undefined);
});

test("caches identical classifications and ignores unlisted tools", async () => {
  const fake = fakeProvider('{"risk":"low","reason":"cached"}');
  const classifier = new RiskClassifier(config(), fake.provider);
  await classifier.classify("bash", { command: "npm test" }, "npm test");
  const cached = await classifier.classify("bash", { command: "npm test" }, "npm test");
  assert.equal(cached?.cached, true);
  assert.equal(fake.calls(), 1);
  assert.equal(await classifier.classify("write", { path: "x" }, "x"), undefined);
  assert.equal(fake.calls(), 1);
});
