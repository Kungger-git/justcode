# justcode

A terminal coding assistant with a full-screen Rust TUI and a small, dependency-free
Node agent. It speaks the OpenAI chat-completions API, plus the Anthropic Messages and
OpenAI Responses APIs, so it works with any compatible endpoint — a hosted gateway, a
local vLLM/SGLang/llama.cpp server, or anything else that implements streaming tool calls.

There is no account system, no login, and no credential database. justcode only needs a
base URL, a model id, and optionally an API key. Out of the box it uses OpenRouter's free
models and reads `OPENROUTER_KEY` from `~/.env`.

```bash
justcode                     # full-screen TUI
justcode --cli               # the original line-oriented CLI
justcode --cli "fix the failing test"
```

![justcode TUI showing a fix, an inline diff, and a passing test run](docs/screenshots/transcript.png)

## Features

- Full-screen ratatui interface: header, scrollable transcript with Markdown, tool cards
  with inline diffs, auto-growing composer, status bar, and modal dialogs.
- Composer conveniences: `@file` attachments with fuzzy completion, `!command` shell mode,
  reverse history search, `$EDITOR` integration, and Markdown slash commands.
- Streaming responses, reasoning display, tool calling, permission prompts, sessions,
  context compaction, and plan/build/auto modes. Auto mode asks a small model to
  classify each tool call and only auto-approves low-risk actions.
- A bash sandbox using bubblewrap on Linux and Seatbelt on macOS. It confines commands
  to the workspace by default; Windows runs commands unsandboxed.
- Lazy LSP diagnostics after edits, custom read-only subagents in `.justcode/agents/*.md`,
  and git worktrees with a `/review` command.
- An ACP server (`--acp`) so Zed, JetBrains, and other Agent Client Protocol editors can
  drive justcode, plus an opt-in inline TUI mode that keeps output in terminal scrollback.
- Provider adapters for OpenAI chat-completions, Anthropic Messages, and the OpenAI
  Responses API, selected from the base URL or with `provider` in config.
- A model registry built from `/models`: context window, output limits, pricing
  (including cache prices), and capabilities such as tools, vision, and reasoning.
- OpenRouter defaults: `deepseek/deepseek-v4.1-flash-1017`, with the API key read from
  `OPENROUTER_KEY` in `~/.env`.
- Tools: `read`, `write`, `edit`, `multiedit`, `apply_patch`, `bash`, `bash_output`,
  `bash_kill`, `webfetch`, optional `websearch`, `grep`, `glob`, `ls`, `todo`,
  `ask_user`, `skill`, and an optional read-only `task` subagent.
- Hooks, `SKILL.md` skills, MCP servers, post-edit checks, and permission patterns such as
  `bash(npm test*)`.
- Ordered fallback chains for provider failures and repeated tool failures, with optional
  behavioral escalation to a stronger model.
- Optional cross-family critic at plan and test checkpoints, tool-call repair for open
  models, hard session/turn/daily spend caps with up-front estimates, and a `/goal` loop
  driven by an independent judge model.
- sha256-anchored reads and edits, plus package-existence checks before installs and new
  imports.
- Sessions and input history persist between runs in SQLite.
- No app-imposed message caps or paywalls; spend caps are opt-in.

## Requirements

- Node.js **22.18+** (Node 26 recommended). The agent runs the TypeScript sources directly.
- Rust **1.88+** and Cargo for the TUI. The Node CLI works without Rust.
- Optional: `rg` (ripgrep) for faster content search.

## Install

```bash
git clone <this repo> justcode
cd justcode

cargo build --release --manifest-path tui/Cargo.toml
npm link                 # or: ./install.sh
```

`install.sh` builds the release TUI and symlinks `justcode` (and, when built,
`justcode-tui`) into `~/.local/bin` by default.

## Connecting to a model

justcode defaults to OpenRouter, using DeepSeek V4.1 Flash:

- Base URL: `https://openrouter.ai/api/v1`
- Model: `deepseek/deepseek-v4.1-flash-1017`

This model is paid (roughly $0.02 per million input tokens and $0.20 per million output
tokens). Pick a different model with `--model`, `/model`, or the TUI picker if it is
unavailable.

Put the key in `~/.env`:

```bash
OPENROUTER_KEY=sk-or-v1-...
```

Then run `justcode`. `OPENROUTER_API_KEY` is accepted as an alias. The key is only used
when the endpoint is OpenRouter, and it is never written into `process.env`, so commands run
by the agent cannot inherit it from the environment.

Configuration is resolved in this order (later wins):

1. Built-in defaults: `https://openrouter.ai/api/v1` and
   `deepseek/deepseek-v4.1-flash-1017`.
2. `~/.config/justcode/config.json` (or `$XDG_CONFIG_HOME/justcode/config.json`).
3. `justcode.json` in the working directory.
4. Remembered runtime choices in `~/.config/justcode/preferences.json` (model, effort, approval
   mode, and reasoning visibility).
5. `~/.env`, then `./.env` (the project file wins; real environment variables win over both).
6. Environment variables.
7. Command-line flags.

| Setting | Flag | Environment | Config key |
| --- | --- | --- | --- |
| Base URL | `--base-url` | `JUSTCODE_BASE_URL` | `baseUrl` |
| Model | `-m`, `--model` | `JUSTCODE_MODEL` | `model` |
| API key | `--api-key` | `JUSTCODE_API_KEY` | `apiKey` |
| OpenRouter key | — | `OPENROUTER_KEY`, `OPENROUTER_API_KEY` | — |

