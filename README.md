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
  context compaction, and plan/build modes.
- Provider adapters for OpenAI chat-completions, Anthropic Messages, and the OpenAI
  Responses API, selected from the base URL or with `provider` in config.
- A model registry built from `/models`: context window, output limits, pricing
  (including cache prices), and capabilities such as tools, vision, and reasoning.
- OpenRouter defaults: `deepseek/deepseek-v4.1-flash-1017`, with the API key read from
  `OPENROUTER_KEY` in `~/.env`.
- Tools: `read`, `write`, `edit`, `multiedit`, `apply_patch`, `bash`, `bash_output`,
  `bash_kill`, `webfetch`, optional `websearch`, `grep`, `glob`, `ls`, `todo`, `skill`,
  and an optional read-only `task` subagent.
- Hooks, `SKILL.md` skills, MCP servers, post-edit checks, and permission patterns such as
  `bash(npm test*)`.
- Sessions and input history persist between runs in SQLite.
- No app-imposed message caps, metering, or paywalls.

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
4. `~/.env`, then `./.env` (the project file wins; real environment variables win over both).
5. Environment variables.
6. Command-line flags.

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

If the endpoint returns 401 or 403, set `apiKey`/`--api-key`, or point justcode at an
endpoint that does not require authentication.

### Reasoning effort

Reasoning models such as DeepSeek V4.1 trade latency and cost for more thinking. Choose
the effort with a flag, an environment variable, or at runtime:

```bash
justcode --reasoning-effort high
JUSTCODE_REASONING_EFFORT=low justcode
```

