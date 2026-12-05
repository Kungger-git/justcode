import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { dataDir } from "./config.ts";

const run = promisify(execFile);
const MAX_BUFFER = 32 * 1024 * 1024;

/**
 * A private git repository that snapshots the workspace without touching the
 * user's repository. Snapshots are trees, so they are cheap to create and can
 * be restored with `git cat-file`.
 */
export class ShadowGit {
  readonly dir: string;
  private readonly workTree: string;
  private initialised = false;

  constructor(workTree: string) {
    this.workTree = workTree;
    const digest = createHash("sha256").update(workTree).digest("hex").slice(0, 16);
    this.dir = path.join(dataDir(), "checkpoints", "shadow", digest);
  }

  private async git(args: string[]): Promise<string | undefined> {
    try {
      const { stdout } = await run("git", [`--git-dir=${this.dir}`, `--work-tree=${this.workTree}`, ...args], {
        cwd: this.workTree,
        encoding: "utf8",
        timeout: 10_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return stdout;
    } catch {
      return undefined;
    }
  }

  private async init(): Promise<boolean> {
    if (this.initialised) return true;
    try {
      mkdirSync(path.dirname(this.dir), { recursive: true, mode: 0o700 });
      await run("git", ["init", "-q", "--bare", this.dir], { timeout: 5_000 });
      await this.git(["config", "core.bare", "false"]);
      await this.git(["config", "core.worktree", this.workTree]);
      // Snapshots must preserve bytes exactly. Without this a Windows checkout
      // with autocrlf can turn a rewound LF file into CRLF.
      await this.git(["config", "core.autocrlf", "false"]);
      await this.git(["config", "core.safecrlf", "false"]);
      mkdirSync(path.join(this.dir, "info"), { recursive: true, mode: 0o700 });
      writeFileSync(path.join(this.dir, "info", "attributes"), "* -text\n", {
        mode: 0o600,
      });
      this.initialised = true;
      return true;
    } catch {
      return false;
    }
  }

  /** Stage the whole work tree and return the resulting tree id. */
  async snapshot(): Promise<string | undefined> {
    if (!(await this.init())) return undefined;
    if ((await this.git(["add", "-A"])) === undefined) return undefined;
    const tree = await this.git(["write-tree"]);
    return tree?.trim() || undefined;
  }

  private syncGit(args: string[]): string | undefined {
    try {
      const output = execFileSync(
        "git",
        [`--git-dir=${this.dir}`, `--work-tree=${this.workTree}`, ...args],
        {
          cwd: this.workTree,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 30_000,
          maxBuffer: MAX_BUFFER,
        },
      );
      return String(output);
    } catch {
      return undefined;
    }
  }

  private initSync(): boolean {
    if (this.initialised) return true;
    try {
      mkdirSync(path.dirname(this.dir), { recursive: true, mode: 0o700 });
      execFileSync("git", ["init", "-q", "--bare", this.dir], {
        timeout: 5_000,
        stdio: ["ignore", "ignore", "ignore"],
      });
      this.syncGit(["config", "core.bare", "false"]);
      this.syncGit(["config", "core.worktree", this.workTree]);
      this.syncGit(["config", "core.autocrlf", "false"]);
      this.syncGit(["config", "core.safecrlf", "false"]);
      mkdirSync(path.join(this.dir, "info"), { recursive: true, mode: 0o700 });
      writeFileSync(path.join(this.dir, "info", "attributes"), "* -text\n", {
        mode: 0o600,
      });
      this.initialised = true;
      return true;
    } catch {
      return false;
    }
  }

  /** Synchronous snapshot used by rewind, where the order matters. */
  snapshotSync(): string | undefined {
    if (!this.initSync()) return undefined;
    if (this.syncGit(["add", "-A"]) === undefined) return undefined;
    return this.syncGit(["write-tree"])?.trim() || undefined;
  }

  /**
   * Restore every tracked path to a snapshot. Staging the current work tree
   * first means files created since the snapshot are removed as well.
   */
  restoreSync(tree: string): boolean {
    if (!this.initSync()) return false;
    if (this.syncGit(["add", "-A"]) === undefined) return false;
    return this.syncGit(["read-tree", "--reset", "-u", tree]) !== undefined;
  }

  /** Paths that differ between two snapshots, relative to the work tree. */
  changedFiles(fromTree: string, toTree: string): string[] {
    const output = this.syncGit(["diff", "--name-only", "-z", fromTree, toTree]);
    if (!output) return [];
    return output.split("\0").filter((entry) => entry.length > 0);
  }

  /** Every path in a tree, relative to the work tree. */
  async files(tree: string): Promise<string[]> {
    const output = await this.git(["ls-tree", "-r", "--name-only", tree]);
    if (!output) return [];
    return output.split("\n").filter((line) => line.length > 0);
  }

  /** The bytes of one path at a tree. */
  async read(tree: string, relative: string): Promise<Buffer | undefined> {
    try {
      const { stdout } = await run(
        "git",
        [`--git-dir=${this.dir}`, "cat-file", "blob", `${tree}:${relative}`],
        { cwd: this.workTree, timeout: 5_000, maxBuffer: 32 * 1024 * 1024, encoding: "buffer" },
      );
      return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
    } catch {
      return undefined;
    }
  }
}
