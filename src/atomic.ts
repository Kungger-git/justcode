import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";

/**
 * Write a file atomically by writing a sibling temporary file and renaming it.
 * The temp file lives in the same directory so the rename stays on one device.
 */
export function atomicWriteFile(
  target: string,
  content: string | Uint8Array,
  options: { mode?: number; encoding?: BufferEncoding } = {},
): void {
  const directory = path.dirname(target);
  mkdirSync(directory, { recursive: true });
  let mode = options.mode;
  if (mode === undefined) {
    try {
      mode = statSync(target).mode & 0o777;
    } catch {
      mode = undefined;
    }
  }

  const suffix = `${process.pid}.${Math.random().toString(36).slice(2, 10)}`;
  const temp = path.join(directory, `.${path.basename(target)}.${suffix}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(temp, "w", mode ?? 0o666);
    if (typeof content === "string") {
      writeFileSync(fd, content, { encoding: options.encoding ?? "utf8" });
    } else {
      writeFileSync(fd, content);
    }
    try {
      fsyncSync(fd);
    } catch {
      // Some filesystems do not support fsync on files; the rename is still atomic.
    }
    closeSync(fd);
    fd = undefined;
    // Windows may reject replacing an existing read-only target; clear the flag first.
    if (process.platform === "win32") {
      try {
        const existing = statSync(target).mode & 0o777;
        if ((existing & 0o200) === 0) {
          writeFileSync(target, "", { flag: "a" });
        }
      } catch {
        // Target does not exist.
      }
    }
    renameSync(temp, target);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Already closed.
      }
    }
    try {
      rmSync(temp, { force: true });
    } catch {
      // Best effort.
    }
    throw error;
  }
}

export function writeJsonAtomic(file: string, value: unknown, mode = 0o600): void {
  atomicWriteFile(file, `${JSON.stringify(value)}\n`, { mode });
}

/** Write a whole file with an explicit mode, creating parent directories. */
export function atomicWriteWithMode(target: string, content: string, mode: number): void {
  mkdirSync(path.dirname(target), { recursive: true });
  const fd = openSync(target, "w", mode);
  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
}
