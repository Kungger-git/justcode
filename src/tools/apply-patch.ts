import { existsSync, readFileSync } from "node:fs";
import { atomicWriteFile } from "../atomic.ts";
import { diffLines } from "../diff.ts";
import { assertFileHash } from "../hash-anchor.ts";
import { checkImports } from "../package-check.ts";
import { resolveWorkspacePath } from "./paths.ts";
import type { Tool } from "./types.ts";
import { stringArg } from "./types.ts";

interface PatchFile {
  kind: "add" | "update" | "delete";
  path: string;
  hunks: string[][];
  added: string[];
}

function parsePatch(text: string): PatchFile[] {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let index = 0;
  while (index < lines.length && lines[index].trim() === "") index++;
  if (!/^\*\*\* Begin Patch$/.test(lines[index]?.trim() ?? "")) {
    throw new Error("Patch must start with '*** Begin Patch'.");
  }
  index++;
  const files: PatchFile[] = [];
  let ended = false;

  while (index < lines.length) {
    const line = lines[index];
    const add = /^\*\*\* Add File: (.+)$/.exec(line);
    const update = /^\*\*\* Update File: (.+)$/.exec(line);
    const remove = /^\*\*\* Delete File: (.+)$/.exec(line);
    if (/^\*\*\* End Patch$/.test(line.trim())) {
      ended = true;
      index++;
      break;
    }
    if (!add && !update && !remove) {
      if (line.trim() === "") {
        index++;
        continue;
      }
      throw new Error(`Unexpected patch line: ${line.slice(0, 120)}`);
    }
    const path = (add ?? update ?? remove)![1].trim();
    if (!path) throw new Error("Patch file path must not be empty.");
    index++;

    if (remove) {
      files.push({ kind: "delete", path, hunks: [], added: [] });
      continue;
    }
    if (add) {
      const added: string[] = [];
      while (index < lines.length && !lines[index].startsWith("*** ")) {
        const current = lines[index];
        if (current.startsWith("+")) added.push(current.slice(1));
        else if (current.trim() === "") added.push("");
        else throw new Error(`Added file lines must start with '+': ${current.slice(0, 120)}`);
        index++;
      }
      files.push({ kind: "add", path, hunks: [], added });
      continue;
    }

    const hunks: string[][] = [];
    let current: string[] = [];
    while (index < lines.length && !lines[index].startsWith("*** ")) {
      const currentLine = lines[index];
      if (currentLine.startsWith("@@")) {
        if (current.length > 0) hunks.push(current);
        current = [];
        index++;
        continue;
      }
      if (
        currentLine.startsWith("+") ||
        currentLine.startsWith("-") ||
        currentLine.startsWith(" ") ||
        currentLine.trim() === ""
      ) {
        current.push(currentLine);
        index++;
        continue;
      }
      throw new Error(`Unexpected update line: ${currentLine.slice(0, 120)}`);
    }
    if (current.length > 0) hunks.push(current);
    files.push({ kind: "update", path, hunks, added: [] });
  }

  if (!ended) throw new Error("Patch is missing '*** End Patch'.");
  if (files.length === 0) throw new Error("Patch does not contain any files.");
  return files;
}

