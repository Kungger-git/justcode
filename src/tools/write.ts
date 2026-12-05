import { existsSync, readFileSync } from "node:fs";
import { atomicWriteFile } from "../atomic.ts";
import { assertFileHash } from "../hash-anchor.ts";
import { checkImports } from "../package-check.ts";
import { resolveWorkspacePath } from "./paths.ts";
import type { Tool } from "./types.ts";
import { stringArg } from "./types.ts";

export const writeTool: Tool = {
  name: "write",
  description:
    "Create a file or completely replace its contents. Prefer the edit or apply_patch tools for small changes to existing files. " +
    "Parent directories are created automatically. Always read an existing file before overwriting it.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path to write" },
      content: { type: "string", description: "Full file contents" },
      expectedHash: {
        type: "string",
        description: "sha256 anchor from read; rejects the overwrite if the file changed",
      },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.path ?? "");
  },
  async execute(args, ctx) {
    const requested = stringArg(args, "path");
    const content = stringArg(args, "content");
    if (Buffer.byteLength(content) > 2 * 1024 * 1024) {
      throw new Error("Refusing to write more than 2 MB in one call. Split the file into smaller writes.");
    }
    const target = resolveWorkspacePath(ctx.cwd, requested, {
      allowOutside: ctx.config.allowOutsideWorkspace,
    });
    const existed = existsSync(target);
    let previous = "";
    if (existed) {
      ctx.services?.fileState?.assertNotStale(target, requested);
      previous = readFileSync(target, "utf8");
      assertFileHash(
        previous,
        typeof args.expectedHash === "string" ? args.expectedHash : undefined,
        requested,
      );
      if (previous === content) return `${requested} already has exactly that content.`;
    }
    const importCheck = await checkImports(requested, previous, content, ctx.config, ctx.cwd, {
      signal: ctx.signal,
    });
    if (importCheck.blocked) throw new Error(importCheck.text);
    atomicWriteFile(target, content);
    ctx.services?.fileState?.noteWrite(target, content);
    const lines = content === "" ? 0 : content.split("\n").length;
    const summary = existed
      ? `Overwrote ${requested} (${lines} lines, ${Buffer.byteLength(content)} bytes).`
      : `Created ${requested} (${lines} lines, ${Buffer.byteLength(content)} bytes).`;
    return importCheck.warning ? `${summary}\n\n${importCheck.warning}` : summary;
  },
};
