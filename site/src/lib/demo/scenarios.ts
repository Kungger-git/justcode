import type { Scenario, ScenarioStep } from "./types";

const fixTest: Scenario = {
  id: "fix-test",
  keywords: ["fix the failing test", "failing test", "retry-after", "retry test", "fix test"],
  steps: [
    { type: "reasoning", duration: "1.4s", text: "The test name points at retry-after handling in provider.ts. Read the test first, then the helper it exercises." },
    { type: "assistant", text: "Let me read the failing test and the retry helper first." },
    {
      type: "tool",
      tool: {
        kind: "read",
        title: "3 files",
        duration: "3ms",
        calls: [
          {
            id: "read-test",
            title: "test/provider.test.ts",
            status: "done",
            duration: "3ms",
            numbered: true,
            lines: [
              "41  it('honours Retry-After', async () => {",
              "42    const res = new Response('', { status: 429, headers: { 'retry-after': '2' } });",
              "43    await backoff(1, res);",
              "44  });",
              "45",
              "46  it('retries on 5xx', async () => {",
              "47    await expect(runWithRetry(failThenOk)).resolves.toBe('ok');",
              "48  });",
            ],
          },
          {
            id: "read-provider",
            title: "src/provider.ts",
            status: "done",
            duration: "2ms",
            numbered: true,
            lines: [
              "116  export async function backoff(attempt: number, response?: Response) {",
              "117    const delay = Math.min(2 ** attempt * 250, 8000);",
              "118    await sleep(delay);",
              "119  }",
            ],
          },
          {
            id: "read-config",
            title: "src/config.ts",
            status: "done",
            duration: "1ms",
            numbered: true,
            lines: [
              " 84  export const defaultConfig = {",
              " 85    maxRetries: 5,",
              " 86    timeoutMs: 120_000,",
              " 87  };",
            ],
          },
        ],
      },
    },
    { type: "assistant", text: "`backoff()` ignores the `Retry-After` header, so the test's 2s floor is never met. I'll honour the header, cap it, and keep the exponential curve as the fallback." },
    {
      type: "permission",
      permission: {
        tool: "edit",
        title: "src/provider.ts",
        diff: {
          file: "src/provider.ts",
          lines: [
            "--- a/src/provider.ts",
            "+++ b/src/provider.ts",
            "@@ -118,4 +118,8 @@ export async function backoff(attempt: number, response?: Response) {",
            "-  const delay = Math.min(2 ** attempt * 250, 8000);",
            "+  const header = response?.headers.get('retry-after');",
            "+  const hinted = header ? Number(header) * 1000 : Number.NaN;",
            "+  const delay = Number.isFinite(hinted)",
            "+    ? Math.min(hinted, 30_000)",
            "+    : Math.min(2 ** attempt * 250, 8000);",
            "   await sleep(delay);",
          ],
        },
      },
    },
    {
      type: "tool",
      tool: {
        kind: "edit",
        title: "src/provider.ts",
        duration: "11ms",
        diff: {
          file: "src/provider.ts",
          lines: [
            "--- a/src/provider.ts",
            "+++ b/src/provider.ts",
            "@@ -118,4 +118,8 @@ export async function backoff(attempt: number, response?: Response) {",
            "-  const delay = Math.min(2 ** attempt * 250, 8000);",
            "+  const header = response?.headers.get('retry-after');",
            "+  const hinted = header ? Number(header) * 1000 : Number.NaN;",
            "+  const delay = Number.isFinite(hinted)",
            "+    ? Math.min(hinted, 30_000)",
            "+    : Math.min(2 ** attempt * 250, 8000);",
            "   await sleep(delay);",
          ],
        },
      },
    },
    {
      type: "tool",
      tool: {
        kind: "bash",
        title: "npm test",
        duration: "2.5s",
        command: "npm test",
        lines: [
          "> node --test test/",
          "",
          "✔ provider honours Retry-After (2014ms)",
          "✔ provider retries on 5xx (312ms)",
          "✔ agent streams tool calls (48ms)",
          "",
          "ℹ pass 3",
          "ℹ fail 0",
        ],
      },
    },
    { type: "assistant", text: "All three tests pass. The fix honours a server-supplied delay, capped at 30s so a bad header cannot stall the agent, and keeps the exponential curve as the fallback." },
  ],
};

