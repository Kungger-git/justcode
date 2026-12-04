import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { dataDir } from "./config.ts";

/** A sink the agent can write structured security events to. */
export interface AuditSink {
  event(kind: string, data?: Record<string, unknown>): void;
}

export interface AuditEvent extends Record<string, unknown> {
  ts: string;
  session: string;
  kind: string;
}

const SECRET_KEY_PARTS = [
  "apikey",
  "authorization",
  "password",
  "passwd",
  "secret",
  "token",
  "cookie",
  "credential",
  "privatekey",
  "accesskey",
  "sessionkey",
];

const SECRET_VALUE =
  /(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,})/g;

function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function shouldRedactKey(key: string): boolean {
  const normalized = normalizedKey(key);
  return SECRET_KEY_PARTS.some(
    (part) => normalized === part || normalized.endsWith(part),
  );
}

export function redactString(value: string): string {
  return value.replace(SECRET_VALUE, "[redacted]");
}

/** Recursively redact secret-looking keys and values. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (typeof value === "string") return redactString(value);
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "undefined"
  ) {
    return value;
  }
  if (Buffer.isBuffer(value)) {
    return { bytes: value.byteLength, sha256: sha256(value) };
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, 50).map((item) => redact(item, depth + 1));
    if (value.length > 50) items.push(`[${value.length - 50} more items]`);
    return items;
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 100);
    for (const [key, item] of entries) {
      result[key] = shouldRedactKey(key) ? "[redacted]" : redact(item, depth + 1);
    }
    return result;
  }
  return String(value);
}

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function digestOutput(output: string): { bytes: number; sha256: string } {
  return { bytes: Buffer.byteLength(output), sha256: sha256(output) };
}

function numberField(
  args: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringField(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

function contentDigest(
  args: Record<string, unknown>,
  key: string,
): { bytes: number; sha256: string } | undefined {
  const value = args[key];
  return typeof value === "string"
    ? { bytes: Buffer.byteLength(value), sha256: sha256(value) }
    : undefined;
}

/**
 * Keep audit entries useful without writing file contents or secrets to disk.
 * Paths, commands, and small scalar arguments are retained.
 */
export function summarizeArgs(
  tool: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const base = redact(args) as Record<string, unknown>;

  switch (tool) {
    case "write":
      return {
        ...base,
        content: contentDigest(args, "content") ?? "[omitted]",
      };
    case "edit":
      return {
        path: stringField(args, "path"),
        oldString: contentDigest(args, "oldString") ?? "[omitted]",
        newString: contentDigest(args, "newString") ?? "[omitted]",
        replaceAll: args.replaceAll === true,
      };
    case "multiedit": {
      const edits = Array.isArray(args.edits) ? args.edits : [];
      return {
        path: stringField(args, "path"),
        editCount: edits.length,
        edits: edits.slice(0, 20).map((raw) => {
          if (!raw || typeof raw !== "object") return "[invalid]";
          const edit = raw as Record<string, unknown>;
          return {
            oldString: contentDigest(edit, "oldString") ?? "[omitted]",
            newString: contentDigest(edit, "newString") ?? "[omitted]",
            replaceAll: edit.replaceAll === true,
          };
        }),
      };
    }
    case "bash": {
      const command = stringField(args, "command");
      return {
        command: command === undefined ? undefined : redactString(command),
        timeout: numberField(args, "timeout"),
      };
    }
    case "read":
      return {
        path: stringField(args, "path"),
        offset: numberField(args, "offset"),
        limit: numberField(args, "limit"),
      };
    case "grep":
      return {
        pattern: stringField(args, "pattern"),
        path: stringField(args, "path"),
        include: stringField(args, "include"),
      };
    case "glob":
      return {
        pattern: stringField(args, "pattern"),
        path: stringField(args, "path"),
      };
    case "ls":
      return { path: stringField(args, "path") };
    default:
      return base;
  }
}

export function auditEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.JUSTCODE_AUDIT;
  if (value === undefined) return true;
  const normalized = value.trim().toLowerCase();
  return normalized !== "0" && normalized !== "false" && normalized !== "off";
}

