import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import { normalizeArguments, repairToolCalls } from "../src/tool-repair.ts";
import { readTool } from "../src/tools/read.ts";
import { writeTool } from "../src/tools/write.ts";
import type { StreamResult } from "../src/types.ts";

const tools = [readTool, writeTool];

function result(partial: Partial<StreamResult>): StreamResult {
  return {
    content: "",
    reasoning: "",
    toolCalls: [],
    ...partial,
  };
}

test("normalizeArguments repairs trailing commas and fences", () => {
  assert.deepEqual(normalizeArguments('```json\n{"path":"a.txt",}\n```'), { path: "a.txt" });
  assert.deepEqual(normalizeArguments(""), {});
  assert.throws(() => normalizeArguments("not json"), /valid JSON/);
});

test("text-shaped tool calls are parsed into real calls", () => {
  const repaired = repairToolCalls(
    result({
      content:
        'I will read it.\n<tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>',
    }),
    tools,
    defaultConfig().toolRepair,
  );
  assert.equal(repaired.calls.length, 1);
  assert.equal(repaired.calls[0].function.name, "read");
  assert.equal(repaired.calls[0].function.arguments, '{"path":"a.txt"}');
  assert.equal(repaired.content, "I will read it.");
});

test("malformed native arguments are normalized", () => {
  const repaired = repairToolCalls(
    result({
      toolCalls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "read", arguments: '{"path":"a.txt",}' },
        },
      ],
    }),
    tools,
    defaultConfig().toolRepair,
  );
  assert.equal(repaired.issues.length, 0);
  assert.equal(repaired.calls[0].function.arguments, '{"path":"a.txt"}');
  assert.equal(repaired.repaired, true);
});

test("invalid arguments are reported instead of executed", () => {
  const repaired = repairToolCalls(
    result({
      toolCalls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "write", arguments: '{"path":"a.txt"}' },
        },
      ],
    }),
    tools,
    defaultConfig().toolRepair,
  );
  assert.ok(repaired.issues.some((issue) => issue.includes("content is required")));
});

test("unknown text-shaped tools are ignored", () => {
  const repaired = repairToolCalls(
    result({ content: '<tool_call>{"name":"nope","arguments":{}}</tool_call>' }),
    tools,
    defaultConfig().toolRepair,
  );
  assert.equal(repaired.calls.length, 0);
});

test("disabled repair leaves the original result untouched", () => {
  const original = result({
    content: '<tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>',
  });
  const config = defaultConfig().toolRepair;
  config.enabled = false;
  const repaired = repairToolCalls(original, tools, config);
  assert.equal(repaired.calls.length, 0);
  assert.equal(repaired.content, original.content);
  assert.deepEqual(repaired.issues, []);
});
