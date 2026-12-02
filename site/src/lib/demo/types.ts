export type ThemeName = "justcode" | "midnight" | "mono";
export type Mode = "default" | "accept-edits" | "plan" | "yolo";
export type Tone = "info" | "ok" | "warn" | "error";

export type ToolKind =
  | "read"
  | "write"
  | "edit"
  | "multiedit"
  | "bash"
  | "grep"
  | "glob"
  | "ls"
  | "todo";

export type Tool = {
  kind: ToolKind;
  title: string;
  duration?: string;
  lines?: string[];
  numbered?: boolean;
  diff?: { file: string; lines: string[] };
  todos?: { text: string; done: boolean }[];
  command?: string;
  status?: "running" | "done" | "error";
};

export type Entry =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "assistant"; text: string; streaming?: boolean }
  | { id: string; kind: "reasoning"; text: string }
  | { id: string; kind: "tool"; tool: Tool }
  | { id: string; kind: "notice"; text: string; tone: Tone };

export type PermissionRequest = {
  tool: ToolKind;
  title: string;
  diff?: { file: string; lines: string[] };
  command?: string;
};

export type PermissionChoice = "allow" | "allow-session" | "deny";

export type ModalKind = "help" | "models" | "sessions" | "palette" | "permission" | null;

export type ScenarioStep =
  | { type: "assistant"; text: string; wait?: number }
  | { type: "reasoning"; text: string; wait?: number }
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
