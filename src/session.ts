import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dataDir, sessionsDbPath } from "./config.ts";
import type { Config } from "./config.ts";
import { compactionPrompt } from "./prompt.ts";
import type { Provider } from "./provider.ts";
import type { ChatMessage, Usage } from "./types.ts";

interface Row {
  id: string;
  title: string;
  cwd: string;
  model: string;
  created_at: number;
  updated_at: number;
  messages: string;
  input_tokens: number;
  output_tokens: number;
}

let database: DatabaseSync | undefined;

function db(): DatabaseSync {
  if (database) return database;
  mkdirSync(dataDir(), { recursive: true });
  const instance = new DatabaseSync(sessionsDbPath());
  instance.exec(`
    create table if not exists sessions (
      id text primary key,
      title text not null default '',
      cwd text not null,
      model text not null,
      created_at integer not null,
      updated_at integer not null,
      messages text not null,
      input_tokens integer not null default 0,
      output_tokens integer not null default 0
    );
    create index if not exists sessions_updated on sessions(updated_at desc);
  `);
  database = instance;
  return instance;
}

function newId(): string {
  return `ses_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function estimateTokens(messages: ChatMessage[]): number {
  let characters = 0;
  for (const message of messages) {
    characters += message.content?.length ?? 0;
    if (message.tool_calls) characters += JSON.stringify(message.tool_calls).length;
    if (message.tool_call_id) characters += message.tool_call_id.length;
    characters += 8;
  }
  return Math.ceil(characters / 3.5);
}

function transcriptLine(message: ChatMessage): string {
  if (message.role === "tool") {
    const text = (message.content ?? "").slice(0, 2000);
    return `[tool result]\n${text}`;
  }
  if (message.role === "assistant") {
    const calls = message.tool_calls?.length
      ? `\n[tool calls: ${message.tool_calls.map((call) => `${call.function.name}(${call.function.arguments.slice(0, 500)})`).join(", ")}]`
      : "";
    return `assistant: ${(message.content ?? "").slice(0, 4000)}${calls}`;
  }
  return `${message.role}: ${(message.content ?? "").slice(0, 4000)}`;
}

export class Session {
  id: string;
  title: string;
  cwd: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  inputTokens: number;
  outputTokens: number;

  constructor(init: {
    id?: string;
    title?: string;
    cwd: string;
    model: string;
    messages?: ChatMessage[];
    createdAt?: number;
    updatedAt?: number;
    inputTokens?: number;
    outputTokens?: number;
  }) {
    this.id = init.id ?? newId();
    this.title = init.title ?? "";
    this.cwd = init.cwd;
    this.model = init.model;
    this.messages = init.messages ?? [];
    this.createdAt = init.createdAt ?? Date.now();
    this.updatedAt = init.updatedAt ?? this.createdAt;
    this.inputTokens = init.inputTokens ?? 0;
    this.outputTokens = init.outputTokens ?? 0;
  }

  static create(cwd: string, model: string): Session {
    const session = new Session({ cwd, model });
    session.save();
    return session;
  }

  static load(id: string): Session {
    const row = db().prepare("select * from sessions where id = ?").get(id) as Row | undefined;
    if (!row) throw new Error(`Session not found: ${id}`);
    return Session.fromRow(row);
  }

  static latest(cwd: string): Session | undefined {
    const row = db()
      .prepare("select * from sessions where cwd = ? order by updated_at desc limit 1")
      .get(cwd) as Row | undefined;
    return row ? Session.fromRow(row) : undefined;
  }

  static list(limit = 20): Array<Pick<Row, "id" | "title" | "cwd" | "updated_at" | "model">> {
    return db()
      .prepare("select id, title, cwd, updated_at, model from sessions order by updated_at desc limit ?")
      .all(limit) as Array<Pick<Row, "id" | "title" | "cwd" | "updated_at" | "model">>;
  }

  private static fromRow(row: Row): Session {
    let messages: ChatMessage[] = [];
    try {
      messages = JSON.parse(row.messages) as ChatMessage[];
    } catch {
      messages = [];
    }
    return new Session({
      id: row.id,
      title: row.title,
      cwd: row.cwd,
      model: row.model,
      messages,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
    });
  }

  save(): void {
    this.updatedAt = Date.now();
    db()
      .prepare(
        `insert into sessions (id, title, cwd, model, created_at, updated_at, messages, input_tokens, output_tokens)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set
           title = excluded.title,
           cwd = excluded.cwd,
           model = excluded.model,
           updated_at = excluded.updated_at,
           messages = excluded.messages,
           input_tokens = excluded.input_tokens,
           output_tokens = excluded.output_tokens`,
      )
      .run(
        this.id,
        this.title,
        this.cwd,
        this.model,
        this.createdAt,
        this.updatedAt,
        JSON.stringify(this.messages),
        this.inputTokens,
        this.outputTokens,
      );
  }

  addMessage(message: ChatMessage): void {
    this.messages.push(message);
    if (message.role === "user" && this.title === "") {
      this.title = (message.content ?? "").trim().replace(/\s+/g, " ").slice(0, 70);
    }
    this.save();
  }

  addUsage(usage: Usage | undefined): void {
    if (!usage) return;
    this.inputTokens += usage.prompt_tokens ?? 0;
    this.outputTokens += usage.completion_tokens ?? 0;
  }

  reset(): void {
    this.messages = [];
    this.inputTokens = 0;
    this.outputTokens = 0;
    this.save();
  }

  estimatedTokens(): number {
    return estimateTokens(this.messages);
  }

  shouldCompact(config: Config): boolean {
    if (this.messages.length < 8) return false;
    const budget = config.contextWindow * config.compactAt - config.maxTokens;
    return this.estimatedTokens() > budget;
  }

  async compact(provider: Provider, config: Config, signal?: AbortSignal): Promise<boolean> {
    const keepRecent = 8;
    if (this.messages.length <= keepRecent + 2) return false;

    let split = this.messages.length - keepRecent;
    while (split < this.messages.length && this.messages[split].role === "tool") split++;
    if (split <= 0) return false;

    const older = this.messages.slice(0, split);
    const recent = this.messages.slice(split);
    const transcript = older.map(transcriptLine).join("\n\n");
    if (transcript.trim().length === 0) return false;

    let summary = "";
    try {
      summary = await provider.complete(
        [{ role: "user", content: compactionPrompt(transcript) }],
        { signal, maxTokens: Math.min(config.maxTokens, 2000) },
      );
    } catch {
      summary = "";
    }

    if (summary.trim().length === 0) {
      this.messages = [
        { role: "user", content: "[Earlier conversation was dropped to save context. Continue from the recent messages.]" },
        ...recent,
      ];
    } else {
      this.messages = [
        { role: "user", content: `[Summary of the earlier conversation]\n${summary.trim()}` },
        ...recent,
      ];
    }
    this.save();
    return true;
  }
}

export function closeSessions(): void {
  database?.close();
  database = undefined;
}
