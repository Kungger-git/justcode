import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { walkFiles } from "./tools/walk.ts";

const MAX_FILE_BYTES = 64 * 1024;
const MAX_TOTAL_BYTES = 192 * 1024;
const MAX_FILES = 20;

const LANGUAGES: Record<string, string> = {
  ".bash": "bash",
  ".c": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cs": "csharp",
  ".css": "css",
  ".go": "go",
  ".h": "c",
  ".hpp": "cpp",
  ".html": "html",
  ".java": "java",
  ".js": "javascript",
  ".json": "json",
  ".jsx": "jsx",
  ".kt": "kotlin",
  ".lua": "lua",
  ".md": "markdown",
  ".php": "php",
  ".py": "python",
  ".rb": "ruby",
  ".rs": "rust",
  ".scss": "scss",
  ".sh": "bash",
  ".sql": "sql",
  ".svelte": "svelte",
  ".swift": "swift",
  ".toml": "toml",
  ".ts": "typescript",
  ".tsx": "tsx",
  ".vue": "vue",
  ".xml": "xml",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".zsh": "bash",
};

function languageFor(file: string): string {
  return LANGUAGES[path.extname(file).toLowerCase()] ?? "";
}

function truncateToBytes(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return text;
  return bytes.subarray(0, maxBytes).toString("utf8");
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function readMention(root: string, token: string): { relative: string; content: string } | undefined {
  // Strip punctuation that commonly trails a mention in prose.
  const cleaned = token.replace(/[,;:!?)\]}>'"]+$/g, "");
  if (!cleaned || cleaned.includes("\0")) return undefined;
  const resolved = path.resolve(root, cleaned);
  try {
    // Follow symlinks before the boundary check so a link inside the
    // workspace cannot be used to attach a file outside it.
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(resolved);
    if (!isInside(realRoot, realTarget)) return undefined;
    const info = statSync(realTarget);
    if (!info.isFile()) return undefined;
    const content = readFileSync(realTarget, "utf8");
    if (content.includes("\0")) return undefined;
    return { relative: path.relative(root, resolved).replace(/\\/g, "/"), content };
  } catch {
    return undefined;
  }
}

/**
 * Attach files referenced with `@path` to a prompt. Mentions that do not
 * resolve to a file inside the workspace are left untouched.
 */
export function expandMentions(text: string, cwd: string): string {
  const pattern = /(^|[\s(])@([^\s]+)/g;
  const seen = new Set<string>();
  const attachments: string[] = [];
  let total = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const token = match[2];
    if (seen.size >= MAX_FILES || total >= MAX_TOTAL_BYTES) break;
    const file = readMention(cwd, token);
    if (!file || seen.has(file.relative)) continue;
    seen.add(file.relative);

    let content = file.content;
    let truncated = false;
    if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) {
      content = truncateToBytes(content, MAX_FILE_BYTES);
      truncated = true;
    }
    if (total + Buffer.byteLength(content, "utf8") > MAX_TOTAL_BYTES) {
      content = truncateToBytes(content, Math.max(0, MAX_TOTAL_BYTES - total));
      truncated = true;
    }
    total += Buffer.byteLength(content, "utf8");

    const language = languageFor(file.relative);
    attachments.push(
      `<attached_file path="${file.relative}">\n` +
        `\`\`\`${language}\n${content}${content.endsWith("\n") ? "" : "\n"}\`\`\`\n` +
        (truncated ? "[file truncated]\n" : "") +
        `</attached_file>`,
    );
  }

  if (attachments.length === 0) return text;
  return `${text}\n\n<attached_files>\n${attachments.join("\n")}\n</attached_files>`;
}

/** Return workspace files for the `@` picker. */
export function listFiles(cwd: string, query = "", limit = 5000): string[] {
  const normalized = query.trim().toLowerCase();
  const files = [...walkFiles(cwd, { limit: 20_000, includeHidden: false })]
    .map((file) => path.relative(cwd, file).replace(/\\/g, "/"))
    .filter((file) => file.length > 0 && !file.startsWith(".."));

  if (normalized.length === 0) {
    return files.sort().slice(0, limit);
  }

  const scored: Array<{ file: string; score: number }> = [];
  for (const file of files) {
    const score = fuzzyScore(file.toLowerCase(), normalized);
    if (score !== undefined) scored.push({ file, score });
  }
  scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  return scored.slice(0, limit).map((entry) => entry.file);
}

/** Subsequence match used by the file picker. Higher scores are better. */
export function fuzzyScore(candidate: string, query: string): number | undefined {
  if (query.length === 0) return 0;
  let index = 0;
  let score = 0;
  let streak = 0;
  let previous = -2;
  for (const char of query) {
    const found = candidate.indexOf(char, index);
    if (found === -1) return undefined;
    streak = found === previous + 1 ? streak + 1 : 0;
    score += 1 + streak * 2;
    if (found === 0 || candidate[found - 1] === "/") score += 4;
    previous = found;
    index = found + 1;
  }
  // Prefer shorter, more direct matches.
  score -= Math.min(20, Math.floor(candidate.length / 20));
  return score;
}
