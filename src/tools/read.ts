import { readFileSync, statSync } from "node:fs";
import { formatHash, hashContent, hashRegion } from "../hash-anchor.ts";
import type { ImageAttachment } from "../types.ts";
import { resolveWorkspacePath } from "./paths.ts";
import type { Tool, ToolOutput } from "./types.ts";
import { numberArg, stringArg } from "./types.ts";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_OUTPUT = 64 * 1024;

function imageMime(buffer: Buffer, file: string): string | undefined {
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.subarray(0, 6).toString("ascii") === "GIF87a" || buffer.subarray(0, 6).toString("ascii") === "GIF89a") {
    return "image/gif";
  }
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (buffer.subarray(0, 2).toString("ascii") === "BM") return "image/bmp";
  const lower = file.toLowerCase();
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  return undefined;
}

function visionUnavailable(ctx: Parameters<Tool["execute"]>[1]): boolean {
  const registry = ctx.services?.registry;
  if (!registry) return false;
  const model = registry.get(ctx.config.model);
  return model !== undefined && model.capabilities.vision === false;
}

function renderText(
  buffer: Buffer,
  offset: number,
  limit: number,
  requested: string,
): string {
  const text = buffer.toString("utf8");
  const lines = text.split(/\r?\n/);
  const total = lines.length;
  const fullHash = hashContent(buffer);
  const header = `${formatHash(fullHash)}  ${requested}`;
  if (offset > total) {
    return `${header}\nFile has ${total} lines; offset ${offset} is past the end.`;
  }
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  const last = offset + slice.length - 1;
  const region = last >= offset ? `  lines ${offset}-${last}: ${formatHash(hashRegion(text, offset, last))}` : "";
  const width = String(last).length;
  let output = slice
    .map((line, index) => `${String(offset + index).padStart(width, " ")}→${line}`)
    .join("\n");
  if (last < total) {
    output += `\n… ${total - last} more lines. Continue with offset=${last + 1}.`;
  }
  if (output.length > MAX_OUTPUT) {
    output = `${output.slice(0, MAX_OUTPUT)}\n… output truncated at ${MAX_OUTPUT} characters.`;
  }
  return `${header}${region}\n${output === "" ? "(file is empty)" : output}`;
}

export const readTool: Tool = {
  name: "read",
  description:
    "Read the contents of a file. Returns a sha256 anchor, numbered lines, and an anchor for the " +
    "returned region. Pass the anchor to edit/write as expectedHash to prove you edited the " +
    "version you read. Use offset and limit for large files. Always read a file before editing it. " +
    "Paths are relative to the working directory. Image files are returned to vision-capable models.",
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
    const requested = stringArg(args, "path");
    const target = resolveWorkspacePath(ctx.cwd, requested, {
      allowOutside: ctx.config.allowOutsideWorkspace,
      mustExist: true,
    });
    const stat = statSync(target);
    if (stat.isDirectory()) {
      throw new Error(`"${args.path}" is a directory. Use the ls tool instead.`);
    }
    const buffer = readFileSync(target);
    const mime = imageMime(buffer, target);
    if (mime) {
      if (visionUnavailable(ctx)) {
        throw new Error(
          `"${requested}" is an image, but the active model does not advertise vision support.`,
        );
      }
      if (buffer.length > MAX_IMAGE_BYTES) {
        throw new Error(
          `Image is ${(buffer.length / 1024 / 1024).toFixed(1)} MB, larger than the ${MAX_IMAGE_BYTES / 1024 / 1024} MB limit.`,
        );
      }
      ctx.services?.fileState?.record(target, buffer);
      const image: ImageAttachment = {
        mimeType: mime,
        data: buffer.toString("base64"),
        path: requested,
      };
      return {
        text: `Read image ${requested} (${mime}, ${buffer.length} bytes).`,
        images: [image],
      } satisfies ToolOutput;
    }

    if (stat.size > MAX_BYTES) {
      throw new Error(
        `File is ${(stat.size / 1024 / 1024).toFixed(1)} MB, larger than the ${MAX_BYTES / 1024 / 1024} MB limit. ` +
          "Use grep to search it, or bash with head/sed to read a slice.",
      );
    }
    if (buffer.subarray(0, 8192).includes(0)) {
      throw new Error(`"${args.path}" looks like a binary file and cannot be read as text.`);
    }
    ctx.services?.fileState?.record(target, buffer);

    const offset = Math.max(1, Math.floor(numberArg(args, "offset", 1)));
    const limit = Math.min(5000, Math.max(1, Math.floor(numberArg(args, "limit", 2000))));
    return renderText(buffer, offset, limit, requested);
  },
};
