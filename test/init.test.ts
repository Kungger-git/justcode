import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { generateInstructions } from "../src/init.ts";
import { defaultConfig } from "../src/config.ts";
import type { Provider } from "../src/provider.ts";
import { Session } from "../src/session.ts";

process.env.XDG_DATA_HOME = mkdtempSync(path.join(tmpdir(), "justcode-init-"));

function fakeProvider(): Provider {
  return {
    complete: async () => "# Repository instructions\n\nRun the tests.\n",
  } as unknown as Provider;
}

test("/init does not write JUSTCODE.md before the change is approved", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-init-cwd-"));
  const session = Session.create(cwd, "test-model");
  const target = path.join(cwd, "JUSTCODE.md");

  await assert.rejects(
    generateInstructions(
      fakeProvider(),
      session,
      defaultConfig(),
      () => {},
      () => false,
    ),
    /not written because the change was not approved/,
  );
  assert.equal(existsSync(target), false);
});

test("/init writes JUSTCODE.md after approval", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "justcode-init-ok-"));
  const session = Session.create(cwd, "test-model");
  const target = path.join(cwd, "JUSTCODE.md");
  let asked = "";

  const written = await generateInstructions(
    fakeProvider(),
    session,
    defaultConfig(),
    () => {},
    (file) => {
      asked = file;
      return true;
    },
  );

  assert.equal(written, target);
  assert.equal(asked, target);
  assert.match(readFileSync(target, "utf8"), /Run the tests/);
});
