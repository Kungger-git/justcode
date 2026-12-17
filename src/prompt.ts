import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { configDir } from "./config.ts";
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

const INSTRUCTION_NAMES = [
  "AGENTS.md",
  "AGENTS.local.md",
  "JUSTCODE.md",
  "CLAUDE.md",
  path.join(".justcode", "instructions.md"),
];

/**
 * Instruction files, outermost first so a nested AGENTS.md can refine a
 * repository-wide one. Global files live next to the justcode config.
 */
export function instructionFiles(cwd: string): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  const add = (file: string): void => {
    if (!existsSync(file)) return;
    const key = path.resolve(file);
    if (seen.has(key)) return;
    seen.add(key);
    results.push(file);
  };

  for (const dir of [configDir(), path.join(homedir(), ".justcode")]) {
    for (const name of ["AGENTS.md", "AGENTS.local.md"]) {
      add(path.join(dir, name));
    }
  }

  const dirs: string[] = [];
  const home = path.resolve(homedir());
  let current = cwd;
  for (let depth = 0; depth < 32; depth++) {
    dirs.push(current);
    const parent = path.dirname(current);
    if (parent === current || current === home) break;
    current = parent;
  }
  for (const dir of dirs.reverse()) {
    for (const name of INSTRUCTION_NAMES) add(path.join(dir, name));
  }
  return results;
}

/** Cheap fingerprint used to invalidate the cached system prompt. */
export function instructionsSignature(cwd: string): string {
  return instructionFiles(cwd)
    .map((file) => {
      try {
        const stat = statSync(file);
        return `${file}:${stat.mtimeMs}:${stat.size}`;
      } catch {
        return file;
      }
    })
    .join("|");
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
  options: { compactTools?: boolean; maxInstructionsChars?: number } = {},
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
      "- read returns a sha256 anchor. Pass it as expectedHash to edit/write to prove the file has not changed since you read it.",
      "- Match the existing code style, naming, and formatting.",
      "- Prefer edit or multiedit for changes to existing files; use write only for new files or full rewrites.",
      "- Use grep, glob, and ls instead of shell find/grep when possible.",
      "- After changing code, run the relevant tests, type check, or build when practical.",
      "- Do not commit, push, rewrite git history, or install packages unless the user asks.",
      "- Before importing or installing a package, verify that it exists. Never invent package names.",
      "- Do not run destructive commands (rm -rf, git reset --hard, force pushes) without explicit confirmation.",
      "- If a request is genuinely ambiguous, ask one short question before acting.",
      "- When you finish, summarize what changed and what the user should verify.",
    ].join("\n"),
  );

  if (!options.compactTools) {
  sections.push(
    [
      "## Tools",
      "- read: read files with line numbers and sha256 anchors. Use offset/limit for large files.",
      "- write: create or fully replace a file; accepts expectedHash.",
      "- edit: replace an exact string in a file; accepts expectedHash and an optional region anchor.",
      "- multiedit: several exact replacements in one file; accepts expectedHash.",
      "- apply_patch: apply a unified patch to one or more files; accepts expectedHashes per path.",
      "- bash: run a shell command in the working directory.",
      "- bash_output: read output from a background bash job.",
      "- bash_kill: stop a background bash job.",
      "- grep: search file contents.",
      "- glob: find files by pattern.",
      "- ls: list a directory.",
      "- webfetch: fetch a public URL and return readable text.",
      "- websearch: search the web when configured.",
      "- skill: load a specialized workflow from a SKILL.md file.",
      "- task: run a focused read-only investigation in a fresh context.",
      "- todo: keep a short task list during multi-step work.",
      "- ask_user: ask the user a multiple-choice question when a decision needs their input.",
      "- tool_search: find additional MCP tools when many are configured.",
      "Tool results are authoritative. If a tool fails, read the error and adjust instead of guessing.",
      "If a call is rejected for malformed arguments, reissue it as one JSON object with every required field. Do not wrap native tool calls in prose.",
    ].join("\n"),
  );
  }

  const files = instructionFiles(cwd);
  if (files.length > 0) {
    const blocks = files.map((file) => {
      const content = readIfPresent(file);
      if (!content) return "";
      return `### ${path.relative(cwd, file) || file}\n${content}`;
    });
    let joined = blocks.filter(Boolean).join("\n\n");
    const limit = options.maxInstructionsChars;
    if (limit !== undefined && limit > 0 && joined.length > limit) {
      joined =
        joined.slice(0, limit).trimEnd() +
        "\n… (truncated to fit the local model context window)";
    }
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

function describeToolParameters(parameters: Record<string, unknown>): string {
  const properties =
    parameters.properties && typeof parameters.properties === "object"
      ? (parameters.properties as Record<string, Record<string, unknown>>)
      : {};
  const required = new Set(
    Array.isArray(parameters.required)
      ? parameters.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  return Object.entries(properties)
    .map(([name, schema]) => {
      const rawType = schema?.type;
      const type =
        typeof rawType === "string"
          ? rawType
          : Array.isArray(rawType)
            ? rawType.join("|")
            : "any";
      const values =
        Array.isArray(schema?.enum) && schema.enum.length > 0
          ? `=${schema.enum.map(String).join("|")}`
          : "";
      return `${name}:${type}${values}${required.has(name) ? "*" : ""}`;
    })
    .join(", ");
}

function firstSentence(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  const match = /^(.+?[.!?])(?:\s|$)/.exec(normalized);
  return (match ? match[1] : normalized).slice(0, 160);
}

/**
 * Compact tool instructions for endpoints without native tool calling, such as
 * the local runai API. justcode's tool-repair layer parses these text calls.
 */
export function localToolPrompt(
  tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>,
): string {
  if (tools.length === 0) return "";
  const lines = tools.map((tool) => {
    const params = describeToolParameters(tool.parameters);
    return `- ${tool.name}${params ? `(${params})` : ""}: ${firstSentence(tool.description)}`;
  });
  return [
    "## Tool calling on this endpoint",
    "Native tool calls are not supported by this local endpoint. To call a tool, reply with exactly one block and no surrounding prose:",
    '<tool_call>{"name":"<tool>","arguments":{...}}</tool_call>',
    "Arguments must be a JSON object; keys marked * are required. Wait for the tool result before continuing.",
    "Available tools:",
    ...lines,
  ].join("\n");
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
