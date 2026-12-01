import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { resolveWorkspacePath } from "./paths.ts";
import type { Tool } from "./types.ts";
import { boolArg, stringArg } from "./types.ts";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const lsTool: Tool = {
  name: "ls",
  description:
    "List the entries of a directory with sizes. Use it to explore a project's structure. " +
    "Paths are relative to the working directory.",
  readOnly: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Directory to list (default: working directory)" },
      all: { type: "boolean", description: "Include hidden entries (default true)" },
    },
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.path ?? ".");
  },
  async execute(args, ctx) {
    const requested = args.path !== undefined ? stringArg(args, "path") : ".";
    const target = resolveWorkspacePath(ctx.cwd, requested, {
      allowOutside: ctx.config.allowOutsideWorkspace,
      mustExist: true,
    });
    const stat = statSync(target);
    if (!stat.isDirectory()) {
      return `${requested} (${formatSize(stat.size)})`;
    }

    const includeHidden = boolArg(args, "all", true);
    const entries = readdirSync(target, { withFileTypes: true })
      .filter((entry) => includeHidden || !entry.name.startsWith("."))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    if (entries.length === 0) return `${requested || "."} is empty.`;

    const lines = entries.slice(0, 500).map((entry) => {
      if (entry.isDirectory()) return `${entry.name}/`;
      if (entry.isSymbolicLink()) return `${entry.name} -> (symlink)`;
      try {
        const size = statSync(path.join(target, entry.name)).size;
        return `${entry.name}  (${formatSize(size)})`;
      } catch {
        return entry.name;
      }
    });

    if (entries.length > 500) lines.push(`… ${entries.length - 500} more entries not shown.`);
    return lines.join("\n");
  },
};
