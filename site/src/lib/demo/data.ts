import type { Mode } from "./types";

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";
export const ENDPOINT = "openrouter.ai/api/v1";
export const CWD = "~/code/justcode";

export const MODELS = [
  {
    id: "deepseek/deepseek-v4.1-flash-1017",
    context: "64k",
    note: "default · paid",
  },
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b:free",
    context: "128k",
    note: "free fallback",
  },
  {
    id: "google/gemma-4-31b-it:free",
    context: "32k",
    note: "free fallback",
  },
  {
    id: "baidu/ernie-5.5-flash-preview:free",
    context: "32k",
    note: "free fallback",
  },
];

export const SESSIONS = [
  { id: "ses_9f3c2a", title: "Fix the retry test", age: "2m ago", tokens: "21.9k" },
  { id: "ses_71b8de", title: "Add rate limiting", age: "1h ago", tokens: "9.2k" },
  { id: "ses_4d0a11", title: "Explain the tool loop", age: "yesterday", tokens: "6.4k" },
  { id: "ses_28ce90", title: "Refactor provider retries", age: "2d ago", tokens: "17.1k" },
];

export const FILES = [
  "README.md",
  "package.json",
  "install.sh",
  "justcode.json",
  "JUSTCODE.md",
  "src/agent.ts",
  "src/provider.ts",
  "src/config.ts",
  "src/session.ts",
  "src/permissions.ts",
  "src/rpc.ts",
  "src/cli.ts",
  "src/tools/edit.ts",
  "src/tools/bash.ts",
  "src/tools/read.ts",
  "tui/src/app.rs",
  "tui/src/ui.rs",
  "tui/src/theme.rs",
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
  { name: "/mode", args: "[name]", description: "default, accept-edits, or plan" },
  { name: "/think", args: "[level]", description: "Reasoning effort: none…max" },
  { name: "/cost", description: "Token totals and estimated context" },
  { name: "/tools", description: "List tools and permission modes" },
  { name: "/commands", description: "List custom Markdown commands" },
  { name: "/connection", description: "Show and re-check the endpoint" },
  { name: "/clear", description: "Clear the transcript" },
  { name: "/exit", description: "Quit" },
];

export const HELP_KEYS: Array<[string, string]> = [
  ["Enter", "send the message"],
  ["Alt+Enter / Ctrl+J", "insert a newline"],
  ["Esc", "close dialog, cancel, or clear"],
  ["Ctrl+C", "cancel, clear, or quit"],
  ["Ctrl+Q", "quit"],
  ["Ctrl+K", "command palette"],
  ["Ctrl+O / Ctrl+S", "model picker / session picker"],
  ["Ctrl+R", "search prompt history"],
  ["Ctrl+G", "edit prompt in $EDITOR"],
  ["Shift+Tab", "cycle default → accept-edits → plan"],
  ["Ctrl+P", "toggle plan mode"],
  ["Ctrl+Y", "toggle reasoning display"],
  ["Ctrl+T", "cycle colour themes"],
  ["Ctrl+L", "clear the transcript"],
  ["Ctrl+E", "expand the most recent tool output"],
  ["PageUp / PageDown", "scroll the transcript"],
];

export const KEYBINDINGS = [
  { group: "General", keys: "Enter", action: "Send the message" },
  { group: "General", keys: "Alt+Enter / Ctrl+J", action: "Insert a newline" },
  { group: "General", keys: "Esc", action: "Close a dialog, cancel a request, or clear the composer" },
  { group: "General", keys: "Ctrl+C", action: "Cancel, clear, or quit" },
  { group: "General", keys: "Ctrl+Q", action: "Quit" },
  { group: "Navigation", keys: "Ctrl+K", action: "Command palette" },
  { group: "Navigation", keys: "Ctrl+O", action: "Model picker" },
  { group: "Navigation", keys: "Ctrl+S", action: "Session picker" },
  { group: "Navigation", keys: "Ctrl+R", action: "Search prompt history" },
  { group: "Navigation", keys: "PageUp / PageDown", action: "Scroll the transcript" },
  { group: "Editing", keys: "Ctrl+G", action: "Edit the prompt in $VISUAL / $EDITOR" },
  { group: "Editing", keys: "@", action: "Attach a workspace file" },
  { group: "Editing", keys: "!", action: "Run a shell command directly" },
  { group: "Editing", keys: "/", action: "Open the slash-command popup" },
  { group: "Modes", keys: "Shift+Tab", action: "Cycle default → accept-edits → plan" },
  { group: "Modes", keys: "Ctrl+P", action: "Toggle plan mode" },
  { group: "Modes", keys: "Ctrl+Y", action: "Toggle reasoning display" },
  { group: "Modes", keys: "Ctrl+T", action: "Cycle colour themes" },
  { group: "View", keys: "Ctrl+L", action: "Clear the transcript" },
  { group: "View", keys: "Ctrl+E", action: "Expand the most recent tool output" },
];

export const CLI_FLAGS = [
  { flag: "justcode", description: "Open the full-screen TUI" },
  { flag: "justcode --cli", description: "Line-oriented interactive REPL" },
  { flag: 'justcode --cli "fix the failing test"', description: "One request, then exit" },
  { flag: 'justcode --cli -p "summarize src"', description: "Print mode: answer on stdout, progress on stderr" },
  { flag: "justcode --cli -c", description: "Continue the latest session in this directory" },
  { flag: "justcode --cli --resume ses_abc123", description: "Resume a specific session" },
  { flag: 'justcode --cli --plan "refactor?"', description: "Start read-only" },
  { flag: 'justcode --cli --accept-edits "fix it"', description: "Auto-approve file writes" },
  { flag: 'justcode --cli -y "format the repo"', description: "Auto-approve tools (careful)" },
  { flag: "justcode -m <provider>/<model>", description: "Choose a model" },
  { flag: "justcode --fallback-model <id>", description: "Add a fallback model (repeatable)" },
  { flag: "justcode --no-auto-fallback", description: "Disable free-model discovery" },
  { flag: "justcode --reasoning-effort high", description: "Set reasoning effort" },
  { flag: "justcode --theme midnight", description: "Select a colour theme" },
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
  { command: "/mode [name]", description: "Set default, accept-edits, or plan" },
  { command: "/commands", description: "List custom Markdown commands" },
  { command: "/cost", description: "Token totals and estimated context" },
  { command: "/init", description: "Generate a JUSTCODE.md for this repository" },
  { command: "/tools", description: "List tools and their permission modes" },
  { command: "/connection", description: "Show and re-check the endpoint" },
  { command: "/verbose", description: "Toggle full tool output" },
  { command: "/reasoning", description: "Toggle the reasoning stream" },
  { command: "/think [level]", description: "Show or set reasoning effort" },
  { command: "/yolo", description: "Toggle auto-approval" },
  { command: "/exit", description: "Quit" },
];

export const MODE_LABELS: Record<Mode, string> = {
  default: "default",
  "accept-edits": "ACCEPT EDITS",
  plan: "PLAN",
  yolo: "YOLO",
};

export const NEXT_MODE: Record<Mode, Mode> = {
  default: "accept-edits",
  "accept-edits": "plan",
  plan: "default",
  yolo: "default",
};

export const EFFORTS = ["none", "minimal", "low", "medium", "high", "max"];
