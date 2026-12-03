import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";

export function tuiExecutableName(platform = process.platform) {
  return platform === "win32" ? "justcode-tui.exe" : "justcode-tui";
}

function executable(file, platform) {
  try {
    if (platform === "win32") return existsSync(file);
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findTui({
  root,
  env = process.env,
  platform = process.platform,
  pathEnv = env.PATH ?? env.Path ?? "",
} = {}) {
  const name = tuiExecutableName(platform);
  const candidates = [
    env.JUSTCODE_TUI,
    path.join(root, "target", "release", name),
    path.join(root, "target", "debug", name),
    path.join(root, "tui", "target", "release", name),
    path.join(root, "tui", "target", "debug", name),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (executable(candidate, platform)) return candidate;
  }

  const delimiter = platform === "win32" ? ";" : ":";
  for (const directory of pathEnv.split(delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, name);
    if (executable(candidate, platform)) return candidate;
  }

  return undefined;
}
