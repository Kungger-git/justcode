import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatAssistantResponse,
  ResponseStreamFormatter,
  stripToolCallMarkup,
} from "../src/response-format.ts";

test("decodes JSON-escaped local model output", () => {
  const raw =
    '#!/usr/bin/env bash\\n# fix-dns\\necho \\"hello\\"\\nprintf \\\'%s\\\\n\\\' ok\\n';
  const formatted = formatAssistantResponse(raw);
  assert.equal(formatted.text, '#!/usr/bin/env bash\n# fix-dns\necho "hello"\nprintf \'%s\\n\' ok');
  assert.equal(formatted.hadToolCallMarkup, false);
  assert.equal(formatted.truncatedToolCall, false);
});

test("leaves normal markdown and short escape mentions alone", () => {
  const markdown = '# Title\n\n```bash\necho "a\\nb"\n```\n';
  assert.equal(formatAssistantResponse(markdown).text, markdown.trimEnd());

  const mention = 'In Python, "a\\nb\\nc" is two lines.';
  assert.equal(formatAssistantResponse(mention).text, mention);
});

test("unwraps a whole JSON string response", () => {
  const raw = JSON.stringify("Line one\nLine two\n\n- item");
  assert.equal(formatAssistantResponse(raw).text, "Line one\nLine two\n\n- item");
});

test("strips complete and truncated text tool calls", () => {
  const complete =
    'Let me read that.\n<tool_call>{"name":"read","arguments":{"path":"a.ts"}}</tool_call>\n';
  assert.equal(formatAssistantResponse(complete).text, "Let me read that.");
  assert.equal(formatAssistantResponse(complete).hadToolCallMarkup, true);
  assert.equal(formatAssistantResponse(complete).truncatedToolCall, false);

  const truncated =
    '\n\n<tool_call>{"name":"write","arguments":{"content":"#!/bin/bash\\neq' +
    'uote \\"x\\"\\nmore"}}';
  const formatted = formatAssistantResponse(truncated);
  assert.equal(formatted.text, "");
  assert.equal(formatted.truncatedToolCall, true);
});

test("stripToolCallMarkup handles function tags", () => {
  assert.equal(
    stripToolCallMarkup('before <function=read>{"path":"a"}</function> after'),
    "before  after",
  );
});

test("streaming formatter hides tool call markup", () => {
  const formatter = new ResponseStreamFormatter();
  let shown = "";
  for (const chunk of [
    "Let me ",
    "check.\n<tool_",
    'call>{"name":"read","arguments":{"path":"a.ts"}}',
    "</tool_call>",
    "\nDone.",
  ]) {
    shown += formatter.push(chunk);
  }
  shown += formatter.flush();
  assert.equal(shown, "Let me check.\n\nDone.");
});

test("streaming formatter decodes split escape sequences", () => {
  const formatter = new ResponseStreamFormatter();
  let shown = "";
  for (const chunk of ["#!/bin/bash", "\\", "necho ", "\\\"hi\\\"", "\\n", "echo ok"]) {
    shown += formatter.push(chunk);
  }
  shown += formatter.flush();
  assert.equal(shown, '#!/bin/bash\necho "hi"\necho ok');
});

test("streaming formatter unwraps a JSON string at flush", () => {
  const formatter = new ResponseStreamFormatter();
  let shown = formatter.push(JSON.stringify("hello\n\nworld"));
  shown += formatter.flush();
  assert.equal(shown, "hello\n\nworld");
});
