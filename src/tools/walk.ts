import { readdirSync, statSync } from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  "vendor",
  ".idea",
  ".gradle",
  ".cache",
  "coverage",
]);

export interface WalkOptions {
  limit?: number;
  includeHidden?: boolean;
}

export function* walkFiles(root: string, options: WalkOptions = {}): Generator<string> {
  const limit = options.limit ?? 20_000;
  const includeHidden = options.includeHidden ?? false;
  let count = 0;
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (count >= limit) return;
      const name = entry.name;
      if (!includeHidden && name.startsWith(".")) {
        if (name !== ".gitignore" && name !== ".env.example") continue;
      }
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue;
        stack.push(full);
      } else if (entry.isFile()) {
        count++;
        yield full;
      }
    }
  }
}

function expandBraces(pattern: string): string[] {
  const match = /\{([^{}]*)\}/.exec(pattern);
  if (!match) return [pattern];
  const [whole, options] = match;
  return options.split(",").flatMap((option) =>
    expandBraces(pattern.slice(0, match.index) + option + pattern.slice(match.index + whole.length)),
  );
}

export function globToRegExp(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        i++;
        if (pattern[i + 1] === "/") {
          i++;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end === -1) {
        source += "\\[";
      } else {
        source += `[${pattern.slice(i + 1, end).replace(/^!/, "^")}]`;
        i = end;
      }
    } else {
      source += char.replace(/[.+^${}()|\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

export function matchesGlob(relative: string, patterns: string[]): boolean {
  const posix = relative.split(path.sep).join("/");
  const base = path.posix.basename(posix);
  return patterns.some((pattern) => {
    for (const expanded of expandBraces(pattern)) {
      const regex = globToRegExp(expanded.replace(/^\.\//, ""));
      if (regex.test(posix) || (!expanded.includes("/") && regex.test(base))) return true;
    }
    return false;
  });
}
