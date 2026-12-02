import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { configDir } from "./config.ts";

export interface CustomCommand {
  /** Command name without the leading slash. Nested folders become `team/review`. */
  name: string;
  description: string;
  /** Markdown body, with frontmatter removed. */
  template: string;
  /** Optional model override from frontmatter. */
  model?: string;
  /** Where the command was found. */
  source: "global" | "project";
  path: string;
}

function commandDirs(cwd: string): Array<{ dir: string; source: CustomCommand["source"] }> {
  return [
    { dir: path.join(configDir(), "commands"), source: "global" },
    { dir: path.join(cwd, ".justcode", "commands"), source: "project" },
  ];
}

function markdownFiles(root: string): string[] {
  const files: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        files.push(full);
      }
    }
  }
  files.sort();
  return files;
}

interface ParsedCommand {
  description: string;
  template: string;
  model?: string;
}

function parseCommandFile(text: string): ParsedCommand {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { description: "", template: normalized.trim() };
  }
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) {
    return { description: "", template: normalized.trim() };
  }
  const header = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, "");
  let description = "";
  let model: string | undefined;
  for (const raw of header.split("\n")) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(raw.trim());
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim().replace(/^["']|["']$/g, "");
    if (key === "description") description = value;
    if (key === "model") model = value || undefined;
  }
  return { description, template: body.trim(), model };
}

/** Discover project and global Markdown commands. Project commands win on name clashes. */
export function discoverCommands(cwd: string): CustomCommand[] {
  const commands = new Map<string, CustomCommand>();
  for (const { dir, source } of commandDirs(cwd)) {
    try {
      if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    for (const file of markdownFiles(dir)) {
      const relative = path.relative(dir, file).replace(/\\/g, "/").replace(/\.md$/i, "");
      if (!relative || relative.startsWith("..")) continue;
      let parsed: ParsedCommand;
      try {
        parsed = parseCommandFile(readFileSync(file, "utf8"));
      } catch {
        continue;
      }
      if (!parsed.template) continue;
      commands.set(relative, {
        name: relative,
        description: parsed.description,
        template: parsed.template,
        model: parsed.model,
        source,
        path: file,
      });
    }
  }
  return [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function findCommand(commands: CustomCommand[], name: string): CustomCommand | undefined {
  const normalized = name.replace(/^\/+/, "").trim();
  return commands.find((command) => command.name === normalized);
}

/**
 * Expand `$ARGUMENTS`, `$1`..`$9`, and `$@` in a command template. When the
 * template has no placeholders the arguments are appended, which matches the
 * behaviour people expect from reusable prompt templates.
 */
export function expandCommand(command: CustomCommand, args: string): string {
  const trimmed = args.trim();
  const positional = trimmed.length === 0 ? [] : trimmed.split(/\s+/);
  const pattern = /\$ARGUMENTS|\$@|\$([1-9])(?!\d)/g;
  const hasPlaceholder = pattern.test(command.template);
  pattern.lastIndex = 0;

  let text = command.template.replace(
    pattern,
    (match, index: string | undefined) => {
      if (match === "$ARGUMENTS" || match === "$@") return trimmed;
      return positional[Number(index) - 1] ?? "";
    },
  );

  if (!hasPlaceholder && trimmed.length > 0) {
    text = `${text}\n\n${trimmed}`;
  }
  return text.trim();
}