Key precedence: `--api-key` > `JUSTCODE_API_KEY` > config `apiKey` > `OPENROUTER_KEY`
from `.env`.

The key is optional for local endpoints. When it is empty, justcode sends no
`Authorization` header at all. The TUI header shows whether a key is configured and whether
the endpoint is reachable.

### Examples

Default OpenRouter setup:

```bash
justcode
justcode --cli "fix the failing test"
```

Explicit model or paid model:

```bash
justcode -m deepseek/deepseek-v4.1-flash-1017
justcode -m <provider>/<model-id>
```

Local server, no key:

```bash
JUSTCODE_BASE_URL=http://127.0.0.1:8000/v1 justcode --cli -m local-model -y "hello"
```

### Local runai models

If you use [runai](https://canirun.ai/runai/), justcode automatically discovers every
`*.gguf` file in `$RUNAI_MODEL_DIR` (default `~/.runai/models`) and lists it alongside the
remote models in `/models` and the TUI picker. Selecting a local model switches justcode to
`http://127.0.0.1:$RUNAI_PORT/v1` (default port `11435`), using `RUNAI_API_KEY` when set and
never sending an OpenRouter key to the local server.

```bash
justcode -m qwen3.5-4b
justcode --cli -m qwen3.5-4b -y "hello"
```

If the runai API is not already running, justcode starts it with
`runai serve --detach --model <path>`. Local models use the server's `RUNAI_CONTEXT_SIZE`
(default `4096`) and `RUNAI_MAX_TOKENS` (default `2048`) limits. Because runai does not
support native OpenAI tool calling, justcode adds a compact text tool-call prompt, trims
long project instructions, and converts tool history into runai's `system`/`user`/`assistant`
format. justcode also clamps `max_tokens` so the prompt and answer fit the context window.

Pick a GGUF that fits the machine's RAM/VRAM. runai closes requests that produce no output
for 120 seconds; a model that spills into swap may time out before its first token. Use a
smaller quantized model or raise `RUNAI_MAX_TOKENS`/`RUNAI_CONTEXT_SIZE` only when the
hardware can support it.

Configure discovery with `localModels` in `justcode.json` or the environment:

| Setting | Environment | Config key | Default |
| --- | --- | --- | --- |
| Enable local models | `JUSTCODE_LOCAL_MODELS=0` | `localModels.enabled` | `true` |
| Start runai automatically | `JUSTCODE_LOCAL_AUTOSERVE=0` | `localModels.autoServe` | `true` |
| Model directory | `JUSTCODE_LOCAL_MODEL_DIR`, `RUNAI_MODEL_DIR` | `localModels.dir` | `~/.runai/models` |

If the endpoint returns 401 or 403, set `apiKey`/`--api-key`, or point justcode at an
endpoint that does not require authentication.

### Reasoning effort

Reasoning models such as DeepSeek V4.1 trade latency and cost for more thinking. Choose
the effort with a flag, an environment variable, or at runtime:

```bash
justcode --reasoning-effort high
JUSTCODE_REASONING_EFFORT=low justcode
```

Inside the TUI, `/effort` opens a picker with the current level marked, while `/effort <level>`
sets it directly in either interface: `none`, `minimal`, `low`, `medium`, `high`, or `max`.
`off` is an alias for `none`, and `auto` (or `default`) resets to the model default.
`/reasoning` is separate: it only controls whether the reasoning text is displayed.

## TUI

`justcode` opens the full-screen interface. It starts immediately and checks the endpoint
in the background; the connection dot in the header turns green when `/models` responds.

The composer keeps its full readline/emacs keymap (`Ctrl+A`, `Ctrl+E`, `Ctrl+K`,
`Ctrl+U`, `Ctrl+W`, `Ctrl+Y`, …). Global actions use function keys and `Alt`
chords so they never shadow text editing.

| Key | Action |
| --- | --- |
| `Enter` | send the message; while a turn runs, queue it for the next turn |
| `Shift+Enter` | insert a newline (requires keyboard enhancement, enabled when available) |
| `Alt+Enter` | steer the running turn |
| `Esc` | close a dialog, cancel a request, or clear the composer |
| `Esc Esc` | open the rewind picker |
| `Ctrl+C` | cancel, clear, or quit |
| `Ctrl+Q` | quit |
| `Ctrl+Shift+P` / `F2` | command palette |
| `Ctrl+Shift+O` / `F3` | model picker |
| `Ctrl+Shift+S` / `F4` | session picker (`Ctrl+F` forks the highlighted session) |
| `Ctrl+F` / `F5` | search the transcript |
| `F1` | show the help dialog |
| `Alt+R` | search prompt history |
| `Alt+G` | edit the prompt in `$VISUAL` / `$EDITOR` |
| `Shift+Tab` | toggle Plan / Build mode |
| `Alt+Y` | show or hide reasoning |
| `Alt+T` | cycle colour themes |
| `Alt+M` | toggle mouse capture |
| `Alt+E` | expand or collapse the selected tool card |
| `Alt+C` | copy the selected tool output with OSC 52 |
| `Alt+O` | open the selected tool output in `$PAGER` |
| `Alt+Down` / `Alt+J` | next tool card |
| `Alt+Up` / `Alt+K` | previous tool card |
| `Alt+Home` / `Alt+End` | jump to the top or bottom of the transcript |
| `PageUp` / `PageDown`, mouse wheel | scroll the transcript |

Bindings can be overridden in `~/.config/justcode/keybindings.json` and, per project, in
`.justcode/keybindings.json` (the project file wins). The generated file lists every action
and its default chord, for example `{"palette": ["ctrl+shift+p", "f2"]}`. Unknown actions and
malformed chords are ignored.

Type `/` to open the slash-command popup, `@` to attach a workspace file, or `!` to run a
shell command directly. While a turn is running, `Enter` queues the message (shown as a chip
above the composer) and `Alt+Enter` steers the active turn at its next tool boundary; queued
messages run automatically in order. Permission dialogs preview the exact file diff or shell command and
offer allow once, allow for the session, or deny. When a turn finishes while the terminal is
unfocused, justcode sends a desktop notification (`notify-send`, with an OSC fallback).

The status bar shows the current mode (`PLAN`, `BUILD`, `YOLO`, reasoning effort), the
git branch with `*` when tracked files have changes, and an estimated session cost when
`pricing` is configured.

### Custom commands

Markdown files under `~/.config/justcode/commands/` or `./.justcode/commands/` become slash
commands. Nested folders become names such as `/team/review`.

```markdown
---
description: Review a change for bugs and missing tests
model: deepseek/deepseek-v4.1-flash-1017
---

Review $ARGUMENTS. Report bugs first, then missing tests.
```

`$ARGUMENTS`, `$1`…`$9`, and `$@` are replaced; if the template contains no placeholder the
arguments are appended. `model` is optional: when present, that command runs with the named
model and then returns to the previous one. Project commands shadow global commands with the
same name. Use `/commands` to list what was discovered.

`@path` mentions attach the file's contents to the prompt (up to 64 KiB per file and 192 KiB
total, workspace only). The `@` popup ranks files with a fuzzy match.

