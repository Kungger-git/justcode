import assert from "node:assert/strict";
import { test } from "node:test";
import { LoopDetector } from "../src/loop-detect.ts";
import type { ChatMessage } from "../src/types.ts";

test("repeated identical tool calls are detected", () => {
  const detector = new LoopDetector({ window: 2, maxStall: 2 });
  const messages: ChatMessage[] = [
    {
      role: "assistant",
      content: "",
      tool_calls: [
        { id: "1", type: "function", function: { name: "read", arguments: '{"path":"a"}' } },
      ],
    },
    { role: "tool", content: "same", tool_call_id: "1" },
    {
      role: "assistant",
      content: "",
      tool_calls: [
        { id: "2", type: "function", function: { name: "read", arguments: '{"path":"a"}' } },
      ],
    },
    { role: "tool", content: "same", tool_call_id: "2" },
  ];
  assert.match(detector.observeMessages(messages) ?? "", /^tool:read:/);
});

test("repeated answers are detected", () => {
  const detector = new LoopDetector({ window: 2, maxStall: 2 });
  const messages: ChatMessage[] = [
    { role: "assistant", content: "I am done." },
    { role: "assistant", content: "I am done." },
  ];
  assert.match(detector.observeMessages(messages) ?? "", /^text:/);
});

test("judge stalls and repeating blockers are reported", () => {
  const detector = new LoopDetector({ window: 2, maxStall: 2 });
  detector.observeJudge(0.2, ["tests fail"]);
  detector.observeJudge(0.2, ["tests fail"]);
  detector.observeJudge(0.2, ["tests fail"]);
  assert.equal(detector.stalled, true);
  assert.equal(detector.repeatingBlocker(), "tests fail");
});
