import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { LspConfig, LspServerConfig } from "../config.ts";
import { LspClient } from "./client.ts";
import type { Diagnostic } from "./client.ts";

interface ServerPreset extends LspServerConfig {
  name: string;
}

const PRESETS: ServerPreset[] = [
  {
    name: "typescript",
    command: "typescript-language-server",
    args: ["--stdio"],
    extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"],
    languageId: "typescript",
  },
  {
    name: "python",
    command: "pyright-langserver",
    args: ["--stdio"],
    extensions: [".py", ".pyi"],
    languageId: "python",
  },
  {
    name: "rust",
    command: "rust-analyzer",
    extensions: [".rs"],
    languageId: "rust",
  },
  {
    name: "go",
    command: "gopls",
    extensions: [".go"],
    languageId: "go",
  },
  {
    name: "clangd",
    command: "clangd",
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh"],
    languageId: "cpp",
  },
  {
    name: "lua",
    command: "lua-language-server",
    extensions: [".lua"],
    languageId: "lua",
  },
];

const LANGUAGE_IDS: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
  ".py": "python",
  ".pyi": "python",
  ".rs": "rust",
  ".go": "go",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".lua": "lua",
};

interface WaitState {
  resolve: (diagnostics: Diagnostic[]) => void;
}

interface OpenDocument {
  version: number;
  languageId: string;
}

interface ServerSession {
  client: LspClient;
  initialized: boolean;
  root: string;
  opened: Map<string, OpenDocument>;
}

const SEVERITY: Record<number, string> = {
  1: "error",
  2: "warning",
  3: "info",
  4: "hint",
};

