import { spawnSync } from "node:child_process";
import path from "node:path";
import { resolveWorkspacePath } from "./paths.ts";
import { matchesGlob, walkFiles } from "./walk.ts";
import type { Tool } from "./types.ts";
import { numberArg, stringArg } from "./types.ts";

const DEFAULT_LIMIT = 200;

export const globTool: Tool = {
  name: "glob",
  description:
    "List files matching a glob pattern, e.g. \"src/**/*.ts\" or \"**/*.test.ts\". " +
    "Returns paths relative to the working directory. Use this to discover files before reading them.",
  readOnly: true,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern" },
      path: { type: "string", description: "Directory to search (default: workspace root)" },
      limit: { type: "number", description: "Maximum paths to return (default 200)" },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.pattern ?? "");
  },
  async execute(args, ctx) {
    const pattern = stringArg(args, "pattern");
    const limit = Math.min(2000, Math.max(1, Math.floor(numberArg(args, "limit", DEFAULT_LIMIT))));
    const root = args.path !== undefined
      ? resolveWorkspacePath(ctx.cwd, stringArg(args, "path"), {
          allowOutside: ctx.config.allowOutsideWorkspace,
          mustExist: true,
        })
      : ctx.cwd;

    const result = spawnSync("rg", ["--files", "--hidden", "-g", "!.git/**", "-g", pattern, root], {
      cwd: ctx.cwd,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });

    let files: string[] | undefined;
    if (result.error === undefined && result.status !== 2) {
      files = (result.stdout || "")
        .split(/\r?\n/)
        .filter((line) => line.length > 0)
        .map((file) => path.relative(ctx.cwd, file))
        .sort();
    } else {
      const found: string[] = [];
      for (const file of walkFiles(root, { includeHidden: false })) {
        const relative = path.relative(ctx.cwd, file);
        if (matchesGlob(relative, [pattern])) found.push(relative);
        if (found.length > 5000) break;
      }
      files = found.sort();
    }

    if (files.length === 0) return `No files match ${JSON.stringify(pattern)}.`;
    return [
      ...files.slice(0, limit),
      ...(files.length > limit ? [`… ${files.length - limit} more files not shown.`] : []),
    ].join("\n");
  },
};