const addFeature: Scenario = {
  id: "add-feature",
  keywords: ["rate limit", "rate limiting", "add rate", "add a feature", "token bucket"],
  steps: [
    { type: "reasoning", text: "The provider owns retries, so the limiter belongs next to it. Keep it dependency-free and abortable." },
    { type: "assistant", text: "Plan: add a small token bucket and wire it into the provider's request path." },
    {
      type: "tool",
      tool: {
        kind: "todo",
        title: "4 steps",
        duration: "2ms",
        todos: [
          { text: "Add src/ratelimit.ts with a token bucket", status: "in_progress" },
          { text: "Await a token before fetch in src/provider.ts", status: "pending" },
          { text: "Cover burst, refill, and abort in test/ratelimit.test.ts", status: "pending" },
          { text: "Document the requestsPerMinute config key", status: "pending" },
        ],
      },
    },
    {
      type: "assistant",
      text: "Files I'd touch:\n\n- `src/ratelimit.ts` — bucket, `acquire()`, `AbortSignal` support\n- `src/provider.ts` — await a token before each request\n- `test/ratelimit.test.ts` — burst, refill, abort\n- `README.md` — document `requestsPerMinute`\n\nNo writes yet — plan mode is read-only. Press **Shift+Tab** to switch to Build, then ask me to apply it.",
    },
    { type: "notice", text: "plan mode · non-read-only tools are blocked", tone: "warn" },
  ],
};

const explainRepo: Scenario = {
  id: "explain-repo",
  keywords: ["explain this repo", "explain the repo", "how does it work", "how does justcode work", "architecture", "explain", "walk me through"],
  steps: [
    { type: "assistant", text: "justcode is two halves joined by one JSONL boundary:" },
    {
      type: "tool",
      tool: {
        kind: "ls",
        title: ".",
        duration: "1ms",
        lines: [
          "tui/          Rust ratatui front end",
          "src/          TypeScript agent + CLI",
          "  agent.ts    stream → tool call → result → repeat",
          "  provider.ts OpenAI-compatible SSE client",
          "  rpc.ts      headless JSONL backend",
          "  tools/      read, write, edit, bash, grep, glob, ls, todo",
          "test/         mock SSE server, no real calls",
        ],
      },
    },
    {
      type: "assistant",
      text: "The TUI spawns `src/rpc.ts` as a child process and exchanges one JSON object per line: prompts, commands, permission answers, and shutdown going in; streaming text, reasoning, tool events, usage, and state coming out.\n\nThe agent owns the tool loop. The TUI only renders events, which keeps the interface responsive and leaves room for a native Rust agent without changing the UI contract. Sessions and history live in SQLite under `~/.local/share/justcode/`.",
    },
  ],
};

const rateLimit: Scenario = {
  id: "rate-limit",
  keywords: ["fallback", "429", "rate limited", "rate-limited", "free model", "quota"],
  steps: [
    { type: "notice", text: "429 · openrouter.ai · free-model daily limit reached", tone: "warn" },
    {
      type: "assistant",
      text: "The model is rate-limited, so this request stopped. justcode does not switch models on its own. Pick another model with `/model` or the TUI picker, then send the prompt again.",
    },
    {
      type: "assistant",
      text: "Your conversation, tool history, and pending turn are unchanged. The reset time from the endpoint is shown above when it provides one.",
    },
  ],
};

