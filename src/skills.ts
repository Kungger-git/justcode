import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { configDir } from "./config.ts";
import type { Config } from "./config.ts";
import type { Tool } from "./tools/types.ts";
import { stringArg } from "./tools/types.ts";

export interface Skill {
  name: string;
  description: string;
  body: string;
  path: string;
  source: "global" | "project" | "configured";
  model?: string;
  allowedTools?: string[];
}

interface ParsedFrontmatter {
  fields: Record<string, string>;
  body: string;
}

function parseFrontmatter(text: string): ParsedFrontmatter {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { fields: {}, body: normalized.trim() };
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) return { fields: {}, body: normalized.trim() };
  const header = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, "");
  const fields: Record<string, string> = {};
  for (const raw of header.split("\n")) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(raw.trim());
    if (!match) continue;
    fields[match[1].toLowerCase()] = match[2].trim().replace(/^["']|["']$/g, "");
  }
  return { fields, body: body.trim() };
}

function skillFiles(root: string): string[] {
  const files: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const directory = stack.pop() as string;
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".") continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name === "SKILL.md") {
        files.push(full);
      }
    }
  }
  files.sort();
  return files;
}

function directories(cwd: string, config: Config): Array<{ dir: string; source: Skill["source"] }> {
  const list: Array<{ dir: string; source: Skill["source"] }> = [
    { dir: path.join(configDir(), "skills"), source: "global" },
    { dir: path.join(cwd, ".justcode", "skills"), source: "project" },
  ];
  for (const directory of config.skillsDirs) {
    list.push({
      dir: path.isAbsolute(directory) ? directory : path.join(cwd, directory),
      source: "configured",
    });
  }
  return list;
}

/** Discover SKILL.md files. Project skills win over global ones by name. */
export class SkillRegistry {
  private skills = new Map<string, Skill>();
  private cwd: string;

  constructor(cwd: string, config: Config) {
    this.cwd = cwd;
    this.reload(config);
  }

  reload(config: Config): void {
    this.skills.clear();
    for (const { dir, source } of directories(this.cwd, config)) {
      try {
        if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      for (const file of skillFiles(dir)) {
        const parsed = parseFrontmatter(readFileSync(file, "utf8"));
        const fallbackName = path.basename(path.dirname(file));
        const name = (parsed.fields.name || fallbackName).trim();
        if (!name) continue;
        const description = (parsed.fields.description || "").trim();
        const allowed = parsed.fields["allowed-tools"] || parsed.fields.allowed_tools;
        this.skills.set(name, {
          name,
          description,
          body: parsed.body,
          path: file,
          source,
          model: parsed.fields.model || undefined,
          allowedTools: allowed
            ? allowed
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean)
            : undefined,
        });
      }
    }
  }

  list(): Skill[] {
    return [...this.skills.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): Skill | undefined {
    return this.skills.get(name.replace(/^\/+/, "").trim());
  }

  /** Compact index for the system prompt: names and descriptions only. */
  promptIndex(): string {
    const skills = this.list();
    if (skills.length === 0) return "";
    return [
      "## Skills",
      "Call the skill tool with a name to load full instructions before doing that kind of work.",
      ...skills.map((skill) => `- ${skill.name}: ${skill.description || "(no description)"}`),
    ].join("\n");
  }
}

export const skillTool: Tool = {
  name: "skill",
  description:
    "Load the full instructions for a named skill. Use the skill index in the system prompt to pick one.",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "Skill name from the skill index" },
    },
    required: ["name"],
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.name ?? "");
  },
  async execute(args, ctx) {
    const name = stringArg(args, "name");
    const skill = ctx.services?.skills?.get(name);
    if (!skill) {
      const available = ctx.services?.skills?.list().map((item) => item.name).join(", ") ?? "";
      throw new Error(
        `Unknown skill "${name}".${available ? ` Available skills: ${available}.` : " No skills are installed."}`,
      );
    }
    return [
      `# Skill: ${skill.name}`,
      skill.description ? `_${skill.description}_` : "",
      skill.allowedTools?.length
        ? `Allowed tools for this skill: ${skill.allowedTools.join(", ")}`
        : "",
      "",
      skill.body,
    ]
      .filter((line, index, all) => line !== "" || all[index - 1] !== "")
      .join("\n");
  },
};