| | |
| --- | --- |
| ![Model picker](docs/screenshots/models.png) | ![Permission dialog with a diff preview](docs/screenshots/permission.png) |
| Model picker (`F3`) | Permission dialog with a diff preview |
| ![Session picker](docs/screenshots/sessions.png) | ![Slash-command popup](docs/screenshots/commands.png) |
| Session picker (`F4`) | Slash-command popup |
| ![Transcript search](docs/screenshots/search.png) | ![Rewind picker](docs/screenshots/rewind.png) |
| Transcript search (`Ctrl+F`) | Rewind picker (`Esc Esc`) |
| ![Light theme](docs/screenshots/light.png) | ![Help dialog listing keys and the active connection](docs/screenshots/help.png) |
| Light theme (`Alt+T`) | Help dialog and connection status |

Themes: `mono` (default, monochrome chrome with colored accents), `justcode`, `midnight`,
`light` for bright terminals, and `terminal`, which leaves colours to your emulator. Select
one with `--theme` or cycle with `Alt+T`; the choice is saved to
`~/.config/justcode/config.json`. The last model, reasoning effort, approval mode
(`plan`, `build`, or `auto`), and reasoning visibility are remembered in
`~/.config/justcode/preferences.json`. Explicit environment variables and command-line flags
override those remembered choices for that run.

Backend selection can be overridden with `--backend <path/to/src/rpc.ts>` or
`JUSTCODE_BACKEND`. `JUSTCODE_TUI` selects the TUI binary for the `justcode` launcher.

## CLI

`justcode --cli` runs the line-oriented interface. It accepts the same connection flags
plus:

```bash
justcode --cli                         # interactive REPL
justcode --cli "fix the failing test"  # one request, then exit
justcode --cli -p "summarize src"      # print mode: answer on stdout, progress on stderr
justcode --cli -c                      # continue the latest session in this directory
justcode --cli --resume ses_abc123     # resume a specific session
justcode --cli --plan "refactor?"      # start read-only (the default)
justcode --cli --build "fix it"        # allow writes and commands after approval
justcode --cli --auto "run the tests"  # classify and auto-approve low-risk calls
justcode --cli -y "format the repo"    # auto-approve tools (careful)
justcode --cli --worktree feature      # start in a named git worktree
justcode --cli -p --output-format json "summarize src"
justcode --cli -p --output-format stream-json "explain this repository"
```

`--output-format json` prints exactly one JSON result object; `stream-json` prints one JSON
event per line and ends with the same result object. Both imply print mode. In machine mode
nothing except protocol objects reaches stdout, diagnostics go to stderr, and permission
prompts are denied unless you pass `-y` (or set permissions to `allow`).

