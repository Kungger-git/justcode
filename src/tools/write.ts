import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolveWorkspacePath } from "./paths.ts";
import type { Tool } from "./types.ts";
import { stringArg } from "./types.ts";

export const writeTool: Tool = {
  name: "write",
  description:
    "Create a file or completely replace its contents. Prefer the edit tool for small changes to existing files. " +
    "Parent directories are created automatically. Always read an existing file before overwriting it.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path to write" },
      content: { type: "string", description: "Full file contents" },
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
    if (existed) {
      const previous = readFileSync(target, "utf8");
      if (previous === content) return `${requested} already has exactly that content.`;
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
    const lines = content === "" ? 0 : content.split("\n").length;
    return existed
      ? `Overwrote ${requested} (${lines} lines, ${Buffer.byteLength(content)} bytes).`
      : `Created ${requested} (${lines} lines, ${Buffer.byteLength(content)} bytes).`;
  },
};
