# justcode

A terminal coding assistant with a full-screen Rust TUI and a small, dependency-free
Node agent. It speaks the OpenAI chat-completions API, so it works with any compatible
endpoint — a hosted gateway, a local vLLM/SGLang/llama.cpp server, or anything else that
implements streaming tool calls.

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
  context compaction, and plan/accept-edits modes.
- Automatic model fallback: when the active model is rate-limited or missing, justcode
  moves to another configured or free model without duplicating output.
- OpenRouter defaults: `deepseek/deepseek-v4.1-flash-1017` plus free fallbacks, with the API
  key read from `OPENROUTER_KEY` in `~/.env`.
- Tools: `read`, `write`, `edit`, `multiedit`, `bash`, `grep`, `glob`, `ls`, `todo`.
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
- Fallbacks: other current free coding models (Nemotron Ultra, Gemma 4, ERNIE Flash)

This model is paid (roughly $0.02 per million input tokens and $0.20 per million output
tokens). If it is unavailable, justcode falls back to the free models above instead of
failing.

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

### Model fallbacks

justcode can move to another working model automatically when the active one is
unavailable. A model is considered unavailable on 400, 401, 402, 403, 404, 408, 409, 422,
429, or 5xx responses, and on network failures. If a model has already streamed part of an
answer, justcode reports the error instead of switching, so output is never duplicated.

```bash
# Try these models in order on the same endpoint.
justcode --fallback-model nvidia/nemotron-3-ultra-550b-a55b:free \
         --fallback-model google/gemma-4-31b-it:free

# Or use a different endpoint and key for a fallback via config (see below).
```

By default `autoFallback` is on: if no configured fallback works, justcode asks the current
endpoint for `/models` and tries other models. With an API key configured it only considers
models whose id contains `free`, so a fallback cannot quietly start charging you; a keyless
endpoint (typically local) may try any chat model. Set `--no-auto-fallback` or
`"autoFallback": false` to disable discovery. After a switch, the TUI shows a notice and
the header updates to the new model; `/models` then lists that endpoint's models.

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

| Key | Action |
| --- | --- |
| `Enter` | send the message |
| `Alt+Enter`, `Ctrl+J` | insert a newline |
| `Esc` | close a dialog, cancel a request, or clear the composer |
| `Ctrl+C` | cancel, clear, or quit |
| `Ctrl+Q` | quit |
| `Ctrl+K` | command palette |
| `Ctrl+O` / `Ctrl+S` | model picker / session picker |
| `Ctrl+R` | search prompt history |
| `Ctrl+G` | edit the prompt in `$VISUAL` / `$EDITOR` |
| `Shift+Tab` | cycle default → accept-edits → plan |
| `Ctrl+P` | toggle plan mode |
| `Ctrl+Y` | toggle reasoning display |
| `Ctrl+T` | cycle colour themes |
| `Ctrl+L` | clear the transcript |
| `Ctrl+E` | expand the most recent tool output |
| `PageUp` / `PageDown`, mouse wheel | scroll the transcript |

Type `/` to open the slash-command popup, `@` to attach a workspace file, or `!` to run a
shell command directly. Permission dialogs preview the exact file diff or shell command and
offer allow once, allow for the session, or deny. When a turn finishes while the terminal is
unfocused, justcode sends a desktop notification (`notify-send`, with an OSC fallback).

The status bar shows the current mode (`PLAN`, `ACCEPT EDITS`, `YOLO`, reasoning effort), the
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
| Model picker (`Ctrl+O`) | Permission dialog with a diff preview |
| ![Session picker](docs/screenshots/sessions.png) | ![Slash-command popup](docs/screenshots/commands.png) |
| Session picker (`Ctrl+S`) | Slash-command popup |

![Help dialog listing keys and the active connection](docs/screenshots/help.png)