const review: Scenario = {
  id: "review",
  keywords: ["review", "review the change", "look for bugs", "check this"],
  steps: [
    { type: "assistant", text: "Reviewing the working tree for bugs and missing tests." },
    {
      type: "tool",
      tool: {
        kind: "bash",
        title: "git diff --stat",
        duration: "18ms",
        command: "git diff --stat",
        lines: [
          " src/provider.ts        | 11 ++++++++---",
          " test/provider.test.ts  |  9 +++++++++",
          " 2 files changed, 17 insertions(+), 3 deletions(-)",
        ],
      },
    },
    {
      type: "assistant",
      text: "Two findings:\n\n1. **`Retry-After` may be an HTTP date.** `Number(header)` only handles delta-seconds; RFC 7231 allows both. Parse the date form before falling back.\n2. **No test for a hostile header.** Add coverage for `retry-after: 999999` to prove the 30s cap holds.\n\nEverything else looks consistent with the provider's retry policy.",
    },
  ],
};

const init: Scenario = {
  id: "init",
  keywords: ["/init", "justcode.md", "init", "generate instructions"],
  steps: [
    { type: "assistant", text: "Scanning the repository for build, test, and lint commands." },
    {
      type: "tool",
      tool: {
        kind: "glob",
        title: "**/{package.json,Cargo.toml,*.md}",
        duration: "4ms",
        lines: ["package.json", "Cargo.toml", "README.md", "tui/Cargo.toml", "test/mock-server.ts"],
      },
    },
    {
      type: "assistant",
      text: "Wrote `JUSTCODE.md`:\n\n```markdown\n# justcode\n\n- Build the TUI: cargo build --release --manifest-path tui/Cargo.toml\n- Node tests: npm test (mock SSE server, no real calls)\n- Rust tests: cargo test --workspace\n- Format: cargo fmt --check\n- Lint: cargo clippy --workspace\n\n## Conventions\n\n- The TUI and CLI share src/rpc.ts.\n- Keep the Node agent dependency-free.\n- Writes and edits stay inside the working directory.\n```",
    },
    { type: "notice", text: "JUSTCODE.md is read automatically on the next turn", tone: "ok" },
  ],
};

const generic: Scenario = {
  id: "generic",
  keywords: [],
  steps: [
    {
      type: "assistant",
      text: "This browser demo is scripted, so I can't run that exact prompt. Try one of these:\n\n- `fix the failing test`\n- `add rate limiting`\n- `explain this repo`\n- `show a 429 error`\n- `/review` for a custom command\n\nSlash commands, `@file` mentions, and `!shell` also work in the demo.",
    },
  ],
};

export const SCENARIOS: Scenario[] = [fixTest, addFeature, explainRepo, rateLimit, review, init, generic];

export const COST_TEXT =
  "Session usage:\n\n| | tokens |\n| --- | --- |\n| input | 18,432 |\n| output | 1,318 |\n| context | 57% of 32.0k |\n\nEstimated cost: **$0.0042**. Pricing is display-only — justcode never meters or enforces limits.";

export const TOOLS_TEXT =
  "| Tool | Purpose | Default |\n| --- | --- | --- |\n| `read` | read files with line numbers | allow |\n| `write` | create or overwrite a file | ask |\n| `edit` | exact-string replacement with a diff | ask |\n| `multiedit` | several replacements in one file | ask |\n| `bash` | run a shell command | ask |\n| `grep` | search file contents | allow |\n| `glob` | find files by pattern | allow |\n| `ls` | list a directory | allow |\n| `todo` | keep a short task list | allow |";

export const COMMANDS_TEXT =
  "Custom commands discovered from `~/.config/justcode/commands/` and `./.justcode/commands/`:\n\n- `/review` — review a change for bugs and missing tests\n- `/team/review` — nested folder command\n\nMarkdown files become slash commands. Nested folders become names such as `/team/review`. `$ARGUMENTS`, `$1`…`$9`, and `$@` are replaced.";

export const INIT_PROMPT = "Scan the repository and write JUSTCODE.md";
