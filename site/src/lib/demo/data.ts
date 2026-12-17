import type { Checkpoint, Mode, ThemeName } from "./types";

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";
export const ENDPOINT = "openrouter.ai/api/v1";
export const CWD = "~/code/justcode";

export const MODELS = [
  {
    id: "deepseek/deepseek-v4.1-flash-1017",
    context: "32k",
    note: "default · paid",
  },
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b:free",
    context: "128k",
    note: "free tier",
  },
  {
    id: "google/gemma-4-31b-it:free",
    context: "128k",
    note: "free tier",
  },
  {
    id: "baidu/ernie-5.5-flash-preview:free",
    context: "64k",
    note: "free tier",
  },
  {
    id: "qwen/qwen3-coder-30b:free",
    context: "262k",
    note: "free tier",
  },
  {
    id: "anthropic/claude-sonnet-4.5",
    context: "200k",
    note: "paid",
  },
];

export const SESSIONS = [
  { id: "ses_9f3c2a", title: "Fix the retry test", age: "2m ago", tokens: "21.9k" },
  { id: "ses_71b8de", title: "Add rate limiting", age: "1h ago", tokens: "9.2k" },
  { id: "ses_4d0a11", title: "Explain the tool loop", age: "yesterday", tokens: "6.4k" },
  { id: "ses_28ce90", title: "Refactor provider retries", age: "2d ago", tokens: "17.1k" },
  { id: "ses_55a0c3", title: "(untitled)", age: "3d ago", tokens: "1.1k" },
];

export const CHECKPOINTS: Checkpoint[] = [
  {
    id: "18",
    label: "#18  auto    Dec 04 12:41",
    detail: "after tests passed",
    meta: "12.4k / 420 out",
    entries: 5,
  },
  {
    id: "17",
    label: "#17  manual  Dec 04 12:20",
    detail: "before refactor",
    meta: "10.1k / 380 out",
    entries: 3,
  },
  {
    id: "16",
    label: "#16  auto    Dec 04 11:58",
    detail: "after provider fix",
    meta: "9.8k / 350 out",
    entries: 1,
  },
  {
    id: "15",
    label: "#15  auto    Dec 04 11:41",
    detail: "session start",
    meta: "0 / 0 out",
    entries: 0,
  },
];

export const FILES = [
  "README.md",
  "package.json",
  "install.sh",
  "justcode.json",
  "JUSTCODE.md",
  "src/agent.ts",
  "src/controller.ts",
  "src/provider.ts",
  "src/config.ts",
  "src/session.ts",
  "src/permissions.ts",
  "src/rpc.ts",
  "src/cli.ts",
  "src/tools/edit.ts",
  "src/tools/bash.ts",
  "src/tools/read.ts",
  "src/tools/apply-patch.ts",
  "tui/src/app.rs",
  "tui/src/app/keymap.rs",
  "tui/src/app/transcript.rs",
  "tui/src/ui.rs",
  "tui/src/theme.rs",
  "tui/schema/protocol.schema.json",
  "test/provider.test.ts",
  "test/agent.test.ts",
  "docs/screenshots/transcript.png",
];

export type Command = {
  name: string;
  args?: string;
  description: string;
};

export const COMMANDS: Command[] = [
  { name: "/help", description: "Show commands and keybindings" },
  { name: "/models", description: "List models advertised by the endpoint" },
  { name: "/model", args: "<id>", description: "Show or set the model" },
  { name: "/sessions", description: "List saved sessions" },
  { name: "/resume", args: "<id>", description: "Switch to a saved session" },
  { name: "/plan", description: "Toggle read-only plan mode" },
  { name: "/mode", args: "[name]", description: "plan or build" },
  { name: "/effort", args: "[level]", description: "Reasoning effort: none…max" },
  { name: "/reasoning", description: "Toggle the reasoning trace" },
  { name: "/cost", description: "Token totals and estimated context" },
  { name: "/compact", description: "Summarize older messages to free context" },
  { name: "/tools", description: "List tools and permission modes" },
  { name: "/commands", description: "List custom Markdown commands" },
  { name: "/review", description: "Review the working tree for bugs" },
  { name: "/init", description: "Write JUSTCODE.md for this repository" },
  { name: "/connection", description: "Show and re-check the endpoint" },
  { name: "/yolo", description: "Toggle auto-approval" },
  { name: "/clear", description: "Clear the transcript" },
  { name: "/exit", description: "Quit" },
];

export const HELP_KEYS: Array<[string, string]> = [
  ["Enter", "send; queue while a turn runs"],
  ["Shift+Enter", "insert a newline"],
  ["Alt+Enter", "steer the running turn"],
  ["Esc", "close a dialog, cancel, or clear"],
  ["Esc Esc", "rewind to a checkpoint"],
  ["Ctrl+C", "cancel, clear, or quit"],
  ["Ctrl+Q", "quit"],
  ["F2", "command palette"],
  ["F3", "model picker"],
  ["F4", "session picker (Ctrl+F forks)"],
  ["Ctrl+F", "search the transcript"],
  ["F1", "this help"],
  ["Alt+R", "search prompt history"],
  ["Alt+G", "edit prompt in $EDITOR"],
  ["Shift+Tab", "toggle Plan / Build mode"],
  ["Alt+Y", "show or hide reasoning"],
  ["Alt+T", "cycle colour themes"],
  ["Alt+M", "toggle mouse capture"],
  ["Alt+E", "expand or collapse a tool card"],
  ["Alt+C", "copy the focused tool output"],
  ["Alt+O", "open the focused tool in $PAGER"],
  ["Alt+Down / Alt+J", "next tool card"],
  ["Alt+Up / Alt+K", "previous tool card"],
  ["Alt+Home / Alt+End", "top or bottom of the transcript"],
  ["PageUp / PageDown", "scroll the transcript"],
];

