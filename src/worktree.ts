import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { dataDir } from "./config.ts";
import type { WorktreeConfig } from "./config.ts";

export interface WorktreeInfo {
  /** Absolute path of the working tree. */
  path: string;
  /** Short branch name, when attached. */
  branch: string | null;
  head: string | null;
  bare: boolean;
  detached: boolean;
  /** The repository's main worktree. */
  main: boolean;
  /** True when this is the worktree the caller is currently in. */
  current: boolean;
  /** Friendly name under the configured worktree directory. */
  name: string;
}

function git(cwd: string, args: string[], allowFailure = false): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
  } catch (error) {
    if (allowFailure) return "";
    const message =
      error && typeof error === "object" && "stderr" in error
        ? String((error as { stderr?: Buffer | string }).stderr ?? "")
        : error instanceof Error
          ? error.message
          : String(error);
    throw new Error(`git ${args.join(" ")} failed: ${message.trim() || "unknown error"}`);
  }
}

export function repoRoot(cwd: string): string | undefined {
  const root = git(cwd, ["rev-parse", "--show-toplevel"], true).trim();
  return root || undefined;
}

function repoId(root: string): string {
  return createHash("sha1").update(root).digest("hex").slice(0, 12);
}

export function worktreeRoot(cwd: string, config: WorktreeConfig): string {
  if (config.dir) return path.resolve(cwd, config.dir);
  const root = repoRoot(cwd) ?? cwd;
  return path.join(dataDir(), "worktrees", repoId(root));
}

export function worktreePath(cwd: string, config: WorktreeConfig, name: string): string {
  return path.join(worktreeRoot(cwd, config), sanitizeName(name));
}

function sanitizeName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error("Worktree name must contain letters, numbers, dots, dashes, or underscores.");
  }
  return cleaned;
}

export function branchFor(config: WorktreeConfig, name: string): string {
  return `${config.branchPrefix}${sanitizeName(name)}`;
}

/** Parse `git worktree list --porcelain`. */
export function listWorktrees(cwd: string, config: WorktreeConfig): WorktreeInfo[] {
  const root = repoRoot(cwd);
  if (!root) throw new Error("Not inside a git repository.");
  const raw = git(root, ["worktree", "list", "--porcelain"]);
  const base = worktreeRoot(root, config);
  const currentPath = path.resolve(cwd);
  const worktrees: WorktreeInfo[] = [];
  let entry: Partial<WorktreeInfo> & { path?: string } = {};
  const flush = () => {
    if (!entry.path) return;
    const absolute = path.resolve(entry.path);
    const relative = path.relative(base, absolute);
    const name =
      relative && !relative.startsWith("..") && !path.isAbsolute(relative)
        ? relative.replace(/\\/g, "/")
        : path.basename(absolute);
    worktrees.push({
      path: absolute,
      branch: entry.branch ?? null,
      head: entry.head ?? null,
      bare: entry.bare === true,
      detached: entry.detached === true,
      main: absolute === path.resolve(root),
      current: absolute === currentPath,
      name,
    });
    entry = {};
  };
  for (const line of raw.split("\n")) {
    if (line.trim() === "") {
      flush();
      continue;
    }
    const [key, ...rest] = line.split(" ");
    const value = rest.join(" ");
    if (key === "worktree") entry.path = value;
    else if (key === "HEAD") entry.head = value;
    else if (key === "branch") entry.branch = value.replace(/^refs\/heads\//, "");
    else if (key === "detached") entry.detached = true;
    else if (key === "bare") entry.bare = true;
  }
  flush();
  return worktrees;
}

export function findWorktree(
  cwd: string,
  config: WorktreeConfig,
  name: string,
): WorktreeInfo | undefined {
  const wanted = sanitizeName(name);
  return listWorktrees(cwd, config).find(
    (worktree) => worktree.name === wanted || path.basename(worktree.path) === wanted,
  );
}

/** Create a worktree and branch. Returns the resulting entry. */
export function createWorktree(
  cwd: string,
  config: WorktreeConfig,
  name: string,
  base?: string,
): WorktreeInfo {
  const root = repoRoot(cwd);
  if (!root) throw new Error("Not inside a git repository.");
  const target = worktreePath(root, config, name);
  const branch = branchFor(config, name);
  const existingBranch = git(root, ["rev-parse", "--verify", "--quiet", branch], true);
  if (existingBranch) {
    git(root, ["worktree", "add", target, branch]);
  } else {
    const args = ["worktree", "add", "-b", branch, target];
    if (base?.trim()) args.push(base.trim());
    git(root, args);
  }
  const created = findWorktree(root, config, name);
  if (!created) throw new Error(`Created ${target}, but it did not appear in git worktree list.`);
  return created;
}

export function removeWorktree(
  cwd: string,
  config: WorktreeConfig,
  name: string,
  force = false,
): WorktreeInfo {
  const worktree = findWorktree(cwd, config, name);
  if (!worktree) throw new Error(`Unknown worktree "${name}".`);
  if (worktree.main) throw new Error("Refusing to remove the repository's main worktree.");
  if (worktree.current) throw new Error("Refusing to remove the worktree you are currently in.");
  try {
    git(cwd, ["worktree", "remove", ...(force ? ["--force"] : []), worktree.path]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!force && /modified|untracked|dirty/i.test(message)) {
      throw new Error(
        `${message}\nThe worktree has uncommitted changes. Re-run with --force to discard them.`,
      );
    }
    throw error;
  }
  return worktree;
}
