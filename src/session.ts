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

export interface TurnUsage {
  index: number;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cost?: number;
  durationMs: number;
  createdAt: number;
}

interface TurnRow {
  turn_index: number;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost: number | null;
  duration_ms: number;
  created_at: number;
}

export type CheckpointKind = "auto" | "manual" | "rewind";

/** A pre-image of one file captured before the agent modified it. */
export interface CheckpointFile {
  /** Path relative to the session workspace. */
  path: string;
  existed: boolean;
  sha256?: string;
  mode?: number;
}

export interface CheckpointSummary {
  id: number;
  sessionId: string;
  label: string;
  kind: CheckpointKind;
  createdAt: number;
  messageIndex: number;
  inputTokens: number;
  outputTokens: number;
  fileCount: number;
  partial: boolean;
  gitClean: boolean;
}

export interface CheckpointRecord extends CheckpointSummary {
  messages: ChatMessage[];
  todos: unknown[];
  files: CheckpointFile[];
  gitHead?: string;
}

interface CheckpointRow {
  id: number;
  session_id: string;
  label: string;
  kind: string;
  created_at: number;
  message_index: number;
  input_tokens: number;
  output_tokens: number;
  messages: string;
  todos: string;
  files: string;
  git_head: string | null;
  git_clean: number;
  partial: number;
}

type CheckpointSummaryRow = Omit<CheckpointRow, "messages" | "todos" | "files"> & {
  files: string;
};

function checkpointKind(value: string): CheckpointKind {
  return value === "manual" || value === "rewind" ? value : "auto";
}