Themes: `mono` (default), `justcode`, and `midnight`. Select one with `--theme` or
`Ctrl+T`.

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
justcode --cli --plan "refactor?"      # start read-only
justcode --cli --accept-edits "fix it" # auto-approve file writes
justcode --cli -y "format the repo"    # auto-approve tools (careful)
```

Other flags: `--verbose`, `--reasoning`, `--reasoning-effort <level>`, `--accept-edits`,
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
| `/mode [name]` | set `default`, `accept-edits`, or `plan` |
| `/commands` | list custom Markdown commands |
| `/cost` | token totals and estimated context |
| `/init` | generate a `JUSTCODE.md` for this repository |
| `/tools` | list tools and their permission modes |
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
| `read` | read files with line numbers | allow |
| `write` | create or overwrite a file | ask |
| `edit` | exact-string replacement with a diff | ask |
| `multiedit` | several replacements in one file | ask |
| `bash` | run a shell command (timeout, process-group kill) | ask |
| `grep` | search file contents | allow |
| `glob` | find files by pattern | allow |
| `ls` | list a directory | allow |
| `todo` | keep a short task list | allow |

When a tool needs approval you can allow it once, allow it for the session, or deny it.
`--yolo` (or `/yolo`) skips prompts. Accept-edits mode (`--accept-edits`, `/mode
accept-edits`, or `Shift+Tab`) auto-approves `write`, `edit`, and `multiedit` while still
asking for `bash`. Plan mode blocks every non-read-only tool.

## Configuration

```json
{
  "model": "deepseek/deepseek-v4.1-flash-1017",
  "baseUrl": "https://openrouter.ai/api/v1",
  "apiKey": "",
  "maxTokens": 8192,
  "temperature": 0.2,
  "contextWindow": 200000,
  "compactAt": 0.8,
  "maxRetries": 4,
  "yolo": false,
  "allowOutsideWorkspace": false,
  "showReasoning": false,
  "reasoningEffort": "high",
  "fallbackModels": [
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "google/gemma-4-31b-it:free",
    "baidu/ernie-5.5-flash-preview:free"
  ],
  "autoFallback": true,
  "pricing": { "input": 0.02, "output": 0.2 },
  "fallbacks": [
    {
      "model": "qwen2.5-coder:14b",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "context": 32768
    }
  ],
  "permissions": {
    "read": "allow",
    "glob": "allow",
    "grep": "allow",
    "ls": "allow",
    "todo": "allow",
    "write": "ask",
    "edit": "ask",
    "multiedit": "ask",
    "bash": "ask"
  }
}
```

Leave `apiKey` empty (or omit it) for endpoints that do not need one; with OpenRouter the
key is picked up from `OPENROUTER_KEY` in `~/.env`. Environment overrides:
`JUSTCODE_MODEL`, `JUSTCODE_BASE_URL`, `JUSTCODE_API_KEY`, `JUSTCODE_MAX_TOKENS`,
`JUSTCODE_YOLO=1`, `JUSTCODE_SHOW_REASONING=1`, `JUSTCODE_REASONING_EFFORT`
(`none`, `minimal`, `low`, `medium`, `high`, or `max`), `JUSTCODE_FALLBACK_MODELS`
(comma-separated), `JUSTCODE_AUTO_FALLBACK=0|1`, and the OpenRouter key variables
`OPENROUTER_KEY` / `OPENROUTER_API_KEY`.

`fallbacks` entries may specify their own `baseUrl`, `apiKey`, and `context` (tokens);
omitted values inherit the primary endpoint and its context window. `--fallback-model`
adds models on the primary endpoint, while `--no-auto-fallback` disables free-model
discovery. Discovered models update the compaction threshold from their advertised context
window.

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
`/models` and `/model`, configure `fallbackModels`/`fallbacks` so justcode moves to a
working model automatically, or run an open-weights model locally to remove upstream limits
entirely.

OpenRouter sets an account-wide daily request limit for `:free` models. Falling back to
another free model does not bypass that limit, and agent runs with several tool calls use
several requests. Wait for the reset, use a paid model, or add credits to OpenRouter to
raise the free-model cap.

## Safety

- Writes and edits are confined to the working directory unless `allowOutsideWorkspace`
  is enabled. Symlinks are resolved before the check.
- Shell commands run with a timeout (default 120s) and are killed as a process group when
  they time out or you cancel.
- Nothing is sent anywhere except the configured model endpoint. No telemetry.
- API keys are read into the config object only. `~/.env` is never copied into
  `process.env`, so commands run by the agent cannot inherit the key.
- The TUI never stores API keys; config is read from the files and environment above.

## How it works

```
tui/                Rust full-screen UI (ratatui)
  src/main.rs       argument parsing, terminal setup, event loop
  src/backend.rs    spawns and speaks JSONL with the Node agent
  src/protocol.rs   event/message types
  src/app.rs        state, key handling, actions
  src/ui.rs         layout, transcript, composer, modals
  src/theme.rs      colour themes and Markdown styles
src/rpc.ts          headless JSONL backend used by the TUI
src/cli.ts          line-oriented CLI
src/config.ts       defaults, config files, environment, key resolution
src/dotenv.ts       reads ~/.env and ./.env without touching process.env
src/agent.ts        the tool loop: stream -> tool calls -> results -> repeat
src/provider.ts     OpenAI-compatible SSE client, retries, 429 handling
src/session.ts      conversation state, SQLite persistence, auto-compaction
src/permissions.ts  allow / ask / deny policy, accept-edits, and plan mode
src/commands.ts     custom Markdown slash commands
src/mentions.ts     @file attachment expansion and the fuzzy file list
src/git.ts          branch and dirty-state lookup for the status bar
src/tools/          read, write, edit, multiedit, bash, grep, glob, ls, todo
```

The TUI and CLI share the same agent. The TUI starts `src/rpc.ts` as a child process and
exchanges one JSON object per line: prompts, commands, permission answers, and shutdown
going in; streaming text, reasoning, tool events, usage, state, and command responses
coming out. That boundary keeps the TUI responsive and leaves room for a future native
Rust agent without changing the interface.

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
are skipped). Edit the demo data in `tui/examples/render_demo.rs` to change what the
screenshots show.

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