function applyHunk(content: string, hunk: string[]): string {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);
  const oldLines: string[] = [];
  const newLines: string[] = [];
  for (const raw of hunk) {
    const prefix = raw.slice(0, 1);
    const body = raw.slice(1);
    if (prefix === " " || prefix === "") {
      oldLines.push(body);
      newLines.push(body);
    } else if (prefix === "-") {
      oldLines.push(body);
    } else if (prefix === "+") {
      newLines.push(body);
    } else {
      throw new Error(`Invalid hunk line: ${raw.slice(0, 120)}`);
    }
  }
  if (oldLines.length === 0) throw new Error("A hunk must contain context or removed lines.");

  const matches: number[] = [];
  for (let start = 0; start <= lines.length - oldLines.length; start++) {
    let matched = true;
    for (let offset = 0; offset < oldLines.length; offset++) {
      if (lines[start + offset] !== oldLines[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) matches.push(start);
  }
  if (matches.length === 0) {
    throw new Error("Hunk context was not found in the file. Re-read the file and regenerate the patch.");
  }
  if (matches.length > 1) {
    throw new Error("Hunk context is ambiguous. Add more surrounding context to the patch.");
  }
  const start = matches[0];
  lines.splice(start, oldLines.length, ...newLines);
  return lines.join(eol);
}

export const applyPatchTool: Tool = {
  name: "apply_patch",
  description:
    "Apply a multi-file patch. Use the '*** Begin Patch' format with Add File, Update File, " +
    "and Delete File sections. Update hunks use ' ', '-', and '+' line prefixes. All files are " +
    "validated before anything is written. Read every existing file first.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      patch: { type: "string", description: "Patch text in the Begin Patch format" },
      expectedHashes: {
        type: "object",
        description: "Optional map of file path to the sha256 anchor returned by read",
        additionalProperties: { type: "string" },
      },
    },
    required: ["patch"],
    additionalProperties: false,
  },
  summarize(args) {
    const patch = String(args.patch ?? "");
    const names = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(
      (match) => match[1].trim(),
    );
    return names.join(", ").slice(0, 160);
  },
  async execute(args, ctx) {
    const files = parsePatch(stringArg(args, "patch"));
    const expectedHashes =
      args.expectedHashes &&
      typeof args.expectedHashes === "object" &&
      !Array.isArray(args.expectedHashes)
        ? (args.expectedHashes as Record<string, unknown>)
        : {};
    const planned: Array<{
      file: PatchFile;
      target: string;
      original: string;
      next: string;
      warning?: string;
    }> = [];

    for (const file of files) {
      const target = resolveWorkspacePath(ctx.cwd, file.path, {
        allowOutside: ctx.config.allowOutsideWorkspace,
        mustExist: file.kind !== "add",
      });
      const exists = existsSync(target);
      if (file.kind === "add" && exists) {
        throw new Error(`${file.path} already exists; use Update File instead.`);
      }
      if ((file.kind === "update" || file.kind === "delete") && !exists) {
        throw new Error(`${file.path} does not exist.`);
      }
      if (file.kind !== "add") {
        ctx.services?.fileState?.assertFresh(target, file.path);
      }
      const original = exists ? readFileSync(target, "utf8") : "";
      if (file.kind !== "add") {
        const expected = expectedHashes[file.path];
        assertFileHash(
          original,
          typeof expected === "string" ? expected : undefined,
          file.path,
        );
      }
      let next = original;
      if (file.kind === "add") {
        next = file.added.join("\n");
        if (file.added.length > 0) next += "\n";
      } else if (file.kind === "delete") {
        next = "";
      } else {
        for (const hunk of file.hunks) next = applyHunk(next, hunk);
      }
      planned.push({ file, target, original, next });
    }

    for (const entry of planned) {
      if (entry.file.kind === "delete") continue;
      const importCheck = await checkImports(
        entry.file.path,
        entry.original,
        entry.next,
        ctx.config,
        ctx.cwd,
        { signal: ctx.signal },
      );
      if (importCheck.blocked) throw new Error(importCheck.text);
      entry.warning = importCheck.warning;
    }

    const chunks: string[] = [];
    for (const entry of planned) {
      if (entry.file.kind === "delete") {
        const { rmSync } = await import("node:fs");
        rmSync(entry.target, { force: true });
        ctx.services?.fileState?.forget(entry.target);
        chunks.push(`Deleted ${entry.file.path}.`);
        continue;
      }
      atomicWriteFile(entry.target, entry.next);
      ctx.services?.fileState?.noteWrite(entry.target, entry.next);
      if (entry.file.kind === "add") {
        chunks.push(`Added ${entry.file.path}.`);
      } else {
        chunks.push(`Updated ${entry.file.path}.\n${diffLines(entry.original, entry.next)}`);
      }
      if (entry.warning) chunks.push(entry.warning);
    }
    return chunks.join("\n");
  },
};
