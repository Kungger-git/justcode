import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig } from "../src/config.ts";
import {
  PermissionManager,
  matchesPermissionPattern,
  permissionTarget,
  sessionRuleFor,
} from "../src/permissions.ts";

test("permission patterns match shell command prefixes without crossing separators", () => {
  assert.equal(matchesPermissionPattern("npm test*", "npm test -- --watch"), true);
  assert.equal(matchesPermissionPattern("npm test*", "npm test:unit"), true);
  assert.equal(matchesPermissionPattern("npm test*", "npm run test"), false);
  assert.equal(matchesPermissionPattern("git status", "git status"), true);
  assert.equal(matchesPermissionPattern("git status", "git status --short"), false);
});

test("configured rules allow matching commands and leave others asking", () => {
  const config = defaultConfig();
  config.permissionRules = [{ tool: "bash", pattern: "npm test*", mode: "allow" }];
  const permissions = new PermissionManager(config, false);

  assert.equal(
    permissions.decide("bash", false, false, { command: "npm test -- --watch" }),
    "allow",
  );
  assert.equal(
    permissions.decide("bash", false, false, { command: "npm install left-pad" }),
    "ask",
  );
});

test("a wildcard rule never covers a chained command", () => {
  const config = defaultConfig();
  config.permissionRules = [{ tool: "bash", pattern: "npm test*", mode: "allow" }];
  const permissions = new PermissionManager(config, false);

  // Every segment of a multi-command line must match before a wildcard allows it.
  assert.equal(
    permissions.decide("bash", false, false, {
      command: "npm test && rm -rf node_modules",
    }),
    "ask",
  );
});

test("session approval narrows bash to a command prefix", () => {
  const config = defaultConfig();
  const permissions = new PermissionManager(config, false);

  const rule = permissions.allowForSession("bash", { command: "npm test -- --watch" });
  assert.deepEqual(rule, { tool: "bash", pattern: "npm test*" });
  assert.equal(
    permissions.decide("bash", false, false, { command: "npm test:unit" }),
    "allow",
  );
  assert.equal(
    permissions.decide("bash", false, false, { command: "npm publish" }),
    "ask",
  );
});

test("session approval keeps dangerous commands exact", () => {
  const rule = sessionRuleFor("bash", { command: "rm -rf dist" });
  assert.deepEqual(rule, { tool: "bash", pattern: "rm -rf dist" });

  const permissions = new PermissionManager(defaultConfig(), false);
  permissions.allowForSession("bash", { command: "rm -rf dist" });
  assert.equal(
    permissions.decide("bash", false, false, { command: "rm -rf dist" }),
    "allow",
  );
  assert.equal(
    permissions.decide("bash", false, false, { command: "rm -rf src" }),
    "ask",
  );
});

test("plan mode denies writes but allows read-only tools", () => {
  const permissions = new PermissionManager(defaultConfig(), true);
  assert.equal(permissions.decide("write", false, false, { path: "a.txt" }), "deny");
  assert.equal(permissions.decide("read", true, true, { path: "a.txt" }), "allow");
});

test("apply_patch permission targets every file in the patch", () => {
  const patch = [
    "*** Begin Patch",
    "*** Add File: a.txt",
    "+a",
    "*** Update File: b.txt",
    "-old",
    "+new",
    "*** End Patch",
  ].join("\n");
  const target = permissionTarget("apply_patch", { patch });
  assert.equal(target?.value, "a.txt,b.txt");
  assert.deepEqual(target?.segments, ["a.txt", "b.txt"]);
});
