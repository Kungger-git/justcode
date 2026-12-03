import assert from "node:assert/strict";
import { test } from "node:test";
import { isAbortError, isTimeoutError } from "../src/errors.ts";

test("a timeout is retryable and is not treated as a user cancellation", () => {
  const timeout = new DOMException("Stream idle timeout", "TimeoutError");
  assert.equal(isAbortError(timeout), false);
  assert.equal(isTimeoutError(timeout), true);

  const abort = new DOMException("Aborted", "AbortError");
  assert.equal(isAbortError(abort), true);
  assert.equal(isTimeoutError(abort), false);

  assert.equal(isAbortError(new Error("boom")), false);
  assert.equal(isTimeoutError(new Error("boom")), false);
});
