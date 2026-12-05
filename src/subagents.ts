import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { configDir } from "./config.ts";
import type { Config } from "./config.ts";

/** A read-only child agent defined by a Markdown file. */
export interface SubagentDefinition {
  /** Stable name used by the `task` tool. */
  name: string;
  description: string;
  /** Extra system-prompt instructions from the Markdown body. */
  instructions: string;
  /** Optional model override. */
  model?: string;
  /** Read-only tools the child may use. Empty means the default set. */
  tools: string[];
  /** Maximum number of this agent's instances running at once. */
  concurrency?: number;
  maxIterations: number;
  source: "global" | "project" | "config";
  path: string;
}

interface ParsedAgent {
  name?: string;
  description: string;
  model?: string;
  tools?: string[];
  concurrency?: number;
  maxIterations?: number;
  instructions: string;
}

function splitCsv(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseAgentFile(text: string): ParsedAgent {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { description: "", instructions: normalized.trim() };
  }
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) {
    return { description: "", instructions: normalized.trim() };
  }
  const header = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, "").trim();
  const parsed: ParsedAgent = { description: "", instructions: body };
  for (const raw of header.split("\n")) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(raw.trim());
    if (!match) continue;
    const key = match[1].toLowerCase().replace(/-/g, "_");
    const value = match[2].trim().replace(/^["']|["']$/g, "");
    if (key === "name") parsed.name = value || undefined;
    else if (key === "description") parsed.description = value;
    else if (key === "model") parsed.model = value || undefined;
    else if (key === "tools") parsed.tools = splitCsv(value);
    else if (key === "concurrency") {
      const number = Number.parseInt(value, 10);
      if (Number.isFinite(number) && number > 0) parsed.concurrency = number;
    } else if (key === "max_iterations" || key === "maxiterations") {
      const number = Number.parseInt(value, 10);
      if (Number.isFinite(number) && number > 0) parsed.maxIterations = number;
    }
  }
  return parsed;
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
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) files.push(full);
    }
  }
  files.sort();
  return files;
}

function normalizeName(value: string): string {
  return value
    .trim()
    .replace(/\.md$/i, "")
    .replace(/[^A-Za-z0-9_/-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function agentDirs(cwd: string, config: Config): Array<{
  dir: string;
  source: SubagentDefinition["source"];
}> {
  const dirs: Array<{ dir: string; source: SubagentDefinition["source"] }> = [
    { dir: path.join(configDir(), "agents"), source: "global" },
    { dir: path.join(cwd, ".justcode", "agents"), source: "project" },
  ];
  for (const entry of config.agents.dirs) {
    dirs.push({ dir: path.resolve(cwd, entry), source: "config" });
  }
  return dirs;
}

/**
 * Discover custom agents. Project agents override global agents with the same
 * name, and explicit `agents.dirs` entries are applied last.
 */
export function discoverAgents(cwd: string, config: Config): SubagentDefinition[] {
  const agents = new Map<string, SubagentDefinition>();
  for (const { dir, source } of agentDirs(cwd, config)) {
    try {
      if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    for (const file of markdownFiles(dir)) {
      let parsed: ParsedAgent;
      try {
        parsed = parseAgentFile(readFileSync(file, "utf8"));
      } catch {
        continue;
      }
      const relative = path.relative(dir, file).replace(/\\/g, "/").replace(/\.md$/i, "");
      const name = normalizeName(parsed.name || relative);
      if (!name) continue;
      agents.set(name, {
        name,
        description: parsed.description,
        instructions: parsed.instructions,
        model: parsed.model,
        tools: parsed.tools ?? [],
        concurrency: parsed.concurrency,
        maxIterations: Math.min(100, Math.max(1, parsed.maxIterations ?? 20)),
        source,
        path: file,
      });
    }
  }
  return [...agents.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function findAgent(
  agents: SubagentDefinition[],
  name: string,
): SubagentDefinition | undefined {
  const normalized = normalizeName(name);
  return agents.find((agent) => agent.name === normalized);
}

export interface AgentSummary {
  name: string;
  description: string;
  model?: string;
  tools: string[];
  concurrency: number;
  source: string;
}

/** A small FIFO semaphore with AbortSignal-aware waiting. */
export class ConcurrencyLimiter {
  private active = 0;
  readonly max: number;
  private readonly waiters: Array<{
    resolve: () => void;
    reject: (error: Error) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }> = [];

  constructor(max: number) {
    this.max = Math.max(1, Math.floor(max));
  }

  get running(): number {
    return this.active;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.active < this.max) {
      this.active += 1;
      return () => this.release();
    }
    if (signal?.aborted) {
      throw new DOMException("Subagent aborted", "AbortError");
    }
    return await new Promise<() => void>((resolve, reject) => {
      const waiter = {
        resolve: () => {
          this.active += 1;
          cleanup();
          resolve(() => this.release());
        },
        reject,
        signal,
        onAbort: undefined as (() => void) | undefined,
      };
      const cleanup = () => {
        if (waiter.onAbort) signal?.removeEventListener("abort", waiter.onAbort);
        const index = this.waiters.indexOf(waiter);
        if (index !== -1) this.waiters.splice(index, 1);
      };
      waiter.onAbort = () => {
        cleanup();
        reject(new DOMException("Subagent aborted", "AbortError"));
      };
      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next.resolve();
  }
}

export function summarizeAgent(
  agent: SubagentDefinition,
  defaultConcurrency: number,
): AgentSummary {
  return {
    name: agent.name,
    description: agent.description,
    model: agent.model,
    tools: [...agent.tools],
    concurrency: agent.concurrency ?? defaultConcurrency,
    source: agent.source,
  };
}
