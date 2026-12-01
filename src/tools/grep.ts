import { readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { resolveWorkspacePath } from "./paths.ts";
import { matchesGlob, walkFiles } from "./walk.ts";
import type { Tool } from "./types.ts";
import { boolArg, numberArg, stringArg } from "./types.ts";

const DEFAULT_LIMIT = 100;
const MAX_LINE = 400;

function rgAvailable(): boolean {
  const result = spawnSync("rg", ["--version"], { stdio: "ignore" });
  return result.status === 0;
}

let rgChecked: boolean | undefined;

function hasRipgrep(): boolean {
  if (rgChecked === undefined) rgChecked = rgAvailable();
  return rgChecked;
}

export const grepTool: Tool = {
  name: "grep",
  description:
    "Search file contents with a regular expression (or literal text). Returns path:line: text. " +
    "Use include to filter by glob, e.g. \"*.ts\". Skips node_modules, .git, and build output. " +
    "Prefer this over running grep or rg through bash.",
  readOnly: true,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regular expression or literal text to find" },
      path: { type: "string", description: "File or directory to search (default: workspace root)" },
      include: { type: "string", description: "Only search files matching this glob, e.g. \"*.ts\"" },
      literal: { type: "boolean", description: "Treat pattern as literal text" },
      caseSensitive: { type: "boolean", description: "Case-sensitive matching (default true)" },
      limit: { type: "number", description: "Maximum matching lines to return (default 100)" },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.pattern ?? "");
  },
  async execute(args, ctx) {
    const pattern = stringArg(args, "pattern");
    if (pattern.length === 0) throw new Error("pattern must not be empty.");
    const limit = Math.min(500, Math.max(1, Math.floor(numberArg(args, "limit", DEFAULT_LIMIT))));
    const caseSensitive = boolArg(args, "caseSensitive", true);
    const literal = boolArg(args, "literal", false);
    const include = typeof args.include === "string" ? args.include : undefined;
    const searchPath = args.path !== undefined
      ? resolveWorkspacePath(ctx.cwd, stringArg(args, "path"), {
          allowOutside: ctx.config.allowOutsideWorkspace,
          mustExist: true,
        })
      : ctx.cwd;

    if (hasRipgrep()) {
      const rgArgs = [
        "--line-number",
        "--no-heading",
        "--color",
        "never",
        "--max-columns",
        String(MAX_LINE),
        "--max-count",
        "50",
      ];
      if (!caseSensitive) rgArgs.push("-i");
      if (literal) rgArgs.push("-F");
      if (include) rgArgs.push("--glob", include);
      rgArgs.push("--", pattern, searchPath);

      const result = spawnSync("rg", rgArgs, {
        cwd: ctx.cwd,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      });
      if (result.status === 2) {
        throw new Error((result.stderr || "ripgrep failed").trim().slice(0, 1000));
      }
      const lines = (result.stdout || "")
        .split(/\r?\n/)
        .filter((line) => line.length > 0);
      if (lines.length === 0) return `No matches for ${JSON.stringify(pattern)}.`;
      const shown = lines.slice(0, limit).map((line) => {
        const prefix = ctx.cwd.endsWith(path.sep) ? ctx.cwd : ctx.cwd + path.sep;
        return line.startsWith(prefix) ? line.slice(prefix.length) : line;
      });
      return [
        ...shown,
        ...(lines.length > limit ? [`… ${lines.length - limit} more matching lines not shown.`] : []),
      ].join("\n");
    }

    // Fallback when ripgrep is not installed.
    let regex: RegExp | undefined;
    if (!literal) {
      try {
        regex = new RegExp(pattern, caseSensitive ? "" : "i");
      } catch (error) {
        throw new Error(`Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const needle = caseSensitive ? pattern : pattern.toLowerCase();
    const results: string[] = [];
    const candidates = statSync(searchPath).isDirectory()
      ? walkFiles(searchPath)
      : [searchPath];

    for (const file of candidates) {
      if (results.length >= limit) break;
      if (include && !matchesGlob(path.relative(ctx.cwd, file), [include])) continue;
      let size = 0;
      try {
        size = statSync(file).size;
      } catch {
        continue;
      }
      if (size > 2 * 1024 * 1024) continue;
      let text: string;
      try {
        const buffer = readFileSync(file);
        if (buffer.subarray(0, 4096).includes(0)) continue;
        text = buffer.toString("utf8");
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const matched = regex
          ? regex.test(line)
          : (caseSensitive ? line : line.toLowerCase()).includes(needle);
        if (matched) {
          results.push(`${path.relative(ctx.cwd, file)}:${index + 1}: ${line.slice(0, MAX_LINE)}`);
          if (results.length >= limit) break;
        }
      }
    }

    if (results.length === 0) return `No matches for ${JSON.stringify(pattern)}.`;
    return results.join("\n");
  },
};
