import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { dataDir } from "./config.ts";
import { sha256 } from "./audit.ts";
import { ShadowGit } from "./shadow-git.ts";
import type {
  Session,
  CheckpointFile,
  CheckpointRecord,
  CheckpointSummary,
} from "./session.ts";
import { restoreTodos, snapshotTodos } from "./tools/todo.ts";
import { resolveWorkspacePath } from "./tools/paths.ts";

/** Tools whose changes are captured as file pre-images. */
const FILE_TOOLS = new Set(["write", "edit", "multiedit"]);

/** A sink the agent calls to snapshot state around a turn. */
export interface CheckpointSink {
  /** Create the automatic checkpoint for a turn, before the user message. */
  beginTurn(input: string): void;
  /** Wait for the turn's background snapshot before mutating anything. */
  ready?(): Promise<void>;
  /** Capture the pre-image of a file the agent is about to modify. */
  captureFile(input: string): void;
}

export interface RewindResult {
  checkpoint: CheckpointSummary;
  preRewindId: number;
  restoredFiles: string[];
  removedFiles: string[];
  warnings: string[];
  partial: boolean;
}

export interface CheckpointManagerOptions {
  /** Blob directory. Defaults to <dataDir>/checkpoints/blobs. */
  blobDir?: string;
}

function git(cwd: string, args: string[]): string | undefined {
  try {
    const output = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
    return output.replace(/\s+$/, "");
  } catch {
    return undefined;
  }
}

interface GitSnapshot {
  head?: string;
  clean: boolean;
}

function readGitSnapshot(cwd: string): GitSnapshot {
  const output = git(cwd, ["status", "--porcelain=v2", "--branch"]);
  if (!output) return { clean: false };
  let head: string | undefined;
  let clean = true;
  for (const line of output.split("\n")) {
    if (line.startsWith("# branch.oid ")) {
      const value = line.slice("# branch.oid ".length).trim();
      if (value && value !== "(initial)") head = value;
      continue;
    }
    if (line.length > 0 && !line.startsWith("#")) clean = false;
  }
  return { head, clean };
}

function summaryFromRecord(record: CheckpointRecord): CheckpointSummary {
  return {
    id: record.id,
    sessionId: record.sessionId,
    label: record.label,
    kind: record.kind,
    createdAt: record.createdAt,
    messageIndex: record.messageIndex,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    fileCount: record.fileCount,
    partial: record.partial,
    gitClean: record.gitClean,
  };
}

function workspaceRoot(cwd: string): string {
  try {
    return resolveWorkspacePath(cwd, ".", {});
  } catch {
    return path.resolve(cwd);
  }
}

export class CheckpointManager implements CheckpointSink {
  private session: Session;
  private root: string;
  private blobDir: string;
  private current: CheckpointRecord | undefined;
  private captured = new Set<string>();
  private shadow: ShadowGit;
  private pending?: Promise<void>;

  constructor(session: Session, options: CheckpointManagerOptions = {}) {
    this.session = session;
    this.root = workspaceRoot(session.cwd);
    this.shadow = new ShadowGit(this.root);
    this.blobDir =
      options.blobDir ?? path.join(dataDir(), "checkpoints", "blobs");
  }

  setSession(session: Session): void {
    this.session = session;
    this.root = workspaceRoot(session.cwd);
    this.shadow = new ShadowGit(this.root);
    this.current = undefined;
    this.captured.clear();
    this.pending = undefined;
  }

  beginTurn(input: string): void {
    const label = input.trim().replace(/\s+/g, " ").slice(0, 80);
    this.create("auto", label, false);
    // Snapshot the whole work tree in the background while the model request
    // runs. Mutating tools await this before they touch a file.
    this.pending = this.shadow
      .snapshot()
      .then(() => undefined)
      .catch(() => undefined);
  }

  /** Wait for the background snapshot started by `beginTurn`. */
  async ready(): Promise<void> {
    try {
      await this.pending;
    } catch {
      // Snapshots are best-effort.
    }
  }

  manual(label = ""): CheckpointRecord {
    return this.create("manual", label, false);
  }

  history(limit = 20): CheckpointSummary[] {
    return this.session.listCheckpoints(limit);
  }

