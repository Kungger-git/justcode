import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { Config } from "./config.ts";

const MAX_INSTRUCTIONS = 16 * 1024;

function readIfPresent(file: string): string | undefined {
  try {
    if (!existsSync(file)) return undefined;
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > MAX_INSTRUCTIONS) return undefined;
    const text = readFileSync(file, "utf8").trim();
    return text.length > 0 ? text : undefined;
  } catch {
    return undefined;
  }
}

function instructionFiles(cwd: string): string[] {
  const names = [
    "JUSTCODE.md",
    "AGENTS.md",
    "CLAUDE.md",
    path.join(".justcode", "instructions.md"),
  ];
  const results: string[] = [];
  let current = cwd;
  for (let depth = 0; depth < 6; depth++) {
    for (const name of names) {
      const file = path.join(current, name);
      if (existsSync(file)) results.push(file);
      if (results.length >= 4) return results;
    }
    const parent = path.dirname(current);
    if (parent === current || current === homedir()) break;
    current = parent;
  }
  return results;
}

function isGitRepo(cwd: string): boolean {
  let current = cwd;
  for (let depth = 0; depth < 8; depth++) {
    if (existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return false;
}

export function buildSystemPrompt(
  cwd: string,
  config: Config,
  planMode: boolean,
  model: string,
): string {
  const sections: string[] = [];

  sections.push(
    "You are justcode, an AI coding assistant running in the user's terminal. " +
      "You help with software engineering tasks by inspecting repositories, editing files, and running commands. " +
      "You are not a chatbot: prefer doing the work over describing it.",
  );

  sections.push(
    [
      "## Working style",
      "- Be direct and concise. No preamble, no filler, no restating the question.",
      "- Read a file before editing it. Never invent file contents or claim to have run something you did not run.",
      "- Match the existing code style, naming, and formatting.",
      "- Prefer edit or multiedit for changes to existing files; use write only for new files or full rewrites.",
      "- Use grep, glob, and ls instead of shell find/grep when possible.",
      "- After changing code, run the relevant tests, type check, or build when practical.",
      "- Do not commit, push, rewrite git history, or install packages unless the user asks.",
      "- Do not run destructive commands (rm -rf, git reset --hard, force pushes) without explicit confirmation.",
      "- If a request is genuinely ambiguous, ask one short question before acting.",
      "- When you finish, summarize what changed and what the user should verify.",
    ].join("\n"),
  );

  sections.push(
    [
      "## Tools",
      "- read: read files with line numbers. Use offset/limit for large files.",
      "- write: create or fully replace a file.",
      "- edit: replace an exact string in a file.",
      "- multiedit: several exact replacements in one file.",
      "- bash: run a shell command in the working directory.",
      "- grep: search file contents.",
      "- glob: find files by pattern.",
      "- ls: list a directory.",
      "- todo: keep a short task list during multi-step work.",
      "Tool results are authoritative. If a tool fails, read the error and adjust instead of guessing.",
    ].join("\n"),
  );

  const files = instructionFiles(cwd);
  if (files.length > 0) {
    const blocks = files.map((file) => {
      const content = readIfPresent(file);
      if (!content) return "";
      return `### ${path.relative(cwd, file) || file}\n${content}`;
    });
    const joined = blocks.filter(Boolean).join("\n\n");
    if (joined) {
      sections.push(
        "## Project instructions\nThese instructions come from the repository. Follow them unless the user says otherwise.\n\n" + joined,
      );
    }
  }

  // Volatile fields go last so the stable prefix stays byte-identical between
  // turns and can be served from a provider prefix cache.
  sections.push(
    [
      "## Environment",
      `- Working directory: ${cwd}`,
      `- Platform: ${process.platform} ${process.arch}`,
      `- Node.js: ${process.version}`,
      `- Date: ${new Date().toISOString().slice(0, 10)}`,
      `- Model: ${model}`,
      `- Git repository: ${isGitRepo(cwd) ? "yes" : "no"}`,
    ].join("\n"),
  );

  if (planMode) {
    sections.push(
      "## Plan mode\n" +
        "You are in read-only plan mode. Inspect the code and produce a concrete plan, but do not modify files or run commands that change state. " +
        "End by asking the user to approve the plan.",
    );
  }

  return sections.join("\n\n");
}

export function compactionPrompt(transcript: string): string {
  return [
    "Summarize the conversation below so another assistant can continue the same task without the full history.",
    "Include: the user's goals, decisions made, files inspected or changed, commands run and their outcomes, and what remains to do.",
    "Be specific about file paths, function names, and errors. Keep it under 800 words. Do not add commentary.",
    "",
    "<transcript>",
    transcript,
    "</transcript>",
  ].join("\n");
}
