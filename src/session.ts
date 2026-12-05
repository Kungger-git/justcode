import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dataDir, sessionsDbPath } from "./config.ts";
import type { BudgetManager } from "./budget.ts";
import type { Config } from "./config.ts";
import type { GoalState } from "./goal.ts";
import { compactionPrompt } from "./prompt.ts";
import type { Provider } from "./provider.ts";
import type { ChatMessage, Usage } from "./types.ts";
import type { TodoItem } from "./tools/todo.ts";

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
  cache_read_tokens: number;
  cache_write_tokens: number;
  todos: string;
  goal: string | null;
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
  /** Tree id in the private shadow repository, when a snapshot completed. */
  shadowTree?: string;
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
  shadow_tree: string | null;
}

type CheckpointSummaryRow = Omit<CheckpointRow, "messages" | "todos" | "files"> & {
  files: string;
};

function checkpointKind(value: string): CheckpointKind {
  return value === "manual" || value === "rewind" ? value : "auto";
}

function parseGoal(value: string | null | undefined): GoalState | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const goal = parsed as GoalState;
    if (typeof goal.objective !== "string" || typeof goal.status !== "string") return undefined;
    return goal;
  } catch {
    return undefined;
  }
}

function parseTodos(value: string | null | undefined): TodoItem[] {
  try {
    const parsed = JSON.parse(value ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((raw) => {
      if (!raw || typeof raw !== "object") return [];
      const item = raw as Partial<TodoItem>;
      if (typeof item.text !== "string") return [];
      const id = typeof item.id === "number" && item.id > 0 ? item.id : 1;
      const status =
        item.status === "done" || item.status === "in_progress" ? item.status : "pending";
      return [{ id, text: item.text, status }] as TodoItem[];
    });
  } catch {
    return [];
  }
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
  // WAL keeps reads fast while a turn is appending messages.
  instance.exec(`
    pragma journal_mode = wal;
    pragma synchronous = normal;
    pragma temp_store = memory;
  `);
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
      output_tokens integer not null default 0,
      cache_read_tokens integer not null default 0,
      cache_write_tokens integer not null default 0,
      todos text not null default '[]'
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
      partial integer not null default 0,
      shadow_tree text
    );
    create index if not exists checkpoints_session on checkpoints(session_id, id desc);
    create table if not exists session_messages (
      session_id text not null,
      seq integer not null,
      message text not null,
      primary key (session_id, seq)
    );
  `);
  ensureColumn(instance, "sessions", "cache_read_tokens", "integer not null default 0");
  ensureColumn(instance, "sessions", "cache_write_tokens", "integer not null default 0");
  ensureColumn(instance, "sessions", "todos", "text not null default '[]'");
  ensureColumn(instance, "sessions", "goal", "text");
  ensureColumn(instance, "checkpoints", "shadow_tree", "text");
  database = instance;
  return instance;
}

/** Add columns introduced after the first release without losing old rows. */
function ensureColumn(
  instance: DatabaseSync,
  table: string,
  column: string,
  definition: string,
): void {
  const columns = instance.prepare(`pragma table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (columns.some((entry) => entry.name === column)) return;
  instance.exec(`alter table ${table} add column ${column} ${definition}`);
}

type Statement = ReturnType<DatabaseSync["prepare"]>;

const statements = new Map<string, Statement>();