function summaryFromRow(row: CheckpointSummaryRow): CheckpointSummary {
  let fileCount = 0;
  try {
    const files = JSON.parse(row.files) as unknown;
    if (Array.isArray(files)) fileCount = files.length;
  } catch {
    fileCount = 0;
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    label: row.label,
    kind: checkpointKind(row.kind),
    createdAt: row.created_at,
    messageIndex: row.message_index,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    fileCount,
    partial: row.partial === 1,
    gitClean: row.git_clean === 1,
  };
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
    create table if not exists turn_usage (
      session_id text not null,
      turn_index integer not null,
      model text not null,
      input_tokens integer not null,
      output_tokens integer not null,
      cost real,
      duration_ms integer not null,
      created_at integer not null,
      primary key (session_id, turn_index)
    );
    create index if not exists turn_usage_session on turn_usage(session_id, turn_index desc);
    create table if not exists checkpoints (
      id integer primary key autoincrement,
      session_id text not null,
      label text not null default '',
      kind text not null default 'auto',
      created_at integer not null,
      message_index integer not null,
      input_tokens integer not null,
      output_tokens integer not null,
      messages text not null default '[]',
      todos text not null default '[]',
      files text not null default '[]',
      git_head text,
      git_clean integer not null default 0,
      partial integer not null default 0
    );
    create index if not exists checkpoints_session on checkpoints(session_id, id desc);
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
    const session = new Session({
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
    session.fillCancelledToolCalls();
    return session;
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

  /**
   * Give every assistant tool call a matching tool result.
   *
   * A cancel can land between the assistant message and its tool results.
   * Providers reject the next request when a call id has no result, so repair
   * the history before sending it and whenever a saved session is loaded.
   */
  fillCancelledToolCalls(): number {
    const answered = new Set<string>();
    for (const message of this.messages) {
      if (message.role === "tool" && message.tool_call_id) {
        answered.add(message.tool_call_id);
      }
    }

    const repaired: ChatMessage[] = [];
    let added = 0;
    for (let index = 0; index < this.messages.length; index++) {
      const message = this.messages[index];
      if (message.role !== "assistant" || !message.tool_calls?.length) {
        repaired.push(message);
        continue;
      }

      repaired.push(message);
      const calls = message.tool_calls;
      const callIds = new Set(calls.map((call) => call.id));
      const seen = new Set<string>();

      let next = index + 1;
      while (next < this.messages.length && this.messages[next].role === "tool") {
        const result = this.messages[next];
        if (result.tool_call_id && callIds.has(result.tool_call_id)) {
          seen.add(result.tool_call_id);
        }
        repaired.push(result);
        next++;
      }

      for (const call of calls) {
        if (seen.has(call.id) || answered.has(call.id)) continue;
        repaired.push({
          role: "tool",
          content: "Error: cancelled before the tool finished.",
          tool_call_id: call.id,
        });
        answered.add(call.id);
        seen.add(call.id);
        added++;
      }
      index = next - 1;
    }

    if (added > 0) {
      this.messages = repaired;
      this.save();
    }
    return added;
  }

  recordTurn(turn: {
    model: string;
    inputTokens: number;
    outputTokens: number;
    cost?: number;
    durationMs: number;
  }): TurnUsage {
    const row = db()
      .prepare(
        "select coalesce(max(turn_index), 0) as value from turn_usage where session_id = ?",
      )
      .get(this.id) as { value?: number } | undefined;
    const index = (row?.value ?? 0) + 1;
    const createdAt = Date.now();
    db()
      .prepare(
        `insert into turn_usage
          (session_id, turn_index, model, input_tokens, output_tokens, cost, duration_ms, created_at)
         values (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.id,
        index,
        turn.model,
        Math.max(0, Math.floor(turn.inputTokens)),
        Math.max(0, Math.floor(turn.outputTokens)),
        turn.cost ?? null,
        Math.max(0, Math.floor(turn.durationMs)),
        createdAt,
      );
    return {
      index,
      model: turn.model,
      inputTokens: turn.inputTokens,
      outputTokens: turn.outputTokens,
      cost: turn.cost,
      durationMs: turn.durationMs,
      createdAt,
    };
  }

  recentTurns(limit = 20): TurnUsage[] {
    const count = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = db()
      .prepare(
        "select turn_index, model, input_tokens, output_tokens, cost, duration_ms, created_at from turn_usage where session_id = ? order by turn_index desc limit ?",
      )
      .all(this.id, count) as TurnRow[];
    return rows.map((row) => ({
      index: row.turn_index,
      model: row.model,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cost: row.cost ?? undefined,
      durationMs: row.duration_ms,
      createdAt: row.created_at,
    }));
  }

  createCheckpoint(init: {
    label?: string;
    kind: CheckpointKind;
    todos?: unknown[];
    files?: CheckpointFile[];
    gitHead?: string;
    gitClean?: boolean;
    partial?: boolean;
  }): CheckpointRecord {
    const createdAt = Date.now();
    const messages = this.messages;
    const todos = init.todos ?? [];
    const files = init.files ?? [];
    const partial = init.partial ?? false;
    const gitClean = init.gitClean ?? false;
    const result = db()
      .prepare(
        `insert into checkpoints
          (session_id, label, kind, created_at, message_index, input_tokens, output_tokens,
           messages, todos, files, git_head, git_clean, partial)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.id,
        init.label ?? "",
        init.kind,
        createdAt,
        messages.length,
        this.inputTokens,
        this.outputTokens,
        JSON.stringify(messages),
        JSON.stringify(todos),
        JSON.stringify(files),
        init.gitHead ?? null,
        gitClean ? 1 : 0,
        partial ? 1 : 0,
      );
    return {
      id: Number(result.lastInsertRowid),
      sessionId: this.id,
      label: init.label ?? "",
      kind: init.kind,
      createdAt,
      messageIndex: messages.length,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      fileCount: files.length,
      partial,
      gitClean,
      messages,
      todos,
      files,
      gitHead: init.gitHead,
    };
  }

  /** All checkpoints at or after an id, oldest first. */
  checkpointsSince(id: number): CheckpointSummary[] {
    const rows = db()
      .prepare(
        "select id, session_id, label, kind, created_at, message_index, input_tokens, output_tokens, files, git_head, git_clean, partial from checkpoints where session_id = ? and id >= ? order by id asc",
      )
      .all(this.id, id) as CheckpointSummaryRow[];
    return rows.map(summaryFromRow);
  }

  listCheckpoints(limit = 20): CheckpointSummary[] {
    const count = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = db()
      .prepare(
        "select id, session_id, label, kind, created_at, message_index, input_tokens, output_tokens, files, git_head, git_clean, partial from checkpoints where session_id = ? order by id desc limit ?",
      )
      .all(this.id, count) as CheckpointSummaryRow[];
    return rows.map(summaryFromRow);
  }

  getCheckpoint(id: number): CheckpointRecord | undefined {
    const row = db()
      .prepare("select * from checkpoints where id = ? and session_id = ?")
      .get(id, this.id) as CheckpointRow | undefined;
    if (!row) return undefined;
    const parse = <T>(value: string, fallback: T): T => {
      try {
        return JSON.parse(value) as T;
      } catch {
        return fallback;
      }
    };
    const files = parse<CheckpointFile[]>(row.files, []);
    return {
      ...summaryFromRow(row),
      messages: parse<ChatMessage[]>(row.messages, []),
      todos: parse<unknown[]>(row.todos, []),
      files: Array.isArray(files) ? files : [],
      gitHead: row.git_head ?? undefined,
    };
  }

  updateCheckpointFiles(
    id: number,
    files: CheckpointFile[],
    partial: boolean,
  ): void {
    db()
      .prepare(
        "update checkpoints set files = ?, partial = ? where id = ? and session_id = ?",
      )
      .run(JSON.stringify(files), partial ? 1 : 0, id, this.id);
  }

  deleteTurnsAfter(createdAt: number): void {
    db()
      .prepare("delete from turn_usage where session_id = ? and created_at > ?")
      .run(this.id, createdAt);
  }

  deleteCheckpointsAfter(id: number, keepId?: number): void {
    if (keepId === undefined) {
      db()
        .prepare("delete from checkpoints where session_id = ? and id > ?")
        .run(this.id, id);
      return;
    }
    db()
      .prepare(
        "delete from checkpoints where session_id = ? and id > ? and id != ?",
      )
      .run(this.id, id, keepId);
  }

  restoreState(messages: ChatMessage[], inputTokens: number, outputTokens: number): void {
    this.messages = messages;
    this.inputTokens = inputTokens;
    this.outputTokens = outputTokens;
    this.save();
  }

  reset(): void {
    this.messages = [];
    this.inputTokens = 0;
    this.outputTokens = 0;
    db().prepare("delete from turn_usage where session_id = ?").run(this.id);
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
