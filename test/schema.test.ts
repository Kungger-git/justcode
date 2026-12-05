import assert from "node:assert/strict";
import { test } from "node:test";
import { validateToolArguments, validateValue } from "../src/schema.ts";

const schema = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1 },
    count: { type: "integer", minimum: 1 },
    mode: { enum: ["a", "b"] },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["path"],
  additionalProperties: false,
};

test("valid arguments produce no issues", () => {
  assert.deepEqual(
    validateValue({ path: "a.txt", count: 2, mode: "a", tags: ["x"] }, schema),
    [],
  );
});

test("missing and mistyped fields are reported with paths", () => {
  const issues = validateValue({ count: 0, mode: "c", extra: true }, schema);
  assert.ok(issues.some((issue) => issue.includes("path is required")));
  assert.ok(issues.some((issue) => issue.includes("count must be at least 1")));
  assert.ok(issues.some((issue) => issue.includes("mode must be one of")));
  assert.ok(issues.some((issue) => issue.includes("extra is not allowed")));
});

test("tool arguments must be an object", () => {
  assert.deepEqual(validateToolArguments([], schema), ["arguments must be a JSON object"]);
  assert.deepEqual(validateToolArguments({ path: "a" }, undefined), []);
});
