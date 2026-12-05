import { readFileSync } from "node:fs";
import { atomicWriteFile } from "../atomic.ts";
import { diffKey, takeDiff } from "../diff-cache.ts";
import { assertFileHash, assertRegionHash, isRegionAnchor } from "../hash-anchor.ts";
import { checkImports } from "../package-check.ts";
import { resolveWorkspacePath } from "./paths.ts";
import type { Tool } from "./types.ts";
import { boolArg, stringArg } from "./types.ts";

export interface EditOutcome {
  text: string;
  replacements: number;
  flexible: boolean;
}

const TYPOGRAPHIC: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201A": "'",
  "\u201B": "'",
  "\u201C": '"',
  "\u201D": '"',
  "\u201E": '"',
  "\u2013": "-",
  "\u2014": "-",
  "\u2015": "-",
  "\u2212": "-",
  "\u00A0": " ",
  "\u2026": "...",
};

interface Normalized {
  text: string;
  map: number[];
}

/** Collapse whitespace and typographic variants while remembering original offsets. */
function normalizeWithMap(input: string): Normalized {
  const chars: string[] = [];
  const map: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let ch = input[i];
    if (ch === "\r") continue;
    ch = TYPOGRAPHIC[ch] ?? ch;
    if (/\s/.test(ch)) {
      if (chars.length > 0 && chars[chars.length - 1] === " ") continue;
      ch = " ";
    }
    chars.push(ch);
    map.push(i);
  }
  let start = 0;
  let end = chars.length;
  while (start < end && chars[start] === " ") start++;
  while (end > start && chars[end - 1] === " ") end--;
  return { text: chars.slice(start, end).join(""), map: map.slice(start, end) };
}

function locateFlexible(haystack: string, needle: string): { start: number; end: number } | undefined {
  const normalizedNeedle = normalizeWithMap(needle).text;
  if (normalizedNeedle.length === 0) return undefined;
  const normalizedHaystack = normalizeWithMap(haystack);
  const index = normalizedHaystack.text.indexOf(normalizedNeedle);
  if (index === -1) return undefined;
  const start = normalizedHaystack.map[index];
  const last = index + normalizedNeedle.length - 1;
  const end = normalizedHaystack.map[last] + 1;
  if (start === undefined || end === undefined) return undefined;
  return { start, end };
}

export function applyEdit(
  text: string,
  oldString: string,
  newString: string,
  replaceAll: boolean,
): EditOutcome {
  if (oldString.length === 0) {
    throw new Error("oldString must not be empty. Use write to create a file.");
  }

  let replacement = newString;
  if (text.includes("\r\n") && !replacement.includes("\r\n")) {
    replacement = replacement.replace(/\n/g, "\r\n");
  }

  const occurrences = text.split(oldString).length - 1;
  if (occurrences > 0) {
    if (occurrences > 1 && !replaceAll) {
      throw new Error(
        `oldString occurs ${occurrences} times. Add more surrounding context, or set replaceAll to true.`,
      );
    }
    return {
      text: replaceAll ? text.split(oldString).join(replacement) : text.replace(oldString, replacement),
      replacements: replaceAll ? occurrences : 1,
      flexible: false,
    };
  }

  const match = locateFlexible(text, oldString);
  if (!match) {
    throw new Error("oldString was not found in the file. Read the file again and copy the text exactly.");
  }

  if (replaceAll) {
    const matched = text.slice(match.start, match.end);
    const count = text.split(matched).length - 1;
    return {
      text: text.split(matched).join(replacement),
      replacements: count,
      flexible: true,
    };
  }
  return {
    text: text.slice(0, match.start) + replacement + text.slice(match.end),
    replacements: 1,
    flexible: true,
  };
}

export const editTool: Tool = {
  name: "edit",
  description:
    "Replace an exact string in a file. oldString must match the current file contents, including indentation. " +
    "Use replaceAll for repeated occurrences. Read the file first. Returns a diff of the change.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File to edit" },
      oldString: { type: "string", description: "Exact text to replace" },
      newString: { type: "string", description: "Replacement text" },
      replaceAll: { type: "boolean", description: "Replace every occurrence (default false)" },
      expectedHash: {
        type: "string",
        description: "sha256 anchor returned by read; rejects the edit if the file changed",
      },
      region: {
        type: "object",
        description: "Optional line-range anchor returned by read",
        properties: {
          startLine: { type: "number" },
          endLine: { type: "number" },
          hash: { type: "string" },
        },
        required: ["startLine", "endLine", "hash"],
        additionalProperties: false,
      },
    },
    required: ["path", "oldString", "newString"],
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
    const outcome = applyEdit(
      original,
      stringArg(args, "oldString"),
      stringArg(args, "newString"),
      boolArg(args, "replaceAll", false),
    );
    if (outcome.text === original) return `${requested} is unchanged.`;
    const importCheck = await checkImports(requested, original, outcome.text, ctx.config, ctx.cwd, {
      signal: ctx.signal,
    });
    if (importCheck.blocked) throw new Error(importCheck.text);
    atomicWriteFile(target, outcome.text);
    ctx.services?.fileState?.noteWrite(target, outcome.text);
    const diff =
      takeDiff(diffKey("edit", args)) ??
      (await import("../diff.ts")).diffLines(original, outcome.text);
    return `Edited ${requested} (${outcome.replacements} replacement${outcome.replacements === 1 ? "" : "s"}).\n${diff}${
      importCheck.warning ? `\n\n${importCheck.warning}` : ""
    }`;
  },
};
