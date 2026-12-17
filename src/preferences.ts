import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { atomicWriteFile } from "./atomic.ts";
import type { ReasoningEffort } from "./config.ts";

export type PreferenceMode = "plan" | "build" | "auto";

/** Runtime choices remembered across sessions, layered over config files. */
export interface Preferences {
  model?: string;
  /** `null` explicitly selects the model default, overriding config files. */
  reasoningEffort?: ReasoningEffort | null;
  mode?: PreferenceMode;
  showReasoning?: boolean;
}

export interface PreferenceOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
}

const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "max"]);
const MODES = new Set(["plan", "build", "auto"]);

export function preferencesPath(options: PreferenceOptions = {}): string {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const root = env.XDG_CONFIG_HOME || path.join(home, ".config");
  return path.join(root, "justcode", "preferences.json");
}

function readObject(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("expected a JSON object");
  }
  return parsed as Record<string, unknown>;
}

/** Load remembered choices. A malformed file is ignored rather than blocking startup. */
export function loadPreferences(options: PreferenceOptions = {}): Preferences {
  let raw: Record<string, unknown>;
  try {
    raw = readObject(preferencesPath(options));
  } catch {
    return {};
  }
  const preferences: Preferences = {};
  if (typeof raw.model === "string" && raw.model.trim()) {
    preferences.model = raw.model.trim();
  }
  if (Object.hasOwn(raw, "reasoningEffort")) {
    const value = raw.reasoningEffort;
    if (value === null || value === "") {
      preferences.reasoningEffort = null;
    } else if (
      typeof value === "string" &&
      EFFORTS.has(value.trim().toLowerCase())
    ) {
      preferences.reasoningEffort = value.trim().toLowerCase() as ReasoningEffort;
    }
  }
  if (typeof raw.mode === "string" && MODES.has(raw.mode)) {
    preferences.mode = raw.mode as PreferenceMode;
  }
  if (typeof raw.showReasoning === "boolean") {
    preferences.showReasoning = raw.showReasoning;
  }
  return preferences;
}

/** Merge changes into preferences.json atomically, preserving unrelated keys. */
export function updatePreferences(
  patch: Preferences,
  options: PreferenceOptions = {},
): void {
  const file = preferencesPath(options);
  const next = { ...readObject(file) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  atomicWriteFile(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}
