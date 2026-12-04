import { readdirSync, readFileSync, statSync } from "node:fs";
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

interface IgnoreRule {
  base: string;
  regex: RegExp;
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
}

function loadIgnore(dir: string): IgnoreRule[] {
  let text: string;
  try {
    text = readFileSync(path.join(dir, ".gitignore"), "utf8");
  } catch {
    return [];
  }
  const rules: IgnoreRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith("/")) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    const anchored = line.startsWith("/") || line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    if (!line) continue;
    try {
      rules.push({ base: dir, regex: globToRegExp(line), negated, dirOnly, anchored });
    } catch {
      // An unsupported pattern is skipped rather than breaking the walk.
    }
  }
  return rules;
}

function isIgnored(full: string, isDir: boolean, rules: IgnoreRule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    const relative = path.relative(rule.base, full);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) continue;
    const posix = relative.split(path.sep).join("/");
    const matches =
      rule.regex.test(posix) ||
      (!rule.anchored && rule.regex.test(path.posix.basename(posix)));
    if (matches) ignored = !rule.negated;
  }
  return ignored;
}

export function* walkFiles(root: string, options: WalkOptions = {}): Generator<string> {
  const limit = options.limit ?? 20_000;
  const includeHidden = options.includeHidden ?? false;
  let count = 0;
  const stack: Array<{ dir: string; rules: IgnoreRule[] }> = [
    { dir: root, rules: loadIgnore(root) },
  ];
  while (stack.length > 0) {
    const { dir, rules } = stack.pop() as { dir: string; rules: IgnoreRule[] };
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
      const directory = entry.isDirectory();
      if (isIgnored(full, directory, rules)) continue;
      if (directory) {
        if (SKIP_DIRS.has(name)) continue;
        stack.push({ dir: full, rules: [...rules, ...loadIgnore(full)] });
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