Other flags: `--verbose`, `--reasoning`, `--reasoning-effort <level>`, `--build`,
`--auto`, `--worktree <name>`, `--acp`, `--list`, `-h/--help`, `-v/--version`.
The TUI adds `--inline`; see [Inline mode](#inline-mode).

### Slash commands

| Command | Description |
| --- | --- |
| `/help` | show commands and options |
| `/clear` | clear the current conversation |
| `/compact` | summarize older messages to free context |
| `/model [id]` | show or set the model |
| `/models` | list models advertised by the endpoint |
| `/sessions` | list saved sessions |
| `/resume <id>` | switch to a saved session |
| `/plan` | toggle read-only plan mode |
| `/auto` | toggle auto-approval classification |
| `/mode [name]` | set `plan`, `build`, or `auto` |
| `/agents` | list custom subagents |
| `/worktree` | list, create, remove, or switch git worktrees |
| `/review [staged\|base <ref>]` | review changes in a temporary plan-mode turn |
| `/commands` | list custom Markdown commands |
| `/cost` | token totals, estimated cost, budget, and recent turns |
| `/budget [session\|turn\|daily] [usd\|off]` | show or set hard spend caps |
| `/fallback [model...\|off]` | show or set the model fallback chain |
| `/critic [model\|off]` | show or set the independent critic |
| `/goal [objective\|stop\|model <id>]` | start, inspect, or stop an autonomous judged goal |
| `/context` | context token breakdown by system, messages, and tool schemas |
| `/btw <question>` | ask a side question without adding it to history |
| `/rename <title>` | rename the current session |
| `/delete [id]` | delete a session |
| `/export [path]` | export a session to Markdown |
| `/audit [n]` | show recent audit entries for this session |
| `/checkpoints [n]` | list automatic and manual checkpoints |
| `/checkpoint [label]` | create a manual checkpoint |
| `/rewind <id>` | restore a checkpoint's conversation and files |
| `/init` | generate a `JUSTCODE.md` for this repository |
| `/tools` | list tools and their permission modes |
| `/skills` | list installed `SKILL.md` skills |
| `/ps` | list background shell jobs |
| `/mcp` | show configured MCP servers and their tools; pass `enable` or `disable` plus a server and tool to toggle one |
| `/connection` | show and re-check the endpoint |
| `/verbose` | toggle full tool output |
| `/reasoning` | toggle the reasoning stream |
| `/effort [level]` | pick or set reasoning effort (none, minimal, low, medium, high, max) |
| `/yolo` | toggle auto-approval |
| `/exit` | quit |

In the CLI, `Ctrl+C` cancels the running request; press it twice at the prompt to exit.
Multi-line input: end a line with `\`. Prefix a line with `!` to run a shell command, and
use `@path` to attach a file. `Ctrl+R` at the prompt opens readline's history search.
Custom commands discovered from the same directories work as `/name arguments`.

## Tools and permissions

| Tool | Purpose | Default permission |
| --- | --- | --- |
| `read` | read files (or images for vision models) with line numbers and sha256 anchors | allow |
| `write` | create or overwrite a file; accepts `expectedHash` | ask |
| `edit` | exact-string replacement with a diff; accepts `expectedHash` | ask |
| `multiedit` | several replacements in one file; accepts `expectedHash` | ask |
| `apply_patch` | add, update, and delete multiple files atomically; accepts `expectedHashes` | ask |
| `bash` | run a shell command; `run_in_background` starts a job | ask |
| `bash_output` | read output from a background job | allow |
| `bash_kill` | stop a background job | ask |
| `grep` | search file contents | allow |
| `glob` | find files by pattern | allow |
| `ls` | list a directory | allow |
| `webfetch` | fetch a public URL and return readable text | allow |
| `websearch` | search the web (requires `websearch` config) | allow |
| `todo` | keep a short task list | allow |
| `ask_user` | ask a multiple-choice question, including in plan mode | allow |
| `skill` | load a `SKILL.md`'s full instructions | allow |
| `task` | run a read-only subagent, optionally a named custom agent | allow |
| `mcp__*` | tools exposed by configured MCP servers | from MCP annotations |

When a tool needs approval you can allow it once, allow it for the session, or deny it.
Credential-looking paths (`.env*`, `*.pem`, `.ssh/*`, `id_rsa`, `id_ed25519`) are denied
by default, including nested paths, even with `--yolo`.
justcode starts in Plan mode, which blocks every non-read-only tool. Switch to Build mode
(`--build`, `/mode build`, or `Shift+Tab`) to let writes, edits, and bash ask first.
Auto mode (`--auto`, `/auto`, or `/mode auto`) sends each candidate call to the configured
small model; only calls at or below the risk threshold run without a prompt. Classifier
errors, timeouts, and malformed replies fail closed and ask. `--yolo` (or `/yolo`) skips
prompts entirely.

Bash commands are sandboxed by default. On Linux justcode uses `bwrap` (bubblewrap) and on
macOS `sandbox-exec`; the workspace is writable, the rest of the filesystem is read-only,
and network access follows `sandbox.network`. If no helper is installed, `auto` mode runs
the command unsandboxed and shows a one-time notice, while `required` refuses to run it.
**Windows is unsandboxed.** See [Security](/wiki/security/) for the exact policy.

Session approval is narrow: allowing `bash` records the command prefix you actually ran
(for example `npm test*`) instead of allowing every shell command. Permission patterns can
also be configured directly:

```json
{
  "permissions": {
    "bash(npm test*)": "allow",
    "bash(git status)": "allow",
    "write(docs/*)": "deny",
    "read": "allow"
  }
}
```

Every segment of a chained command must match before a wildcard rule applies, and wildcards
never cover `$(...)`, backticks, or redirections. The `permissionRules` array accepts the
same data as `{ "tool": "bash", "pattern": "npm test*", "mode": "allow" }`.

Writes are atomic, and `edit`, `multiedit`, and `apply_patch` refuse to run when the file was
not read first or has changed since it was read. `read` also returns a sha256 anchor; pass it
as `expectedHash` (or a `region` anchor for a line range) to prove the edit targets the exact
version that was read. Provide `run_in_background: true` to `bash` to start long-running
servers; use `bash_output` (with an optional `wait` in milliseconds) and `bash_kill`, or `/ps`
in the CLI/TUI.

Before a package install runs, justcode asks the package registry whether each package
exists. Missing packages block the command by default; network failures only warn. Newly
added imports in `edit`, `multiedit`, `write`, and `apply_patch` are checked the same way,
but only warn by default. Configure this with `packageCheck`.

## Custom subagents

Drop Markdown files in `.justcode/agents/` (project) or the justcode config directory
(global). The file name is the agent name; nested folders become `folder/name`. Project
agents override global ones. Frontmatter is optional:

```markdown
---
description: Reviews a diff for correctness and security issues
model: deepseek/deepseek-v4.1-flash-1017
tools: read, grep, glob
concurrency: 2
max_iterations: 12
---

You are a careful reviewer. Report findings only; never edit files.
```

The `task` tool accepts an `agent` parameter to pick one of these definitions. Custom
agents are read-only in this version: `tools` selects from the read-only tool set, and
`concurrency` caps how many instances of that agent may run at once. `/agents` lists what
was discovered.

## Worktrees and review

`/worktree` lists the repository's worktrees; `/worktree new <name>` creates one on a
`justcode/<name>` branch, `/worktree switch <name>` changes the controller's working
directory, and `/worktree remove <name>` refuses to discard uncommitted work unless you
pass `--force`. Start directly in one with `justcode --worktree <name>`.

`/review` collects staged or unstaged changes, excludes lock files and build output, and
runs one review turn in a temporary plan mode. The previous mode is restored afterward.
Use `/review staged` for the index or `/review base <ref>` for a merge-base diff.

## Editor integration (ACP)

`justcode --acp` starts an [Agent Client Protocol](https://agentclientprotocol.com/)
server that speaks newline-delimited JSON-RPC 2.0 over stdio. Point Zed, JetBrains, or
another ACP client at the `justcode` binary with `--acp`. For Zed, add an entry to
`settings.json`:

```json
{
  "agent_servers": {
    "justcode": { "command": "justcode", "args": ["--acp"] }
  }
}
```

JetBrains AI Assistant can register the same command as an external ACP agent. Sessions
support `initialize`,
`session/new`, `session/load`, `session/prompt`, `session/cancel`, `session/set_mode`,
and `session/close`. Streamed text, reasoning, tool calls, and tool results arrive as
`session/update` notifications; permission prompts use `session/request_permission`.
Only JSON-RPC goes to stdout, so the server is safe to embed.

## Inline mode

`justcode --inline` (or `JUSTCODE_INLINE=1`) uses an inline viewport instead of the
alternate screen. Finished transcript entries are written into normal terminal scrollback,
while the composer and the currently streaming entry stay live. This is useful in
terminals where you want to keep justcode's output alongside other commands.

## Hooks, skills, MCP, and checks

**Hooks** run a shell command around lifecycle events. Exit code 2 blocks the action
(`PreToolUse`, `UserPromptSubmit`, `Stop`, `PreCompact`); any other non-zero exit is shown as
an advisory. The hook receives a JSON payload on stdin plus `JUSTCODE_HOOK`,
`JUSTCODE_TOOL`, `JUSTCODE_CWD`, and `JUSTCODE_SESSION_ID`. Events are `PreToolUse`,
`PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`, and `PreCompact`; an optional
`matcher` is a regular expression over the tool name.

**Skills** are Markdown files with YAML frontmatter named `SKILL.md`. They are discovered
under `~/.config/justcode/skills/`, `./.justcode/skills/`, and any `skillsDirs` entries.
The system prompt lists each skill's name and description; the model calls the `skill` tool
to load the full instructions.

```markdown
---
name: code-review
description: Review a change for bugs and missing tests
allowed-tools: read, grep, bash
---

Read the diff, then report concrete problems first.
```

**MCP servers** can be started over stdio or HTTP. They are discovered lazily on the first
turn. When a server exposes more tools than `mcpToolSearchThreshold`, only matching tools
are exposed and the model can call `tool_search` to activate more.

**Post-edit checks** run configured commands after a successful file change, optionally
filtered by globs. A failed check is returned to the model as a tool error so it can fix the
problem.

```json
{
  "postEditChecks": [
    { "name": "types", "command": "npm run check", "globs": ["src/**/*.ts"] },
    { "name": "tests", "command": "npm test", "globs": ["test/**/*.ts"], "timeoutMs": 300000 }
  ]
}
```

## Audit log and checkpoints

Every session writes an append-only JSONL audit log to
`~/.local/share/justcode/audit/<session-id>.jsonl`. Entries record prompts, tool
decisions, permission answers, command runs, and mode changes. File bodies and
tool output are never written: writes and edits are reduced to paths, sizes, and
hashes, and secret-looking keys and values are redacted. Set `JUSTCODE_AUDIT=0`
to disable logging. Use `/audit [n]` to view recent entries.

justcode creates a checkpoint automatically before each turn, plus a manual one
on `/checkpoint`. Checkpoints snapshot the conversation, token totals, todos, and
the pre-edit contents of files changed by `write`, `edit`, and `multiedit`.
`/rewind <id>` restores that state and creates a pre-rewind checkpoint first, so
the rewind itself can be undone. In a clean git repository, tracked and new
untracked changes made by `bash` are reverted too; otherwise checkpoints are
marked partial. File snapshots are content-addressed under
`~/.local/share/justcode/checkpoints/blobs/`.

## Configuration

```json
{
  "model": "deepseek/deepseek-v4.1-flash-1017",
  "baseUrl": "https://openrouter.ai/api/v1",
  "apiKey": "",
  "provider": "openai-chat",
  "maxTokens": 8192,
  "temperature": 0.2,
  "contextWindow": 200000,
  "compactAt": 0.8,
  "maxRetries": 4,
  "yolo": false,
  "allowOutsideWorkspace": false,
  "showReasoning": false,
  "reasoningEffort": "high",
  "roundTripReasoning": true,
  "smallModel": "deepseek/deepseek-v4.1-flash-1017",
  "fallback": {
    "chain": ["openai/gpt-4.1", "anthropic/claude-sonnet-4"],
    "escalateAfter": 2,
    "onProviderError": true,
    "onToolFailure": true,
    "onCheckFailure": true,
    "onCriticBlock": true,
    "sticky": false,
    "maxEscalations": 3
  },
  "critic": {
    "enabled": false,
    "model": "anthropic/claude-sonnet-4",
    "on": ["plan", "tests"],
    "tests": "failures",
    "blockSeverity": "high",
    "maxRounds": 1,
    "timeoutMs": 60000,
    "allowSameFamily": false
  },
  "toolRepair": {
    "enabled": true,
    "parseTextCalls": true,
    "validateArguments": true,
    "nudgeRetries": 2
  },
  "budget": {
    "sessionUsd": null,
    "turnUsd": null,
    "dailyUsd": null,
    "estimate": "max",
    "expectedOutputTokens": null,
    "unknownPricing": "block",
    "reserve": true
  },
  "goal": {
    "judgeModel": "openai/gpt-4.1",
    "judgeProfile": null,
    "maxIterations": 8,
    "maxStall": 3,
    "loopWindow": 4,
    "judgeTimeoutMs": 60000,
    "allowSameFamily": false
  },
  "packageCheck": {
    "enabled": true,
    "installMode": "block",
    "importMode": "warn",
    "timeoutMs": 5000,
    "cacheTtlMs": 86400000,
    "onNetworkError": "warn",
    "registries": {}
  },
  "pricing": { "input": 0.02, "output": 0.2, "cacheRead": 0.002 },
  "profiles": {
    "work": {
      "baseUrl": "https://work.example/v1",
      "apiKey": "",
      "model": "work-model",
      "provider": "anthropic"
    }
  },
  "profile": "work",
  "bell": false,
  "autoApprove": {
    "model": "deepseek/deepseek-v4.1-flash-1017",
    "timeoutMs": 4000,
    "maxRisk": "low",
    "tools": ["bash"]
  },
  "sandbox": { "mode": "auto", "network": true, "writablePaths": [] },
  "lsp": { "enabled": true, "timeoutMs": 1500, "servers": {} },
  "agents": { "maxConcurrency": 4, "dirs": ["./team-agents"] },
  "worktree": { "dir": "", "branchPrefix": "justcode/" },
  "permissions": {
    "read": "allow",
    "glob": "allow",
    "grep": "allow",
    "ls": "allow",
    "todo": "allow",
    "write": "ask",
    "edit": "ask",
    "multiedit": "ask",
    "bash": "ask",
    "bash(npm test*)": "allow"
  },
  "mcpToolSearchThreshold": 20,
  "mcpServers": {
    "docs": {
      "transport": "stdio",
      "command": "docs-mcp",
      "args": ["--stdio"],
      "enabledTools": ["search", "read"],
      "disabledTools": ["delete_page"]
    },
    "remote": { "transport": "http", "url": "https://example.test/mcp" }
  },
  "hooks": [
    { "event": "PreToolUse", "matcher": "write", "command": "team-lint-hook" }
  ],
  "postEditChecks": [
    { "name": "types", "command": "npm run check", "globs": ["src/**/*.ts"] }
  ],
  "skillsDirs": ["./team-skills"],
  "websearch": { "provider": "tavily", "apiKey": "" }
}
```

`provider` forces a protocol (`openai-chat`, `anthropic`, `openai-responses`); otherwise it
is inferred from the base URL, with `openai-chat` as the fallback. `roundTripReasoning`
controls whether provider reasoning blocks are sent back on follow-up tool turns.
`smallModel` is used by the `task` subagent when set.

`fallback.chain` is ordered weakest to strongest. A request moves to the next model only
when the provider fails before emitting any output; repeated tool/check failures, loops, or
a blocking critic can escalate behaviorally after `escalateAfter` consecutive failures.
The chain is empty by default, so no fallback happens until you configure one. `sticky`
keeps the escalated model for later turns instead of restoring the base model at turn end.

`critic.enabled` requires `critic.model` from a different family than the active model
unless `allowSameFamily` is true. It reviews plans (in plan mode) and test checkpoints;
`tests: "failures"` only reviews failed runs. `blockSeverity` controls whether medium or
high findings stop the turn and trigger escalation. Critic failures are advisory.

`toolRepair` accepts tool calls that open models emit as text (`<tool_call>`, `<function>`,
JSON fences, or embedded objects), repairs common JSON mistakes, validates arguments
against each tool's schema, and sends a bounded correction prompt when a call is malformed.

`budget` caps are opt-in and disabled when unset. Before each request justcode estimates
the worst-case cost across the fallback chain (`estimate: "max"`) and reserves it, so
concurrent subagents cannot collectively overshoot. With a cap set and unknown pricing,
the request is blocked by default; set `unknownPricing` to `"warn"` or `"allow"` to relax
that. Daily spend is stored in `$XDG_DATA_HOME/justcode/budget.json`.

`goal` drives `/goal`: the judge model must differ from the active model family unless
`allowSameFamily` is true. The loop stops after `maxIterations`, when the judge reports no
progress for `maxStall` rounds, or when the same blocker repeats. Goal state is saved with
the session.

`packageCheck` queries npm, PyPI, crates.io, the Go proxy, RubyGems, Packagist, or NuGet
before installs and new imports. `registries` overrides a base URL per ecosystem. Install
checks block missing packages by default; import checks only warn. `onNetworkError`
controls what happens when a registry cannot be reached.

`autoApprove.model` defaults to `smallModel` and then the active model. `maxRisk` is the
highest risk level that may run without a prompt (`low` by default); `tools` limits which
ask-level tools the classifier sees. `sandbox.mode` is `auto`, `required`, or `off`, and
`writablePaths` adds extra writable locations. `lsp.servers` adds or overrides language
servers. `agents.dirs` adds directories of custom agent Markdown files, and `worktree.dir`
moves created worktrees out of the data directory.

`profiles` names endpoint/key/model bundles. Select one with `--profile <name>`,
`-P <name>`, or `JUSTCODE_PROFILE`; `profile` applies one by default. Individual
`--model`, `--base-url`, and `--api-key` flags override the selected profile. Set `bell`
to `true` (or `JUSTCODE_BELL=1`) to ring the terminal bell when a notification is shown.

MCP servers accept `enabledTools` (an allowlist when non-empty) and `disabledTools`
(always wins). Toggle a tool for the running session with
`/mcp enable <server> <tool>` or `/mcp disable <server> <tool>`.

The `websearch` tool is only registered when this section is present. `provider` may be
`brave` (default) or `tavily`; `url` overrides the endpoint and `apiKey` supplies the
credential. `webfetch` needs no configuration.

Leave `apiKey` empty (or omit it) for endpoints that do not need one; with OpenRouter the
key is picked up from `OPENROUTER_KEY` in `~/.env`. Environment overrides:
`JUSTCODE_MODEL`, `JUSTCODE_BASE_URL`, `JUSTCODE_API_KEY`, `JUSTCODE_PROFILE`,
`JUSTCODE_MAX_TOKENS`, `JUSTCODE_YOLO=1`, `JUSTCODE_BELL=1`,
`JUSTCODE_SHOW_REASONING=1`, `JUSTCODE_REASONING_EFFORT`
(`none`, `minimal`, `low`, `medium`, `high`, or `max`), and the OpenRouter key variables
`OPENROUTER_KEY` / `OPENROUTER_API_KEY`.

`pricing` is optional. It records token prices per million tokens so the status bar can show
an estimated session cost and so hard budget caps can be enforced. Omit `pricing` (or set
it to `null`) when the endpoint's prices are unknown; if you set a cap, justcode fails
closed rather than guessing.

Project instructions are layered automatically: global `AGENTS.md` and `AGENTS.local.md`
files are read from the justcode config directory and `~/.justcode`, then every directory
from the filesystem root down to the working directory is scanned for `AGENTS.md`,
`AGENTS.local.md`, `JUSTCODE.md`, `CLAUDE.md`, and `.justcode/instructions.md`. More
specific files can refine earlier ones, and the full set is re-sent after compaction.

Sessions, token totals, and input history live in
`~/.local/share/justcode/` (`$XDG_DATA_HOME/justcode`).

## About limits

justcode imposes no message limits of its own. It sends every request you make, unless you
opt into a hard spend cap with `/budget` or the `budget` config section. Caps are checked
against a conservative up-front estimate before each request, and requests that cannot be
priced are refused while a cap is active.

Hosted endpoints may enforce their own quotas. When one is exhausted the gateway usually
returns HTTP 429 with a `Retry-After` reset time. justcode waits out that window and
resumes automatically (up to five times, and for waits under six hours); otherwise it
shows the message and reset time. Switch models with `/models` and `/model`, or run an
open-weights model locally to remove upstream limits entirely.

OpenRouter sets an account-wide daily request limit for `:free` models. Agent runs with
several tool calls use several requests. Wait for the reset, use a paid model, or add
credits to OpenRouter to raise the free-model cap.

## Safety

- Writes and edits are confined to the working directory unless `allowOutsideWorkspace`
  is enabled. Symlinks are resolved before the check, and file writes are atomic.
- Shell commands run with a timeout (default 120s) and are killed as a process group when
  they time out or you cancel. Background jobs are killed when the session shuts down.
- Bash commands are sandboxed with bubblewrap (Linux) or Seatbelt (macOS) when a helper is
  available. The workspace is writable and the rest of the filesystem is read-only.
  Network access follows `sandbox.network` (enabled by default). `sandbox.mode` is `auto`
  (fall back with a notice), `required` (fail closed), or `off`. **Windows is unsandboxed.**
- `webfetch` accepts only public `http(s)` URLs and refuses localhost and private ranges.
  MCP servers and hooks run the commands you configure, with your privileges.
- Nothing is sent anywhere except the configured model endpoint and the URLs you fetch or
  search. No telemetry.
- API keys are read into the config object only. `~/.env` is never copied into
  `process.env`, so commands run by the agent cannot inherit the key.
- The TUI never stores API keys; config is read from the files and environment above.

## How it works

```
tui/                Rust full-screen UI (ratatui)
  src/main.rs       argument parsing, terminal setup, event loop
  src/backend.rs    spawns and speaks JSONL with the Node agent
  src/protocol.rs   generated wire types (included from OUT_DIR)
  src/app.rs        App state and the public facade
  src/app/          transcript, composer, commands, requests, keymap, modals
  src/ui.rs         layout, transcript, composer, tool cards, modals
  src/diff.rs       structured unified-diff parsing and word highlights
  src/fuzzy.rs      shared fuzzy matcher for every picker
  src/clipboard.rs  OSC 52 clipboard copy
  src/theme.rs      colour themes, config persistence, Markdown styles
  src/demo.rs       deterministic fixtures for screenshots and snapshots
  schema/           JSON Schema for the TUI/backend protocol
  build.rs          generates the protocol types from the schema
  tests/            TestBackend snapshot tests
