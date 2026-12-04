import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

let resolved: string | null | undefined;

/**
 * Locate ripgrep. A bundled binary (JUSTCODE_RG or the optional
 * @vscode/ripgrep package) is preferred over whatever is on PATH.
 */
export function findRipgrep(): string | undefined {
  if (resolved !== undefined) return resolved ?? undefined;
  const binary = process.platform === "win32" ? "rg.exe" : "rg";
  const candidates = [
    process.env.JUSTCODE_RG,
    path.join(process.cwd(), "node_modules", "@vscode", "ripgrep", "bin", binary),
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "node_modules", "@vscode", "ripgrep", "bin", binary),
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      resolved = candidate;
      return candidate;
    }
  }
  resolved = null;
  return undefined;
}

export interface RgResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Run ripgrep asynchronously. Returns undefined when it is not installed. */
export async function runRipgrep(
  args: string[],
  options: { cwd: string; signal?: AbortSignal },
): Promise<RgResult | undefined> {
  const binary = findRipgrep() ?? "rg";
  try {
    const { stdout, stderr } = await run(binary, args, {
      cwd: options.cwd,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: 20_000,
      signal: options.signal,
    });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    if (typeof failure.code === "number") {
      return {
        stdout: failure.stdout ?? "",
        stderr: failure.stderr ?? "",
        code: failure.code,
      };
    }
    // ENOENT (or another spawn failure) means the fallback walker should run.
    return undefined;
  }
}