Inside a session, `/think` shows the current level and `/think <level>` changes it:
`none`, `minimal`, `low`, `medium`, `high`, or `max`. `off` is an alias for `none`, and
`auto` (or `default`) resets to the model default. `/reasoning` is separate: it only
controls whether the reasoning text is displayed.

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
`~/.config/justcode/config.json`.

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
justcode --cli -y "format the repo"    # auto-approve tools (careful)
justcode --cli -p --output-format json "summarize src"
justcode --cli -p --output-format stream-json "explain this repository"
```

`--output-format json` prints exactly one JSON result object; `stream-json` prints one JSON
event per line and ends with the same result object. Both imply print mode. In machine mode
nothing except protocol objects reaches stdout, diagnostics go to stderr, and permission
prompts are denied unless you pass `-y` (or set permissions to `allow`).

Other flags: `--verbose`, `--reasoning`, `--reasoning-effort <level>`, `--build`,
`--list`, `-h/--help`, `-v/--version`.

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
| `/mode [name]` | set `plan` or `build` |
| `/commands` | list custom Markdown commands |
| `/cost` | token totals, estimated cost, and recent turns |
| `/audit [n]` | show recent audit entries for this session |
| `/checkpoints [n]` | list automatic and manual checkpoints |
| `/checkpoint [label]` | create a manual checkpoint |
| `/rewind <id>` | restore a checkpoint's conversation and files |
| `/init` | generate a `JUSTCODE.md` for this repository |
| `/tools` | list tools and their permission modes |
| `/skills` | list installed `SKILL.md` skills |
| `/ps` | list background shell jobs |
| `/mcp` | show configured MCP servers and their tools |
| `/connection` | show and re-check the endpoint |
| `/verbose` | toggle full tool output |
| `/reasoning` | toggle the reasoning stream |
| `/think [level]` | show or set reasoning effort (none, minimal, low, medium, high, max) |
| `/yolo` | toggle auto-approval |
| `/exit` | quit |

In the CLI, `Ctrl+C` cancels the running request; press it twice at the prompt to exit.
Multi-line input: end a line with `\`. Prefix a line with `!` to run a shell command, and
use `@path` to attach a file. `Ctrl+R` at the prompt opens readline's history search.
Custom commands discovered from the same directories work as `/name arguments`.

## Tools and permissions

| Tool | Purpose | Default permission |
| --- | --- | --- |
| `read` | read files (or images for vision models) with line numbers | allow |
| `write` | create or overwrite a file | ask |
| `edit` | exact-string replacement with a diff | ask |
| `multiedit` | several replacements in one file | ask |
| `apply_patch` | add, update, and delete multiple files atomically | ask |
| `bash` | run a shell command; `run_in_background` starts a job | ask |
| `bash_output` | read output from a background job | allow |
| `bash_kill` | stop a background job | ask |
| `grep` | search file contents | allow |
| `glob` | find files by pattern | allow |
| `ls` | list a directory | allow |
| `webfetch` | fetch a public URL and return readable text | allow |
| `websearch` | search the web (requires `websearch` config) | allow |
| `todo` | keep a short task list | allow |
| `skill` | load a `SKILL.md`'s full instructions | allow |
| `task` | run a read-only subagent in a fresh context | allow |
| `mcp__*` | tools exposed by configured MCP servers | from MCP annotations |

When a tool needs approval you can allow it once, allow it for the session, or deny it.
justcode starts in Plan mode, which blocks every non-read-only tool. Switch to Build mode
(`--build`, `/mode build`, or `Shift+Tab`) to let writes, edits, and bash ask first.
`--yolo` (or `/yolo`) skips prompts entirely.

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
not read first or has changed since it was read. Provide `run_in_background: true` to `bash`
to start long-running servers; use `bash_output` (with an optional `wait` in milliseconds)
and `bash_kill`, or `/ps` in the CLI/TUI.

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
  "pricing": { "input": 0.02, "output": 0.2, "cacheRead": 0.002 },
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
    "docs": { "transport": "stdio", "command": "docs-mcp", "args": ["--stdio"] },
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

The `websearch` tool is only registered when this section is present. `provider` may be
`brave` (default) or `tavily`; `url` overrides the endpoint and `apiKey` supplies the
credential. `webfetch` needs no configuration.

Leave `apiKey` empty (or omit it) for endpoints that do not need one; with OpenRouter the
key is picked up from `OPENROUTER_KEY` in `~/.env`. Environment overrides:
`JUSTCODE_MODEL`, `JUSTCODE_BASE_URL`, `JUSTCODE_API_KEY`, `JUSTCODE_MAX_TOKENS`,
`JUSTCODE_YOLO=1`, `JUSTCODE_SHOW_REASONING=1`, `JUSTCODE_REASONING_EFFORT`
(`none`, `minimal`, `low`, `medium`, `high`, or `max`), and the OpenRouter key variables
`OPENROUTER_KEY` / `OPENROUTER_API_KEY`.

`pricing` is optional. It records token prices per million tokens purely so the status bar
can show an estimated session cost; no accounting or enforcement is attached to it. Omit
`pricing` (or set it to `null`) when the endpoint's prices are unknown.

Project instructions are read automatically from `JUSTCODE.md`, `AGENTS.md`, or
`.justcode/instructions.md` in the working directory and its parents.

Sessions, token totals, and input history live in
`~/.local/share/justcode/` (`$XDG_DATA_HOME/justcode`).

## About limits

justcode imposes no limits of its own. It sends every request you make.

Hosted endpoints may enforce their own quotas. When one is exhausted the gateway usually
returns HTTP 429; justcode shows the message and reset time it receives. Switch models with
`/models` and `/model`, or run an open-weights model locally to remove upstream limits
entirely.

OpenRouter sets an account-wide daily request limit for `:free` models. Agent runs with
several tool calls use several requests. Wait for the reset, use a paid model, or add
credits to OpenRouter to raise the free-model cap.

## Safety

- Writes and edits are confined to the working directory unless `allowOutsideWorkspace`
  is enabled. Symlinks are resolved before the check, and file writes are atomic.
- Shell commands run with a timeout (default 120s) and are killed as a process group when
  they time out or you cancel. Background jobs are killed when the session shuts down.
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
npm test                         # Node tests; mock SSE server, no real calls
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
