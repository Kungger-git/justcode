import { execFileSync } from "node:child_process";
import { truncateMiddle } from "./tools/bash.ts";

export interface ReviewOptions {
  /** Review only the index. */
  staged?: boolean;
  /** Compare HEAD against this base ref (merge-base diff). */
  base?: string;
  /** Maximum characters of diff text. */
  maxChars?: number;
}

export interface ReviewBundle {
  /** Human-readable command that produced the diff. */
  command: string;
  status: string;
  stat: string;
  diff: string;
  /** Concatenated summary and diff, ready to send to the model. */
  text: string;
  empty: boolean;
}

const EXCLUDES = [
  ":(exclude)package-lock.json",
  ":(exclude)pnpm-lock.yaml",
  ":(exclude)yarn.lock",
  ":(exclude)bun.lockb",
  ":(exclude)Cargo.lock",
  ":(exclude)poetry.lock",
  ":(exclude)composer.lock",
  ":(exclude)*.min.js",
  ":(exclude)*.min.css",
  ":(exclude)dist/**",
  ":(exclude)target/**",
  ":(exclude)node_modules/**",
];

function git(cwd: string, args: string[], allowFailure = false): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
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

export function inGitRepository(cwd: string): boolean {
  return git(cwd, ["rev-parse", "--is-inside-work-tree"], true).trim() === "true";
}

/**
 * Collect staged/unstaged changes (or a diff against a base ref) into a bounded
 * bundle suitable for a read-only review turn.
 */
export function collectReview(cwd: string, options: ReviewOptions = {}): ReviewBundle {
  if (!inGitRepository(cwd)) throw new Error("Not inside a git repository.");
  const base = options.base?.trim();
  if (base && !git(cwd, ["rev-parse", "--verify", "--quiet", base], true).trim()) {
    throw new Error(`Unknown git ref "${base}".`);
  }
  const range = base ? `${base}...HEAD` : "HEAD";
  const hasHead = Boolean(git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], true).trim());
  const diffArgs = options.staged
    ? ["diff", "--cached", "--", ".", ...EXCLUDES]
    : hasHead
      ? ["diff", range, "--", ".", ...EXCLUDES]
      : ["diff", "--", ".", ...EXCLUDES];
  const statArgs = options.staged
    ? ["diff", "--cached", "--stat", "--", ".", ...EXCLUDES]
    : hasHead
      ? ["diff", range, "--stat", "--", ".", ...EXCLUDES]
      : ["diff", "--stat", "--", ".", ...EXCLUDES];

  const status = git(cwd, ["status", "--short"], true).trimEnd();
  const stat = git(cwd, statArgs, true).trimEnd();
  const maxChars = options.maxChars ?? 60_000;
  const diff = truncateMiddle(git(cwd, diffArgs, true).trimEnd(), maxChars);

  const command = options.staged
    ? "git diff --cached"
    : base
      ? `git diff ${base}...HEAD`
      : "git diff HEAD";

  const sections: string[] = [];
  sections.push(`Review target: ${command}`);
  if (status) sections.push(`Working tree status:\n${status}`);
  if (stat) sections.push(`Diff stat:\n${stat}`);
  if (diff) sections.push(`Diff:\n${diff}`);
  if (!status && !stat && !diff) {
    sections.push("No changes were found. There is nothing to review.");
  }
  const text = sections.join("\n\n");
  return {
    command,
    status,
    stat,
    diff,
    text,
    empty: !status && !stat && !diff,
  };
}

/** Prompt used by `/review`; the turn runs in plan mode so no edits happen. */
export function reviewPrompt(bundle: ReviewBundle): string {
  return [
    "Review the following changes and report findings only. Do not modify files or run commands that change the workspace.",
    "Focus on correctness, security, regressions, missing tests, and maintainability.",
    "Group findings by severity (blocking, important, nit) and cite file and line where possible.",
    "If the changes look sound, say so briefly.",
    "",
    bundle.text,
  ].join("\n");
}