export const KEYBINDINGS = [
  { group: "General", keys: "Enter", action: "Send the message; queue it while a turn runs" },
  { group: "General", keys: "Shift+Enter", action: "Insert a newline" },
  { group: "General", keys: "Alt+Enter", action: "Steer the running turn" },
  { group: "General", keys: "Esc", action: "Close a dialog, cancel a request, or clear the composer" },
  { group: "General", keys: "Esc Esc", action: "Open the rewind picker" },
  { group: "General", keys: "Ctrl+C", action: "Cancel, clear, or quit" },
  { group: "General", keys: "Ctrl+Q", action: "Quit" },
  { group: "Navigation", keys: "F2 / Ctrl+Shift+P", action: "Command palette" },
  { group: "Navigation", keys: "F3 / Ctrl+Shift+O", action: "Model picker" },
  { group: "Navigation", keys: "F4 / Ctrl+Shift+S", action: "Session picker; Ctrl+F forks the highlighted session" },
  { group: "Navigation", keys: "Ctrl+F / F5", action: "Search the transcript" },
  { group: "Navigation", keys: "F1", action: "Show help" },
  { group: "Navigation", keys: "Alt+R", action: "Search prompt history" },
  { group: "Navigation", keys: "PageUp / PageDown", action: "Scroll the transcript" },
  { group: "Editing", keys: "Alt+G", action: "Edit the prompt in $VISUAL / $EDITOR" },
  { group: "Editing", keys: "@", action: "Attach a workspace file" },
  { group: "Editing", keys: "!", action: "Run a shell command directly" },
  { group: "Editing", keys: "/", action: "Open the slash-command popup" },
  { group: "Modes", keys: "Shift+Tab", action: "Toggle Plan / Build mode" },
  { group: "Modes", keys: "Alt+Y", action: "Show or hide reasoning" },
  { group: "Modes", keys: "Alt+T", action: "Cycle colour themes" },
  { group: "Modes", keys: "Alt+M", action: "Toggle mouse capture" },
  { group: "View", keys: "Alt+E", action: "Expand or collapse the focused tool card" },
  { group: "View", keys: "Alt+C", action: "Copy the focused tool output with OSC 52" },
  { group: "View", keys: "Alt+O", action: "Open the focused tool output in $PAGER" },
  { group: "View", keys: "Alt+Down / Alt+J", action: "Next tool card" },
  { group: "View", keys: "Alt+Up / Alt+K", action: "Previous tool card" },
  { group: "View", keys: "Alt+Home / Alt+End", action: "Jump to the top or bottom" },
];

export const CLI_FLAGS = [
  { flag: "justcode", description: "Open the full-screen TUI" },
  { flag: "justcode --cli", description: "Line-oriented interactive REPL" },
  { flag: 'justcode --cli "fix the failing test"', description: "One request, then exit" },
  { flag: 'justcode --cli -p "summarize src"', description: "Print mode: answer on stdout, progress on stderr" },
  { flag: "justcode --cli -c", description: "Continue the latest session in this directory" },
  { flag: "justcode --cli --resume ses_abc123", description: "Resume a specific session" },
  { flag: 'justcode --cli --plan "refactor?"', description: "Start read-only" },
  { flag: 'justcode --cli --build "fix it"', description: "Start in Build mode; writes and bash ask first" },
  { flag: 'justcode --cli -y "format the repo"', description: "Auto-approve tools (careful)" },
  { flag: "justcode -m <provider>/<model>", description: "Choose a model" },
  { flag: "justcode --reasoning-effort high", description: "Set reasoning effort" },
  { flag: "justcode --theme light", description: "Select a colour theme" },
  { flag: "justcode --no-mouse", description: "Start with mouse capture off" },
];

export const SLASH_COMMANDS = [
  { command: "/help", description: "Show commands and options" },
  { command: "/clear", description: "Clear the current conversation" },
  { command: "/compact", description: "Summarize older messages to free context" },
  { command: "/model [id]", description: "Show or set the model" },
  { command: "/models", description: "List models advertised by the endpoint" },
  { command: "/sessions", description: "List saved sessions" },
  { command: "/resume <id>", description: "Switch to a saved session" },
  { command: "/plan", description: "Toggle read-only plan mode" },
  { command: "/mode [name]", description: "Set plan or build" },
  { command: "/commands", description: "List custom Markdown commands" },
  { command: "/cost", description: "Token totals and estimated context" },
  { command: "/init", description: "Generate a JUSTCODE.md for this repository" },
  { command: "/tools", description: "List tools and their permission modes" },
  { command: "/connection", description: "Show and re-check the endpoint" },
  { command: "/reasoning", description: "Toggle the reasoning stream" },
  { command: "/effort [level]", description: "Show or set reasoning effort" },
  { command: "/yolo", description: "Toggle auto-approval" },
  { command: "/exit", description: "Quit" },
];

export const MODE_LABELS: Record<Mode, string> = {
  plan: "PLAN",
  build: "BUILD",
};

export const NEXT_MODE: Record<Mode, Mode> = {
  plan: "build",
  build: "plan",
};

export const EFFORTS = ["none", "minimal", "low", "medium", "high", "max"];

/** Mirrors Theme::next in tui/src/theme.rs. */
export const NEXT_THEME: Record<ThemeName, ThemeName> = {
  mono: "light",
  light: "terminal",
  terminal: "justcode",
  justcode: "midnight",
  midnight: "mono",
};

export const THEMES: ThemeName[] = ["mono", "light", "terminal", "justcode", "midnight"];

export function isThemeName(value: string | null): value is ThemeName {
  return value !== null && (THEMES as string[]).includes(value);
}
