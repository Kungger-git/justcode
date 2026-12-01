import { readFileSync, statSync } from "node:fs";
import { resolveWorkspacePath } from "./paths.ts";
import type { Tool } from "./types.ts";
import { numberArg, stringArg } from "./types.ts";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT = 64 * 1024;

export const readTool: Tool = {
  name: "read",
  description:
    "Read the contents of a file. Returns numbered lines. Use offset and limit for large files. " +
    "Always read a file before editing it. Paths are relative to the working directory.",
  readOnly: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path to read" },
      offset: { type: "number", description: "1-based line number to start at (default 1)" },
      limit: { type: "number", description: "Maximum number of lines to return (default 2000, max 5000)" },
    },
    required: ["path"],
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.path ?? "");
  },
  async execute(args, ctx) {
    const target = resolveWorkspacePath(ctx.cwd, stringArg(args, "path"), {
      allowOutside: ctx.config.allowOutsideWorkspace,
      mustExist: true,
    });
    const stat = statSync(target);
    if (stat.isDirectory()) {
      throw new Error(`"${args.path}" is a directory. Use the ls tool instead.`);
    }
    if (stat.size > MAX_BYTES) {
      throw new Error(
        `File is ${(stat.size / 1024 / 1024).toFixed(1)} MB, larger than the ${MAX_BYTES / 1024 / 1024} MB limit. ` +
          "Use grep to search it, or bash with head/sed to read a slice.",
      );
    }

    const buffer = readFileSync(target);
    if (buffer.subarray(0, 8192).includes(0)) {
      throw new Error(`"${args.path}" looks like a binary file and cannot be read as text.`);
    }

    const text = buffer.toString("utf8");
    const lines = text.split(/\r?\n/);
    const total = lines.length;
    const offset = Math.max(1, Math.floor(numberArg(args, "offset", 1)));
    const limit = Math.min(5000, Math.max(1, Math.floor(numberArg(args, "limit", 2000))));

    if (offset > total) {
      return `File has ${total} lines; offset ${offset} is past the end.`;
    }

    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const width = String(offset + slice.length - 1).length;
    let output = slice
      .map((line, index) => `${String(offset + index).padStart(width, " ")}→${line}`)
      .join("\n");

    if (offset + slice.length - 1 < total) {
      output += `\n… ${total - (offset + slice.length - 1)} more lines. Continue with offset=${offset + slice.length}.`;
    }
    if (output.length > MAX_OUTPUT) {
      output = `${output.slice(0, MAX_OUTPUT)}\n… output truncated at ${MAX_OUTPUT} characters.`;
    }
    return output === "" ? "(file is empty)" : output;
  },
};