function which(command: string, env: NodeJS.ProcessEnv): string | undefined {
  if (path.isAbsolute(command) || command.includes(path.sep)) {
    return existsSync(command) ? command : undefined;
  }
  const directories = (env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .filter(Boolean);
  for (const directory of directories) {
    const candidate = path.join(directory, command);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function isRelativeInside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * Lazily starts language servers after edits and returns their diagnostics as
 * advisory context for the model. Servers are only started when a file of the
 * matching type is edited and the server binary is installed.
 */
export class LspManager {
  private readonly config: LspConfig;
  private readonly servers: ServerPreset[];
  private readonly sessions = new Map<string, ServerSession>();
  private readonly waits = new Map<string, WaitState>();
  private disposed = false;

  constructor(config: LspConfig, env: NodeJS.ProcessEnv = process.env) {
    this.config = config;
    const merged = new Map<string, ServerPreset>();
    for (const preset of PRESETS) merged.set(preset.name, preset);
    for (const [name, server] of Object.entries(config.servers)) {
      const extensions = (server.extensions ?? [])
        .map((extension) => (extension.startsWith(".") ? extension : `.${extension}`))
        .filter(Boolean);
      merged.set(name, { ...server, name, extensions });
    }
    this.servers = [...merged.values()].filter((server) => (server.extensions ?? []).length > 0);
    this.env = env;
  }

  private readonly env: NodeJS.ProcessEnv;

  get enabled(): boolean {
    return this.config.enabled && !this.disposed;
  }

  private serverFor(file: string): ServerPreset | undefined {
    const extension = path.extname(file).toLowerCase();
    if (!extension) return undefined;
    return this.servers.find((server) => (server.extensions ?? []).includes(extension));
  }

  private async session(server: ServerPreset, cwd: string): Promise<ServerSession | undefined> {
    const existing = this.sessions.get(server.name);
    if (existing) {
      if (!existing.initialized) {
        await existing.client.initialize(existing.root, this.config.timeoutMs);
        existing.initialized = true;
      }
      return existing;
    }
    const binary = which(server.command, this.env);
    if (!binary) return undefined;
    const client = new LspClient({
      command: binary,
      args: server.args ?? [],
      cwd,
    });
    client.onDiagnostics((uri, diagnostics) => {
      const waiter = this.waits.get(`${server.name}::${uri}`);
      if (waiter) {
        this.waits.delete(`${server.name}::${uri}`);
        waiter.resolve(diagnostics);
      }
    });
    const session: ServerSession = {
      client,
      initialized: false,
      root: cwd,
      opened: new Map(),
    };
    this.sessions.set(server.name, session);
    try {
      await client.initialize(cwd, this.config.timeoutMs);
      session.initialized = true;
      return session;
    } catch {
      this.sessions.delete(server.name);
      client.dispose();
      return undefined;
    }
  }

  /** Diagnostics for edited files, or undefined when there is nothing useful. */
  async diagnostics(
    files: string[],
    cwd: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (!this.enabled || files.length === 0) return undefined;
    const sections: string[] = [];
    for (const entry of files) {
      if (signal?.aborted) return sections.join("\n\n") || undefined;
      const absolute = path.isAbsolute(entry) ? entry : path.resolve(cwd, entry);
      if (!isRelativeInside(cwd, absolute)) continue;
      const server = this.serverFor(absolute);
      if (!server) continue;
      let text: string;
      try {
        text = readFileSync(absolute, "utf8");
      } catch {
        continue;
      }
      const uri = pathToFileURL(absolute).toString();
      const session = await this.session(server, cwd);
      if (!session) continue;
      const extension = path.extname(absolute).toLowerCase();
      const languageId = LANGUAGE_IDS[extension] ?? server.languageId ?? extension.slice(1);

      const diagnostics = await this.collect(
        server.name,
        uri,
        session,
        languageId,
        text,
        signal,
      );
      const rendered = renderDiagnostics(absolute, cwd, diagnostics);
      if (rendered) sections.push(rendered);
    }
    if (sections.length === 0) return undefined;
    return `LSP diagnostics:\n${sections.join("\n")}`;
  }

  private async collect(
    serverName: string,
    uri: string,
    session: ServerSession,
    languageId: string,
    text: string,
    signal?: AbortSignal,
  ): Promise<Diagnostic[]> {
    const key = `${serverName}::${uri}`;
    const promise = new Promise<Diagnostic[]>((resolve) => {
      this.waits.set(key, { resolve });
    });
    const open = session.opened.get(uri);
    try {
      if (open) {
        open.version += 1;
        session.client.notify("textDocument/didChange", {
          textDocument: { uri, version: open.version },
          contentChanges: [{ text }],
        });
      } else {
        session.opened.set(uri, { version: 1, languageId });
        session.client.notify("textDocument/didOpen", {
          textDocument: { uri, languageId, version: 1, text },
        });
      }
    } catch {
      this.waits.delete(key);
      return [];
    }
    const timer = new Promise<Diagnostic[]>((resolve) => {
      const handle = setTimeout(() => resolve([]), this.config.timeoutMs);
      handle.unref?.();
    });
    const aborted = new Promise<Diagnostic[]>((resolve) => {
      if (!signal) return;
      if (signal.aborted) {
        resolve([]);
        return;
      }
      signal.addEventListener("abort", () => resolve([]), { once: true });
    });
    try {
      return await Promise.race([promise, timer, aborted]);
    } finally {
      this.waits.delete(key);
    }
  }

  close(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const session of this.sessions.values()) session.client.dispose();
    this.sessions.clear();
    this.waits.clear();
  }
}

function renderDiagnostics(absolute: string, cwd: string, diagnostics: Diagnostic[]): string {
  const relevant = diagnostics
    .filter((diagnostic) => diagnostic.severity === 1 || diagnostic.severity === 2)
    .slice(0, 20);
  if (relevant.length === 0) return "";
  const relative = path.relative(cwd, absolute) || absolute;
  const lines = relevant.map((diagnostic) => {
    const start = diagnostic.range?.start;
    const line = (start?.line ?? 0) + 1;
    const column = (start?.character ?? 0) + 1;
    const severity = SEVERITY[diagnostic.severity ?? 1] ?? "error";
    const source = diagnostic.source ? ` [${diagnostic.source}]` : "";
    const code =
      diagnostic.code !== undefined && diagnostic.code !== null ? ` (${diagnostic.code})` : "";
    return `  ${relative}:${line}:${column} ${severity}${source}${code}: ${diagnostic.message ?? ""}`;
  });
  return lines.join("\n");
}