  /** Capture the current state of a file before a tool modifies it. */
  captureFile(input: string): void {
    const checkpoint = this.current;
    if (!checkpoint) return;

    let absolute: string;
    try {
      absolute = resolveWorkspacePath(this.session.cwd, input, {
        allowOutside: false,
      });
    } catch {
      // Outside the workspace: file rewinds cannot cover it.
      this.markPartial(checkpoint);
      return;
    }

    const relative = path.relative(this.root, absolute);
    if (
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      this.markPartial(checkpoint);
      return;
    }
    if (this.captured.has(relative)) return;
    this.captured.add(relative);

    let file: CheckpointFile;
    try {
      const info = lstatSync(absolute);
      if (info.isSymbolicLink()) {
        this.markPartial(checkpoint);
        return;
      }
      if (!info.isFile()) {
        this.markPartial(checkpoint);
        return;
      }
      const content = readFileSync(absolute);
      const digest = sha256(content);
      this.writeBlob(digest, content);
      file = {
        path: relative,
        existed: true,
        sha256: digest,
        mode: info.mode & 0o777,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        this.markPartial(checkpoint);
        return;
      }
      file = { path: relative, existed: false };
    }

    checkpoint.files.push(file);
    checkpoint.fileCount = checkpoint.files.length;
    this.session.updateCheckpointFiles(
      checkpoint.id,
      checkpoint.files,
      checkpoint.partial,
    );
  }

