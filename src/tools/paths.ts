import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export class PathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathError";
  }
}

function expandHome(input: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/")) return path.join(homedir(), input.slice(2));
  return input;
}

function realpathOfNearest(target: string): string {
  let current = target;
  const tail: string[] = [];
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    tail.unshift(path.basename(current));
    current = parent;
  }
  const base = existsSync(current) ? realpathSync(current) : current;
  return path.join(base, ...tail);
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function resolveWorkspacePath(
  cwd: string,
  input: string,
  options: { allowOutside?: boolean; mustExist?: boolean } = {},
): string {
  const expanded = expandHome(input.trim());
  if (expanded.length === 0) throw new PathError("Path must not be empty.");

  const absolute = path.isAbsolute(expanded)
    ? path.normalize(expanded)
    : path.resolve(cwd, expanded);

  const root = realpathOfNearest(cwd);
  const resolved = realpathOfNearest(absolute);

  if (!options.allowOutside && !inside(root, resolved)) {
    throw new PathError(
      `Path "${input}" is outside the workspace (${cwd}). ` +
        "Set \"allowOutsideWorkspace\": true in justcode.json to permit this.",
    );
  }

  if (options.mustExist && !existsSync(resolved)) {
    throw new PathError(`File not found: ${input}`);
  }
  return resolved;
}

export function isRegularFile(target: string): boolean {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}
