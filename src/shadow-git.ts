import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { dataDir } from "./config.ts";

const run = promisify(execFile);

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