  rewind(id: number): RewindResult {
    const target = this.session.getCheckpoint(id);
    if (!target) throw new Error(`Checkpoint not found: ${id}`);

    const warnings: string[] = [];
    if (!target.gitClean) {
      warnings.push(
        "The workspace was not a clean git checkout, so bash changes cannot be reverted automatically.",
      );
    }

    // Gather every file touched at or after the target checkpoint. The earliest
    // pre-image of each path is the state as of the checkpoint.
    const candidates = this.session.checkpointsSince(target.id);
    const preImages = new Map<string, CheckpointFile>();
    for (const summary of candidates) {
      const record = this.session.getCheckpoint(summary.id);
      if (!record) continue;
      for (const file of record.files) {
        if (!preImages.has(file.path)) preImages.set(file.path, file);
      }
    }

    // Snapshot current versions of the same paths so this rewind is reversible.
    const preRewind = this.session.createCheckpoint({
      kind: "rewind",
      label: `before rewind to #${target.id}`,
      todos: snapshotTodos(),
      gitHead: readGitSnapshot(this.root).head,
      gitClean: false,
    });
    const currentImages: CheckpointFile[] = [];
    for (const file of preImages.values()) {
      const captured = this.captureCurrentImage(file.path);
      if (captured) currentImages.push(captured);
    }
    // A clean-repo rewind also restores tracked and untracked files touched by
    // bash. Snapshot those too, so the rewind itself stays reversible.
    if (target.gitClean && target.gitHead) {
      const seen = new Set(currentImages.map((file) => file.path));
      for (const relative of this.gitChangedPaths()) {
        if (seen.has(relative)) continue;
        const captured = this.captureCurrentImage(relative);
        if (captured) {
          currentImages.push(captured);
          seen.add(relative);
        }
      }
    }
    this.session.updateCheckpointFiles(preRewind.id, currentImages, true);

    const restoredFiles: string[] = [];
    const removedFiles: string[] = [];
    for (const file of preImages.values()) {
      const absolute = path.join(this.root, file.path);
      try {
        if (!file.existed) {
          rmSync(absolute, { force: true });
          removedFiles.push(file.path);
          continue;
        }
        if (!file.sha256) continue;
        const content = this.readBlob(file.sha256);
        if (!content) {
          warnings.push(`Missing snapshot for ${file.path}; left unchanged.`);
          continue;
        }
        mkdirSync(path.dirname(absolute), { recursive: true });
        writeFileSync(absolute, content);
        if (file.mode !== undefined) {
          try {
            chmodSync(absolute, file.mode);
          } catch {
            // Best effort; mode changes are not essential.
          }
        }
        restoredFiles.push(file.path);
      } catch (error) {
        warnings.push(
          `Could not restore ${file.path}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    if (target.gitClean && target.gitHead) {
      const currentHead = git(this.root, ["rev-parse", "HEAD"]);
      if (currentHead && currentHead !== target.gitHead) {
        warnings.push(
          "Git history changed after this checkpoint; commits were not removed.",
        );
      }
      const restored = git(this.root, [
        "restore",
        `--source=${target.gitHead}`,
        "--worktree",
        "--",
        ".",
      ]);
      if (restored === undefined) {
        warnings.push("Could not restore tracked git changes.");
      }
      this.removeNewUntracked(target.createdAt, warnings);
    }

    restoreTodos(target.todos);
    this.session.restoreState(
      target.messages,
      target.inputTokens,
      target.outputTokens,
    );
    this.session.deleteTurnsAfter(target.createdAt);
    this.session.deleteCheckpointsAfter(target.id, preRewind.id);

    this.current = undefined;
    this.captured.clear();

    return {
      checkpoint: summaryFromRecord(target),
      preRewindId: preRewind.id,
      restoredFiles,
      removedFiles,
      warnings,
      partial: target.partial || !target.gitClean,
    };
  }

  private create(
    kind: "auto" | "manual",
    label: string,
    partial: boolean,
  ): CheckpointRecord {
    const gitState = readGitSnapshot(this.root);
    const checkpoint = this.session.createCheckpoint({
      kind,
      label,
      todos: snapshotTodos(),
      files: [],
      gitHead: gitState.head,
      gitClean: gitState.clean,
      partial: partial || !gitState.clean,
    });
    this.current = checkpoint;
    this.captured.clear();
    return checkpoint;
  }

  private markPartial(checkpoint: CheckpointRecord): void {
    if (checkpoint.partial) return;
    checkpoint.partial = true;
    this.session.updateCheckpointFiles(
      checkpoint.id,
      checkpoint.files,
      true,
    );
  }

  private captureCurrentImage(relative: string): CheckpointFile | undefined {
    const absolute = path.join(this.root, relative);
    try {
      const info = lstatSync(absolute);
      if (!info.isFile()) return { path: relative, existed: false };
      const content = readFileSync(absolute);
      const digest = sha256(content);
      this.writeBlob(digest, content);
      return {
        path: relative,
        existed: true,
        sha256: digest,
        mode: info.mode & 0o777,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { path: relative, existed: false };
      }
      return undefined;
    }
  }

  private gitChangedPaths(): string[] {
    const status = git(this.root, [
      "status",
      "--porcelain",
      "--untracked-files=all",
    ]);
    if (!status) return [];
    const paths = new Set<string>();
    for (const line of status.split("\n")) {
      if (line.length < 4) continue;
      const rest = line.slice(3).trim();
      if (!rest) continue;
      const arrow = rest.indexOf(" -> ");
      paths.add(arrow >= 0 ? rest.slice(arrow + 4) : rest);
    }
    return [...paths];
  }

  private removeNewUntracked(since: number, warnings: string[]): void {
    const status = git(this.root, [
      "status",
      "--porcelain",
      "--untracked-files=all",
    ]);
    if (!status) return;
    for (const line of status.split("\n")) {
      if (!line.startsWith("?? ")) continue;
      const relative = line.slice(3).trim();
      if (!relative) continue;
      const absolute = path.join(this.root, relative);
      try {
        if (statSync(absolute).mtimeMs <= since) continue;
        rmSync(absolute, { force: true });
      } catch (error) {
        warnings.push(
          `Could not remove ${relative}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  private writeBlob(digest: string, content: Buffer): void {
    mkdirSync(this.blobDir, { recursive: true, mode: 0o700 });
    const target = path.join(this.blobDir, digest);
    if (existsSync(target)) return;
    writeFileSync(target, content, { mode: 0o600 });
  }

  private readBlob(digest: string): Buffer | undefined {
    try {
      return readFileSync(path.join(this.blobDir, digest));
    } catch {
      return undefined;
    }
  }
}

export function isFileTool(name: string): boolean {
  return FILE_TOOLS.has(name);
}

export function formatCheckpoint(summary: CheckpointSummary): string {
  const time = new Date(summary.createdAt).toISOString().slice(11, 19);
  const label = summary.label ? `  ${summary.label}` : "";
  const files = summary.fileCount === 1 ? "1 file" : `${summary.fileCount} files`;
  const flags = [
    summary.partial ? "partial" : "",
    summary.gitClean ? "git" : "",
  ].filter((flag) => flag.length > 0);
  const suffix = flags.length > 0 ? `  [${flags.join(", ")}]` : "";
  return `#${summary.id}  ${time}  ${summary.kind}${label}  ${files}${suffix}`;
}

/** Human-readable one-line summary of a rewind. */
export function formatRewind(result: RewindResult): string {
  const plural = (count: number, word: string) =>
    `${count} ${word}${count === 1 ? "" : "s"}`;
  const parts = [
    `Rewound to checkpoint #${result.checkpoint.id}.`,
    `${plural(result.restoredFiles.length, "file")} restored`,
    `${plural(result.removedFiles.length, "file")} removed`,
    `pre-rewind checkpoint #${result.preRewindId}`,
  ];
  return parts.join(" ");
}