/** Reuse prepared statements instead of recompiling every query. */
function statement(sql: string): Statement {
  let prepared = statements.get(sql);
  if (!prepared) {
    prepared = db().prepare(sql);
    statements.set(sql, prepared);
  }
  return prepared;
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
  /** Prompt tokens served from a provider cache over the session total. */
  cacheReadTokens = 0;
  /** Prompt tokens written to a provider cache over the session total. */
  cacheWriteTokens = 0;
  /** Task list shown by the todo tool, persisted with the session. */
  todos: TodoItem[] = [];
  /** Active or last `/goal` run, persisted with the session. */
  goal?: GoalState;
  /** Prompt tokens reported by the provider for the most recent request. */
  lastPromptTokens = 0;
  /** Prompt tokens served from a provider cache on the most recent request. */
  lastCacheReadTokens = 0;
  /** Ephemeral sessions (subagents) are never written to the database. */
  persist = true;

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
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    todos?: TodoItem[];
    goal?: GoalState;
    persist?: boolean;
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
    this.cacheReadTokens = init.cacheReadTokens ?? 0;
    this.cacheWriteTokens = init.cacheWriteTokens ?? 0;
    this.todos = init.todos ?? [];
    this.goal = init.goal;
    this.persist = init.persist ?? true;
  }

  static create(cwd: string, model: string): Session {
    const session = new Session({ cwd, model });
    session.save();
    return session;
  }

  static load(id: string): Session {
    const row = statement("select * from sessions where id = ?").get(id) as Row | undefined;
    if (!row) throw new Error(`Session not found: ${id}`);
    return Session.fromRow(row);
  }

  /**
   * Copy a saved session into a new one so the original stays untouched.
   * The fork keeps the full message history but gets a fresh id and title.
   */
  static fork(id: string): Session {
    const source = Session.load(id);
    const fork = new Session({
      title: source.title ? `${source.title} (fork)` : "Fork",
      cwd: source.cwd,
      model: source.model,
      messages: source.messages.map((message) => structuredClone(message)),
      inputTokens: source.inputTokens,
      outputTokens: source.outputTokens,
      cacheReadTokens: source.cacheReadTokens,
      cacheWriteTokens: source.cacheWriteTokens,
      todos: source.todos.map((todo) => ({ ...todo })),
    });
    fork.save();
    return fork;
  }

  static latest(cwd: string): Session | undefined {
    const row = statement("select * from sessions where cwd = ? order by updated_at desc limit 1")
      .get(cwd) as Row | undefined;
    return row ? Session.fromRow(row) : undefined;
  }

  static list(limit = 20): Array<Pick<Row, "id" | "title" | "cwd" | "updated_at" | "model">> {
    return statement("select id, title, cwd, updated_at, model from sessions order by updated_at desc limit ?")
      .all(limit) as Array<Pick<Row, "id" | "title" | "cwd" | "updated_at" | "model">>;
  }

  /** Rename a saved session without loading it into memory. */
  static rename(id: string, title: string): void {
    const cleaned = title.trim().slice(0, 200);
    const result = statement(
      "update sessions set title = ?, updated_at = ? where id = ?",
    ).run(cleaned, Date.now(), id);
    if (Number(result.changes) === 0) throw new Error(`Session not found: ${id}`);
  }

  /** Delete a session and every row that belongs to it. */
  static delete(id: string): boolean {
    const exists = statement("select 1 as found from sessions where id = ?").get(id);
    if (!exists) return false;
    db().exec("begin");
    try {
      statement("delete from session_messages where session_id = ?").run(id);
      statement("delete from turn_usage where session_id = ?").run(id);
      statement("delete from checkpoints where session_id = ?").run(id);
      statement("delete from sessions where id = ?").run(id);
      db().exec("commit");
    } catch (error) {
      db().exec("rollback");
      throw error;
    }
    return true;
  }

  /** Export a saved session as Markdown. */
  static exportMarkdown(id: string): string {
    return Session.load(id).markdown();
  }

  /** Render this session as a portable Markdown transcript. */
  markdown(): string {
    const lines: string[] = [];
    lines.push(`# ${this.title.trim() || "Untitled session"}`);
    lines.push("");
    lines.push(`- Session: \`${this.id}\``);
    lines.push(`- Model: \`${this.model}\``);
    lines.push(`- Workspace: \`${this.cwd}\``);
    lines.push(`- Created: ${new Date(this.createdAt).toISOString()}`);
    lines.push(`- Updated: ${new Date(this.updatedAt).toISOString()}`);
    lines.push("");
    for (const message of this.messages) {
      if (message.role === "user") {
        lines.push("## User", "", message.content?.trim() || "_(empty)_", "");
      } else if (message.role === "assistant") {
        lines.push("## Assistant", "");
        if (message.reasoning?.trim()) {
          lines.push("<details><summary>Reasoning</summary>", "", message.reasoning.trim(), "", "</details>", "");
        }
        lines.push(message.content?.trim() || "_(no text)_", "");
        for (const call of message.tool_calls ?? []) {
          lines.push(`### Tool call: ${call.function.name}`, "", "```json");
          let args = call.function.arguments.trim();
          try {
            args = JSON.stringify(JSON.parse(args), null, 2);
          } catch {
            // Keep malformed arguments verbatim.
          }
          lines.push(args || "{}", "```", "");
        }
      } else if (message.role === "tool") {
        lines.push(`### Tool result${message.tool_call_id ? `: \`${message.tool_call_id}\`` : ""}`, "", "```text");
        lines.push(message.content?.trim() || "_(empty)_", "```", "");
      }
    }
    return `${lines.join("\n").trimEnd()}\n`;
  }

  private static fromRow(row: Row): Session {
    let messages: ChatMessage[] = [];
    try {
      const rows = statement(
        "select message from session_messages where session_id = ? order by seq asc",
      ).all(row.id) as Array<{ message: string }>;
      if (rows.length > 0) {
        messages = rows.map((entry) => JSON.parse(entry.message) as ChatMessage);
      } else {
        messages = JSON.parse(row.messages) as ChatMessage[];
      }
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
      cacheReadTokens: row.cache_read_tokens,
      cacheWriteTokens: row.cache_write_tokens,
      todos: parseTodos(row.todos),
      goal: parseGoal(row.goal),
    });
    session.ensureMessageRows();
    session.fillCancelledToolCalls();
    return session;
  }

  /** Backfill the append-only table for sessions saved before it existed. */
  private ensureMessageRows(): void {
    if (!this.persist || this.messages.length === 0) return;
    const count = statement(
      "select count(*) as n from session_messages where session_id = ?",
    ).get(this.id) as { n: number } | undefined;
    if ((count?.n ?? 0) > 0) return;
    const insert = statement(
      "insert into session_messages (session_id, seq, message) values (?, ?, ?)",
    );
    db().exec("begin");
    try {
      this.messages.forEach((message, index) => {
        insert.run(this.id, index, JSON.stringify(message));
      });
      db().exec("commit");
    } catch (error) {
      db().exec("rollback");
      throw error;
    }
  }

  save(): void {
    if (!this.persist) return;
    this.updatedAt = Date.now();
    const encoded = JSON.stringify(this.messages);
    statement(
        `insert into sessions (id, title, cwd, model, created_at, updated_at, messages, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, todos, goal)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(id) do update set
           title = excluded.title,
           cwd = excluded.cwd,
           model = excluded.model,
           updated_at = excluded.updated_at,
           messages = excluded.messages,
           input_tokens = excluded.input_tokens,
           output_tokens = excluded.output_tokens,
           cache_read_tokens = excluded.cache_read_tokens,
           cache_write_tokens = excluded.cache_write_tokens,
           todos = excluded.todos,
           goal = excluded.goal`,
      )
      .run(
        this.id,
        this.title,
        this.cwd,
        this.model,
        this.createdAt,
        this.updatedAt,
        encoded,
        this.inputTokens,
        this.outputTokens,
        this.cacheReadTokens,
        this.cacheWriteTokens,
        JSON.stringify(this.todos),
        this.goal ? JSON.stringify(this.goal) : null,
      );

    // Keep the append-only table in step with wholesale message changes
    // (compaction, rewind, reset). Appends avoid this path.
    db().exec("begin");
    try {
      statement("delete from session_messages where session_id = ?").run(this.id);
      const insert = statement(
        "insert into session_messages (session_id, seq, message) values (?, ?, ?)",
      );
      this.messages.forEach((message, index) => {
        insert.run(this.id, index, JSON.stringify(message));
      });
      db().exec("commit");
    } catch (error) {
      db().exec("rollback");
      throw error;
    }
  }

  addMessage(message: ChatMessage): void {
    this.messages.push(message);
    if (message.role === "user" && this.title === "") {
      this.title = (message.content ?? "").trim().replace(/\s+/g, " ").slice(0, 70);
    }
    if (!this.persist) return;
    this.ensureMessageRows();
    // Append one row instead of rewriting the whole transcript.
    this.updatedAt = Date.now();
    statement(
      "insert or replace into session_messages (session_id, seq, message) values (?, ?, ?)",
    ).run(this.id, this.messages.length - 1, JSON.stringify(message));
    statement(
      "update sessions set title = ?, updated_at = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?, todos = ? where id = ?",
    ).run(
      this.title,
      this.updatedAt,
      this.inputTokens,
      this.outputTokens,
      this.cacheReadTokens,
      this.cacheWriteTokens,
      JSON.stringify(this.todos),
      this.id,
    );
  }

  /** Replace the session's task list and persist it. */
  setTodos(todos: TodoItem[]): void {
    this.todos = todos.map((todo) => ({ ...todo }));
    this.saveTodos();
  }

  saveTodos(): void {
    if (!this.persist) return;
    this.updatedAt = Date.now();
    statement("update sessions set todos = ?, updated_at = ? where id = ?").run(
      JSON.stringify(this.todos),
      this.updatedAt,
      this.id,
    );
  }

  addUsage(usage: Usage | undefined): void {
    if (!usage) return;
    const cacheRead =
      usage.cache_read_input_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
    const cacheWrite = usage.cache_creation_input_tokens ?? 0;
    const prompt =
      usage.prompt_tokens ??
      (usage.input_tokens !== undefined
        ? usage.input_tokens + cacheRead + cacheWrite
        : 0);
    const completion = usage.completion_tokens ?? usage.output_tokens ?? 0;
    this.inputTokens += prompt;
    this.outputTokens += completion;
    this.cacheReadTokens += cacheRead;
    this.cacheWriteTokens += cacheWrite;
    if (prompt > 0) {
      this.lastPromptTokens = prompt;
      this.lastCacheReadTokens = cacheRead;
    }
  }

  /** Add a child session's token totals without changing the context meter. */
  absorbUsage(other: Session): void {
    this.inputTokens += other.inputTokens;
    this.outputTokens += other.outputTokens;
    this.cacheReadTokens += other.cacheReadTokens;
    this.cacheWriteTokens += other.cacheWriteTokens;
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

  /** Sum of recorded turn costs, used to seed hard spend caps. */
  totalCostUsd(): number {
    const row = statement(
      "select coalesce(sum(cost), 0) as value from turn_usage where session_id = ?",
    ).get(this.id) as { value?: number } | undefined;
    return Number(row?.value ?? 0);
  }

  recordTurn(turn: {
    model: string;
    inputTokens: number;
    outputTokens: number;
    cost?: number;
    durationMs: number;
  }): TurnUsage {
    const row = statement(
        "select coalesce(max(turn_index), 0) as value from turn_usage where session_id = ?",
      )
      .get(this.id) as { value?: number } | undefined;
    const index = (row?.value ?? 0) + 1;
    const createdAt = Date.now();
    statement(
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
    const rows = statement(
        "select turn_index, model, input_tokens, output_tokens, cost, duration_ms, created_at from turn_usage where session_id = ? order by turn_index desc limit ?",
      )
      .all(this.id, count) as unknown as TurnRow[];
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
    shadowTree?: string;
  }): CheckpointRecord {
    const createdAt = Date.now();
    const messages = this.messages;
    const todos = init.todos ?? [];
    const files = init.files ?? [];
    const partial = init.partial ?? false;
    const gitClean = init.gitClean ?? false;
    const result = statement(
        `insert into checkpoints
          (session_id, label, kind, created_at, message_index, input_tokens, output_tokens,
           messages, todos, files, git_head, git_clean, partial, shadow_tree)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        init.shadowTree ?? null,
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
      shadowTree: init.shadowTree,
    };
  }

  /** All checkpoints at or after an id, oldest first. */
  checkpointsSince(id: number): CheckpointSummary[] {
    const rows = statement(
        "select id, session_id, label, kind, created_at, message_index, input_tokens, output_tokens, files, git_head, git_clean, partial from checkpoints where session_id = ? and id >= ? order by id asc",
      )
      .all(this.id, id) as CheckpointSummaryRow[];
    return rows.map(summaryFromRow);
  }

  listCheckpoints(limit = 20): CheckpointSummary[] {
    const count = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = statement(
        "select id, session_id, label, kind, created_at, message_index, input_tokens, output_tokens, files, git_head, git_clean, partial from checkpoints where session_id = ? order by id desc limit ?",
      )
      .all(this.id, count) as CheckpointSummaryRow[];
    return rows.map(summaryFromRow);
  }

  getCheckpoint(id: number): CheckpointRecord | undefined {
    const row = statement("select * from checkpoints where id = ? and session_id = ?")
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
      shadowTree: row.shadow_tree ?? undefined,
    };
  }

  updateCheckpointShadowTree(id: number, shadowTree: string | undefined): void {
    statement("update checkpoints set shadow_tree = ? where id = ? and session_id = ?").run(
      shadowTree ?? null,
      id,
      this.id,
    );
  }

  updateCheckpointFiles(
    id: number,
    files: CheckpointFile[],
    partial: boolean,
  ): void {
    statement(
        "update checkpoints set files = ?, partial = ? where id = ? and session_id = ?",
      )
      .run(JSON.stringify(files), partial ? 1 : 0, id, this.id);
  }

  deleteTurnsAfter(createdAt: number): void {
    statement("delete from turn_usage where session_id = ? and created_at > ?")
      .run(this.id, createdAt);
  }

  deleteCheckpointsAfter(id: number, keepId?: number): void {
    if (keepId === undefined) {
      statement("delete from checkpoints where session_id = ? and id > ?")
        .run(this.id, id);
      return;
    }
    statement(
        "delete from checkpoints where session_id = ? and id > ? and id != ?",
      )
      .run(this.id, id, keepId);
  }

  restoreState(messages: ChatMessage[], inputTokens: number, outputTokens: number): void {
    this.messages = messages;
    this.inputTokens = inputTokens;
    this.outputTokens = outputTokens;
    this.lastPromptTokens = 0;
    this.lastCacheReadTokens = 0;
    this.save();
  }

  reset(): void {
    this.messages = [];
    this.inputTokens = 0;
    this.outputTokens = 0;
    this.cacheReadTokens = 0;
    this.cacheWriteTokens = 0;
    this.lastPromptTokens = 0;
    this.lastCacheReadTokens = 0;
    this.todos = [];
    statement("delete from turn_usage where session_id = ?").run(this.id);
    this.save();
  }

  estimatedTokens(): number {
    return estimateTokens(this.messages);
  }

  /**
   * Context usage as reported by the provider. The character estimate is a
   * fallback for the first request and for providers that omit usage.
   */
  contextTokens(): number {
    return this.lastPromptTokens > 0 ? this.lastPromptTokens : this.estimatedTokens();
  }

  shouldCompact(config: Config): boolean {
    if (this.messages.length < 8) return false;
    const budget = config.contextWindow * config.compactAt - config.maxTokens;
    // Prefer the provider's real prompt size over the character estimate.
    return this.contextTokens() > budget;
  }

  async compact(
    provider: Provider,
    config: Config,
    signal?: AbortSignal,
    budget?: BudgetManager,
  ): Promise<boolean> {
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
    const messages: ChatMessage[] = [
      { role: "user", content: compactionPrompt(transcript) },
    ];
    const estimate = budget?.estimate(messages, "", [config.model]);
    let reservation: ReturnType<BudgetManager["reserve"]> | undefined;
    let canCall = true;
    try {
      reservation = estimate ? budget?.reserve(estimate, "compaction") : undefined;
    } catch {
      // The budget is exhausted. Drop context without a summary instead of
      // failing the turn or overspending.
      canCall = false;
    }
    if (canCall) {
      try {
        summary = await provider.complete(messages, {
          signal,
          maxTokens: Math.min(config.maxTokens, 2000),
        });
        if (budget) {
          budget.release(reservation);
          budget.charge(
            config.model,
            estimate?.inputTokens ?? 0,
            Math.max(1, Math.ceil(summary.length / 4)),
          );
        }
      } catch {
        budget?.release(reservation);
        summary = "";
      }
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
    // The provider's last prompt size described the old transcript.
    this.lastPromptTokens = 0;
    this.lastCacheReadTokens = 0;
    this.save();
    return true;
  }
}

export function closeSessions(): void {
  statements.clear();
  database?.close();
  database = undefined;
}
