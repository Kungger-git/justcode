import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

export interface FileSnapshot {
  path: string;
  hash: string;
  size: number;
  mtimeMs: number;
}

function hashOf(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

function snapshot(path: string): FileSnapshot | undefined {
  try {
    const stat = statSync(path);
    const content = readFileSync(path);
    return {
      path,
      hash: hashOf(content),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
  } catch {
    return undefined;
  }
}

/**
 * Tracks which files the model has read so edits can reject stale content.
 * One tracker belongs to a controller/session; tests may omit it entirely.
 */
export class FileStateTracker {
  private files = new Map<string, FileSnapshot>();

  record(path: string, content?: string | Uint8Array): void {
    const current = content === undefined ? snapshot(path) : undefined;
    if (content !== undefined) {
      const stat = (() => {
        try {
          return statSync(path);
        } catch {
          return undefined;
        }
      })();
      this.files.set(path, {
        path,
        hash: hashOf(content),
        size: stat?.size ?? Buffer.byteLength(content),
        mtimeMs: stat?.mtimeMs ?? Date.now(),
      });
      return;
    }
    if (current) this.files.set(path, current);
  }

  forget(path: string): void {
    this.files.delete(path);
  }

  reset(): void {
    this.files.clear();
  }

  hasRead(path: string): boolean {
    return this.files.has(path);
  }

  /** Throw when a file was never read or changed since it was read. */
  assertFresh(path: string, displayPath = path): void {
    const known = this.files.get(path);
    if (!known) {
      throw new Error(
        `Read ${displayPath} before editing it, then retry the change with the current contents.`,
      );
    }
    const current = snapshot(path);
    if (!current) {
      throw new Error(`${displayPath} was deleted after it was read. Read it again or create it with write.`);
    }
    if (current.hash !== known.hash) {
      throw new Error(
        `${displayPath} changed after it was read. Read it again before editing.`,
      );
    }
  }

  /** Record a file immediately after a successful write. */
  noteWrite(path: string, content: string | Uint8Array): void {
    this.record(path, content);
  }

  /** Reject an overwrite when the file was read and has since drifted. */
  assertNotStale(path: string, displayPath = path): void {
    const known = this.files.get(path);
    if (!known) return;
    const current = snapshot(path);
    if (current && current.hash !== known.hash) {
      throw new Error(
        `${displayPath} changed after it was read. Read it again before overwriting it.`,
      );
    }
  }
}

/** A tracker for code paths that do not create a controller (mostly tests). */
export const defaultFileState = new FileStateTracker();