function safeSessionId(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_.-]/g, "_") || "unknown";
}

export interface AuditLogOptions {
  enabled?: boolean;
  /** Directory that holds audit logs. Defaults to <dataDir>/audit. */
  dir?: string;
  /** Rotate to .1 after this many bytes. */
  maxBytes?: number;
}

/**
 * Append-only, per-session JSONL audit log.
 *
 * Logging must never break an agent turn, so write failures are swallowed.
 */
export class AuditLog implements AuditSink {
  private sessionId: string;
  private enabled: boolean;
  private dir: string;
  private maxBytes: number;
  private ready = false;
  private chmodded = false;
  private bytes = -1;

  constructor(sessionId: string, options: AuditLogOptions = {}) {
    this.sessionId = sessionId;
    this.enabled = options.enabled ?? true;
    this.dir = options.dir ?? path.join(dataDir(), "audit");
    this.maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  }

  setSession(sessionId: string): void {
    this.sessionId = sessionId;
    this.bytes = -1;
    this.chmodded = false;
  }

  get path(): string {
    return path.join(this.dir, `${safeSessionId(this.sessionId)}.jsonl`);
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  event(kind: string, data: Record<string, unknown> = {}): void {
    this.append({ ...data, kind });
  }

  append(event: Record<string, unknown> & { kind: string }): void {
    if (!this.enabled) return;
    try {
      if (!this.ready) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        this.ready = true;
      }
      this.rotateIfNeeded();
      const record = redact({
        ...event,
        ts: typeof event.ts === "string" ? event.ts : new Date().toISOString(),
        session: this.sessionId,
      }) as AuditEvent;
      const line = `${JSON.stringify(record)}\n`;
      appendFileSync(this.path, line, { encoding: "utf8", mode: 0o600 });
      this.bytes += Buffer.byteLength(line);
      if (!this.chmodded) {
        this.chmodded = true;
        try {
          chmodSync(this.path, 0o600);
        } catch {
          // Best effort on platforms that do not support chmod.
        }
      }
    } catch {
      // Audit logging is best-effort and must never interrupt a turn.
    }
  }

  tail(limit = 50): AuditEvent[] {
    const count = Math.max(1, Math.min(500, Math.floor(limit)));
    try {
      const text = readFileSync(this.path, "utf8");
      const lines = text.split("\n").filter((line) => line.trim().length > 0);
      const events: AuditEvent[] = [];
      for (const line of lines.slice(-count)) {
        try {
          const parsed = JSON.parse(line) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            events.push(parsed as AuditEvent);
          }
        } catch {
          // Ignore a partially written or corrupt line.
        }
      }
      return events;
    } catch {
      return [];
    }
  }

  private rotateIfNeeded(): void {
    if (this.bytes < 0) {
      try {
        this.bytes = statSync(this.path).size;
      } catch {
        this.bytes = 0;
      }
    }
    if (this.bytes < this.maxBytes) return;
    try {
      renameSync(this.path, `${this.path}.1`);
    } catch {
      // A missing file simply means there is nothing to rotate.
    }
    this.bytes = 0;
    this.chmodded = false;
  }
}

/** One-line, human-readable form used by /audit and the TUI. */
export function formatAuditEvent(event: AuditEvent): string {
  const time =
    typeof event.ts === "string" && event.ts.length >= 19
      ? event.ts.slice(11, 19)
      : "";
  const kind = String(event.kind ?? "");
  const tool = typeof event.tool === "string" ? event.tool : "";
  const decision =
    typeof event.decision === "string" ? event.decision : "";
  const summary =
    typeof event.summary === "string"
      ? event.summary
      : typeof event.path === "string"
        ? event.path
        : typeof event.command === "string"
          ? event.command
          : "";
  const status =
    event.is_error === true
      ? "error"
      : event.ok === false
        ? "failed"
        : "";
  const parts = [time, kind, tool, decision, summary, status].filter(
    (part) => part.length > 0,
  );
  return parts.join("  ");
}
