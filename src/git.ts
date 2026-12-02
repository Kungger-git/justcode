import { execFileSync } from "node:child_process";

export interface GitInfo {
  branch?: string;
  dirty: boolean;
}

function git(cwd: string, args: string[]): string | undefined {
  try {
    const output = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1200,
    });
    return output.trim();
  } catch {
    return undefined;
  }
}

/** Read the current branch and whether tracked files have uncommitted changes. */
export function readGitInfo(cwd: string): GitInfo {
  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!branch) return { dirty: false };
  const status = git(cwd, ["status", "--porcelain", "--untracked-files=no"]);
  return {
    branch: branch === "HEAD" ? undefined : branch,
    dirty: Boolean(status && status.length > 0),
  };
}