src/rpc.ts          headless JSONL backend used by the TUI
src/cli.ts          line-oriented CLI
src/controller.ts   shared bootstrap, runtime state, and command handlers
src/args.ts         argument parsing shared by the CLI and RPC backend
src/output.ts       json / stream-json print-mode adapter
src/config.ts       defaults, config files, environment, key resolution
src/auto-approve.ts small-model risk classifier for auto mode
src/sandbox.ts      bubblewrap / Seatbelt command wrapping
src/subagents.ts    custom agent discovery and concurrency limits
src/lsp/            lazy language-server clients and diagnostics
src/worktree.ts     git worktree listing, creation, and removal
src/review.ts       diff collection for /review
src/acp.ts          ACP server entry point
src/acp/            JSON-RPC framing, sessions, and session/update mapping
src/dotenv.ts       reads ~/.env and ./.env without touching process.env
src/agent.ts        the tool loop: stream -> tool calls -> results -> repeat
src/provider.ts     provider facade with retries and model listing
src/providers/      OpenAI chat, Anthropic, and Responses adapters
src/models/         /models parsing, pricing, capabilities, disk cache
src/hooks.ts        lifecycle hook runner
src/skills.ts       SKILL.md discovery and the skill tool
src/checks.ts       post-edit command checks
src/mcp/            MCP stdio/HTTP transports and tool manager
src/session.ts      conversation state, SQLite persistence, auto-compaction
src/permissions.ts  allow / ask / deny policy, patterns, plan and build modes
src/commands.ts     custom Markdown slash commands
src/mentions.ts     @file attachment expansion and the fuzzy file list
src/git.ts          branch and dirty-state lookup for the status bar
src/tools/          read, write, edit, multiedit, apply_patch, bash,
                    background jobs, webfetch, grep, glob, ls, todo, task
