import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export type DotEnv = Record<string, string>;

/**
 * Parse a `.env` file. This is deliberately small: no variable expansion and no
 * writes to `process.env`, so secrets stay in the config object.
 */
export function readDotEnv(file: string): DotEnv {
  if (!existsSync(file)) return {};
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return {};
  }

  const values: DotEnv = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if (value.length >= 2) {
      const quote = value[0];
      if ((quote === '"' || quote === "'") && value.endsWith(quote)) {
        value = value.slice(1, -1);
        if (quote === '"') {
          value = value
            .replace(/\\n/g, "\n")
            .replace(/\\r/g, "\r")
            .replace(/\\t/g, "\t")
            .replace(/\\"/g, '"');
        }
        values[key] = value;
        continue;
      }
    }
    // Strip an unquoted trailing comment only when it starts after whitespace.
    const comment = value.search(/\s#/);
    if (comment >= 0) value = value.slice(0, comment).trim();
    values[key] = value;
  }
  return values;
}

/**
 * Values from the home `.env` and then the working directory `.env`.
 * The project file wins over the home file; the real process environment wins
 * over both wherever it is consulted.
 */
export function loadDotEnv(home = homedir(), cwd = process.cwd()): DotEnv {
  return {
    ...readDotEnv(path.join(home, ".env")),
    ...readDotEnv(path.join(cwd, ".env")),
  };
}
