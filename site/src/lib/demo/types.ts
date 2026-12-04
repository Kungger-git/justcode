export type ThemeName = "justcode" | "midnight" | "mono" | "light" | "terminal";
export type Mode = "plan" | "build";
export type Tone = "info" | "ok" | "warn" | "error";

export type ToolKind =
  | "read"
  | "write"
  | "edit"
  | "multiedit"
  | "apply_patch"
  | "bash"
  | "grep"
  | "glob"
  | "ls"
  | "todo"
  | "webfetch"
  | "task";

export type ToolStatus = "running" | "done" | "error";

export type TodoStatus = "pending" | "in_progress" | "done";

export type TodoItem = {
  text: string;
  status: TodoStatus;
};

/** One call inside a grouped card, e.g. the files read in parallel. */
export type ToolCall = {
  id: string;
  title: string;
  status?: ToolStatus;
  duration?: string;
  lines?: string[];
  numbered?: boolean;
  diff?: { file: string; lines: string[] };
  command?: string;
};

export type Tool = {
  kind: ToolKind;
  title: string;
  duration?: string;
  lines?: string[];
  numbered?: boolean;
  diff?: { file: string; lines: string[] };
  todos?: TodoItem[];
  command?: string;
  status?: ToolStatus;
  /** Grouped calls. When present the card renders one row per call. */
  calls?: ToolCall[];
};

export type Entry =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "assistant"; text: string; streaming?: boolean }
  | { id: string; kind: "reasoning"; text: string; duration?: string }
  | { id: string; kind: "tool"; tool: Tool }
  | { id: string; kind: "notice"; text: string; tone: Tone };

export type PermissionRequest = {
  tool: ToolKind;
  title: string;
  diff?: { file: string; lines: string[] };
  command?: string;
};

export type PermissionChoice = "allow" | "allow-session" | "deny";

export type ModalKind =
  | "help"
  | "models"
  | "sessions"
  | "palette"
  | "rewind"
  | "permission"
  | null;

export type ScenarioStep =
  | { type: "assistant"; text: string; wait?: number }
  | { type: "reasoning"; text: string; duration?: string; wait?: number }
  | { type: "tool"; tool: Tool; wait?: number }
  | { type: "notice"; text: string; tone?: Tone; wait?: number }
  | { type: "permission"; permission: PermissionRequest; wait?: number }
  | { type: "model"; model: string; wait?: number }
  | { type: "mode"; mode: Mode; wait?: number }
  | { type: "clear"; wait?: number };

export type Scenario = {
  id: string;
  keywords: string[];
  steps: ScenarioStep[];
};

export type Checkpoint = {
  id: string;
  label: string;
  detail: string;
  /** Number of transcript entries that survive the rewind. */
  entries: number;
  meta: string;
};

export type QueueChip = { id: string; text: string };
export type PasteChip = { id: string; text: string; lines: number };

export type SearchState = {
  query: string;
  matches: number[];
  current: number;
};

/** A normalized row shown by the shared fuzzy picker. */
export type PickerRow = {
  key: string;
  label: string;
  description?: string;
  meta?: string;
};
