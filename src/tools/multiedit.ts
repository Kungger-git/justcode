import { readFileSync, statSync } from "node:fs";
import { atomicWriteFile } from "../atomic.ts";
import { diffLines } from "../diff.ts";
import { diffKey, takeDiff } from "../diff-cache.ts";
import { assertFileHash, assertRegionHash, isRegionAnchor } from "../hash-anchor.ts";
import { checkImports } from "../package-check.ts";
import { applyEdit } from "./edit.ts";
import { resolveWorkspacePath } from "./paths.ts";
import type { Tool } from "./types.ts";
import { boolArg, stringArg } from "./types.ts";

interface EditSpec {
  oldString: string;
  newString: string;
  replaceAll?: boolean;
}

export const multieditTool: Tool = {
  name: "multiedit",
  description:
    "Apply several exact-string replacements to one file in a single call. " +
    "Each edit is applied in order. Use this instead of calling edit repeatedly on the same file.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File to edit" },
      expectedHash: {
        type: "string",
        description: "sha256 anchor from read; rejects the edit if the file changed",
      },
      region: {
        type: "object",
        properties: {
          startLine: { type: "number" },
          endLine: { type: "number" },
          hash: { type: "string" },
        },
        required: ["startLine", "endLine", "hash"],
        additionalProperties: false,
      },
      edits: {
        type: "array",
        description: "Edits to apply in order",
        items: {
          type: "object",
          properties: {
            oldString: { type: "string" },
            newString: { type: "string" },
            replaceAll: { type: "boolean" },
          },
          required: ["oldString", "newString"],
          additionalProperties: false,
        },
      },
    },
    required: ["path", "edits"],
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
    ctx.services?.fileState?.assertFresh(target, requested);
    const original = readFileSync(target, "utf8");
    assertFileHash(
      original,
      typeof args.expectedHash === "string" ? args.expectedHash : undefined,
      requested,
    );
    if (args.region !== undefined) {
      if (!isRegionAnchor(args.region)) {
        throw new Error("region must contain startLine, endLine, and hash.");
      }
      assertRegionHash(original, args.region, requested);
    }
    let current = original;

    const rawEdits = args.edits;
    if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
      throw new Error("edits must be a non-empty array.");
    }
    const edits = rawEdits.map((raw, index) => {
      if (!raw || typeof raw !== "object") throw new Error(`Edit ${index + 1} must be an object.`);
      const spec = raw as Record<string, unknown>;
      return {
        oldString: stringArg(spec, "oldString"),
        newString: stringArg(spec, "newString"),
        replaceAll: boolArg(spec, "replaceAll", false),
      } satisfies EditSpec;
    });

    let replacements = 0;
    for (const [index, edit] of edits.entries()) {
      try {
        const outcome = applyEdit(current, edit.oldString, edit.newString, edit.replaceAll);
        current = outcome.text;
        replacements += outcome.replacements;
      } catch (error) {
        throw new Error(
          `Edit ${index + 1} of ${edits.length} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (current === original) return `${requested} is unchanged.`;
    const importCheck = await checkImports(requested, original, current, ctx.config, ctx.cwd, {
      signal: ctx.signal,
    });
    if (importCheck.blocked) throw new Error(importCheck.text);
    atomicWriteFile(target, current);
    ctx.services?.fileState?.noteWrite(target, current);
    const diff = takeDiff(diffKey("multiedit", args)) ?? diffLines(original, current);
    return `Edited ${requested} (${edits.length} edits, ${replacements} replacements).\n${diff}${
      importCheck.warning ? `\n\n${importCheck.warning}` : ""
    }`;
  },
};

export function fileSize(target: string): number {
  try {
    return statSync(target).size;
  } catch {
    return 0;
  }
}