```

The TUI and CLI share the same `Controller` and agent. The TUI starts `src/rpc.ts` as a
child process and exchanges one JSON object per line: prompts (including queued and steered
prompts), commands, permission answers, and shutdown going in; streaming text, reasoning,
tool events, queue state, usage, state, and command responses coming out. That boundary
keeps the TUI responsive and leaves room for a future native Rust agent without changing the
interface.

## Development

```bash
npm install                      # TypeScript is only needed to type-check the tests
npm test                         # Node tests + tsc --noEmit; mock SSE server, no real calls
cargo test --workspace           # Rust tests
cargo fmt --check
cargo clippy --workspace
```

The README screenshots are generated from the real widgets, not captured by hand:

```bash
cargo run --manifest-path tui/Cargo.toml --example render_demo
```

That draws each frame into a `TestBackend`, converts the buffer to SVG, and rasterises
it to `docs/screenshots/*.png` with `rsvg-convert` (install `librsvg2-bin` if the PNGs
are skipped). Edit the fixtures in `tui/src/demo.rs` to change what the screenshots
show; the same fixtures drive the `TestBackend` snapshot tests in `tui/tests/`.

For manual TUI work without spending quota, start any OpenAI-compatible mock that streams
SSE (see `test/mock-server.ts` for a scriptable example), then point the TUI at it:

```bash
cargo run --manifest-path tui/Cargo.toml -- \
  --base-url http://127.0.0.1:8787/v1 --api-key test
```

## Troubleshooting

- **Connection dot stays red / 401** — the endpoint needs a key; set `OPENROUTER_KEY` in
  `~/.env`, `JUSTCODE_API_KEY`, or `--api-key`, or use an unauthenticated endpoint.
- **`justcode: the Rust TUI has not been built yet`** — run
  `cargo build --release --manifest-path tui/Cargo.toml`, or use `justcode --cli`.
- **404 / “No endpoints found matching your data policy”** — OpenRouter may require
  enabling free endpoints that log prompts in your
  [privacy settings](https://openrouter.ai/settings/privacy).
- **429 / free-model limit** — OpenRouter's `:free` models share an account-wide daily
  limit, and agent runs use several requests. Wait for the reset, use a paid model, add
  credits to raise the cap, or point justcode at a local server.
- **Tools always denied in scripts** — non-interactive runs cannot prompt; add `--yolo`
  or set the relevant permission to `allow`.
