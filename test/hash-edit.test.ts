import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import { FileStateTracker } from "../src/tools/file-state.ts";
import { editTool } from "../src/tools/edit.ts";
import { readTool } from "../src/tools/read.ts";
import { resultText } from "../src/tools/types.ts";

function workspace(): string {
  return mkdtempSync(path.join(tmpdir(), "justcode-hash-"));
}

test("read returns an anchor that edit enforces", async () => {
  const cwd = workspace();
  const file = path.join(cwd, "a.txt");
  writeFileSync(file, "one\ntwo\nthree\n");
  const config = defaultConfig();
  const fileState = new FileStateTracker();
  const ctx = { cwd, config, services: { fileState } };

  const read = resultText(await readTool.execute({ path: "a.txt" }, ctx));
  const anchor = /sha256:([a-f0-9]{64})/.exec(read)?.[1];
  assert.ok(anchor);

  await assert.rejects(
    () =>
      editTool.execute(
        {
          path: "a.txt",
          oldString: "two",
          newString: "TWO",
          expectedHash: "0".repeat(64),
        },
        ctx,
      ),
    /no longer matches the expected hash/,
  );

  const output = resultText(
    await editTool.execute(
      { path: "a.txt", oldString: "two", newString: "TWO", expectedHash: anchor },
      ctx,
    ),
  );
  assert.match(output, /1 replacement/);
  assert.equal(readFileSync(file, "utf8"), "one\nTWO\nthree\n");
});

test("read exposes a region anchor", async () => {
  const cwd = workspace();
  writeFileSync(path.join(cwd, "a.txt"), "one\ntwo\nthree\n");
  const config = defaultConfig();
  const ctx = { cwd, config, services: { fileState: new FileStateTracker() } };
  const read = resultText(await readTool.execute({ path: "a.txt", offset: 2, limit: 1 }, ctx));
  const region = /lines 2-2: sha256:([a-f0-9]{64})/.exec(read)?.[1];
  assert.ok(region);
  assert.match(read, /2→two/);
});
