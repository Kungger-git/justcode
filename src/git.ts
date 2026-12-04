import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface GitInfo {
  branch?: string;
  dirty: boolean;
}

interface CacheEntry {
  info: GitInfo;
  head?: string;
  at: number;
  pending?: Promise<GitInfo>;
}

/** Branch/dirty state is refreshed at most this often unless invalidated. */
const TTL_MS = 5_000;

const cache = new Map<string, CacheEntry>();
/** Bumped by invalidation so an in-flight refresh cannot overwrite newer state. */
const versions = new Map<string, number>();

async function git(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await run("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 2_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return undefined;
  }
}

function parseStatus(output: string): { info: GitInfo; head?: string } {
  let branch: string | undefined;
  let head: string | undefined;
  let dirty = false;
  for (const line of output.split(/\r?\n/)) {
    if (line.length === 0) continue;
    if (line.startsWith("# branch.head ")) {
      const value = line.slice("# branch.head ".length).trim();
      branch = value && value !== "(detached)" ? value : undefined;
      continue;
    }
    if (line.startsWith("# branch.oid ")) {
      const value = line.slice("# branch.oid ".length).trim();
      head = value && value !== "(initial)" ? value : undefined;
      continue;
    }
    if (!line.startsWith("#")) dirty = true;
  }
  return { info: { branch, dirty }, head };
}

/** The last known git state, without spawning a process. */
export function readGitInfo(cwd: string): GitInfo {
  return cache.get(cwd)?.info ?? { dirty: false };
}

/** The last known HEAD, without spawning a process. */
export function readGitHead(cwd: string): string | undefined {
  return cache.get(cwd)?.head;
}

/** Drop the cached state so the next refresh sees the workspace change. */
export function invalidateGitInfo(cwd: string): void {
  versions.set(cwd, (versions.get(cwd) ?? 0) + 1);
  const entry = cache.get(cwd);
  if (entry) {
    entry.at = 0;
    entry.pending = undefined;
    // A write just happened, so the workspace is dirty even before git says so.
    entry.info = { ...entry.info, dirty: true };
  }
}

/**
 * Refresh branch and dirty state with one async `git status --porcelain=v2
 * --branch` call. Concurrent callers share the same in-flight request.
 */
export async function refreshGitInfo(
  cwd: string,
  options: { force?: boolean } = {},
): Promise<GitInfo> {
  const entry = cache.get(cwd);
  if (entry && !options.force && Date.now() - entry.at < TTL_MS) {
    return entry.info;
  }
  if (entry?.pending) return entry.pending;

  const version = versions.get(cwd) ?? 0;
  const pending = (async () => {
    const output = await git(cwd, ["status", "--porcelain=v2", "--branch"]);
    // A tool may have written a file while git was running; leave the fresh
    // invalidation in place and let the next refresh pick it up.
    if ((versions.get(cwd) ?? 0) !== version) {
      return cache.get(cwd)?.info ?? { dirty: true };
    }
    if (output === undefined) {
      const info: GitInfo = { dirty: false };
      const previous = cache.get(cwd);
      cache.set(cwd, { info, head: previous?.head, at: Date.now() });
      return info;
    }
    const parsed = parseStatus(output);
    cache.set(cwd, { ...parsed, at: Date.now() });
    return parsed.info;
  })();

  cache.set(cwd, {
    info: entry?.info ?? { dirty: false },
    head: entry?.head,
    at: entry?.at ?? 0,
    pending,
  });
  return pending;
}
