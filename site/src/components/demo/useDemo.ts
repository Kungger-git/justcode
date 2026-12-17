"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CHECKPOINTS,
  COMMANDS,
  DEFAULT_MODEL,
  EFFORTS,
  FILES,
  MODE_LABELS,
  MODELS,
  NEXT_MODE,
  NEXT_THEME,
  SESSIONS,
  isThemeName,
  type Command,
} from "@/lib/demo/data";
import { matchScenario } from "@/lib/demo/match";
import { COST_TEXT, TOOLS_TEXT } from "@/lib/demo/scenarios";
import { COMMANDS_TEXT as CUSTOM_COMMANDS_TEXT } from "@/lib/demo/scenarios";
import type {
  Checkpoint,
  Entry,
  Mode,
  ModalKind,
  PasteChip,
  PermissionChoice,
  PermissionRequest,
  PickerRow,
  QueueChip,
  ScenarioStep,
  SearchState,
  ThemeName,
  TodoItem,
  Tone,
  Tool,
} from "@/lib/demo/types";

const INITIAL_ENTRIES: Entry[] = [
  { id: "seed-user", kind: "user", text: "how does the tool loop work?" },
  {
    id: "seed-reasoning",
    kind: "reasoning",
    text: "The question is about the agent loop itself, so point at src/agent.ts and the permission boundary rather than the TUI.",
    duration: "1.1s",
  },
  {
    id: "seed-assistant-1",
    kind: "assistant",
    text: "The agent streams a response, assembles any tool calls, checks permissions, runs approved tools, appends the results, and repeats until the model stops asking for tools.",
  },
  {
    id: "seed-tool",
    kind: "tool",
    tool: {
      kind: "glob",
      title: "src/*.ts",
      duration: "4ms",
      lines: [
        "src/agent.ts",
        "src/controller.ts",
        "src/permissions.ts",
        "src/provider.ts",
        "src/session.ts",
        "src/rpc.ts",
      ],
    },
  },
  {
    id: "seed-assistant-2",
    kind: "assistant",
    text: "The loop itself is `src/agent.ts`; `src/controller.ts` owns sessions and RPC commands. Writes and shell commands pass through `src/permissions.ts` first, which is how plan mode can block them before they run.",
  },
  {
    id: "seed-notice",
    kind: "notice",
    text: "Browser demo · scripted responses · no model calls · no files touched. Pick a scenario below, or type a prompt — try `/help`, `/models`, or `@src/provider.ts`.",
    tone: "info",
  },
];

type Usage = { input: number; output: number; cost: number };
export type Suggestion = { label: string; description: string; insert: string; key: string };

const PASTE_CHARS = 400;
const PASTE_LINES = 8;
const ESC_WINDOW_MS = 220;

let seq = 0;
const uid = (prefix = "e") => `${prefix}-${++seq}`;
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/** Subsequence match, with earlier and shorter matches ranking higher. */
function fuzzyScore(candidate: string, query: string): number {
  if (!query) return 1;
  const haystack = candidate.toLowerCase();
  const needle = query.toLowerCase();
  let index = 0;
  let first = -1;
  for (const char of needle) {
    const found = haystack.indexOf(char, index);
    if (found === -1) return -1;
    if (first === -1) first = found;
    index = found + 1;
  }
  return 1000 - first * 2 - Math.floor((haystack.length - needle.length) / 8);
}

function entryText(entry: Entry): string {
  switch (entry.kind) {
    case "user":
    case "assistant":
    case "notice":
    case "reasoning":
      return entry.text;
    case "tool":
      return [
        entry.tool.kind,
        entry.tool.title,
        ...(entry.tool.calls ?? []).map((call) => call.title),
        ...(entry.tool.lines ?? []),
        entry.tool.command ?? "",
      ].join("\n");
  }
}

function toolText(tool: Tool): string {
  const parts = [tool.kind, tool.title];
  for (const call of tool.calls ?? []) {
    parts.push(call.title);
    if (call.command) parts.push(call.command);
    if (call.lines) parts.push(...call.lines);
    if (call.diff) parts.push(...call.diff.lines);
  }
  if (tool.command) parts.push(tool.command);
  if (tool.lines) parts.push(...tool.lines);
  if (tool.diff) parts.push(...tool.diff.lines);
  return parts.join("\n");
}

function createPickerRows(modal: ModalKind, filter: string): PickerRow[] {
  let rows: PickerRow[] = [];
  if (modal === "models") {
    rows = MODELS.map((m) => ({
      key: m.id,
      label: m.id,
      meta: `ctx ${m.context} · ${m.note}`,
    }));
  } else if (modal === "sessions") {
    rows = SESSIONS.map((s) => ({
      key: s.id,
      label: s.title,
      description: s.id,
      meta: `${s.age} · ${s.tokens}`,
    }));
  } else if (modal === "palette") {
    rows = COMMANDS.map((c: Command) => ({
      key: c.name,
      label: c.name + (c.args ? ` ${c.args}` : ""),
      description: c.description,
    }));
  } else if (modal === "rewind") {
    rows = CHECKPOINTS.map((c) => ({
      key: c.id,
      label: c.label,
      description: c.detail,
      meta: c.meta,
    }));
  }

  const query = filter.trim();
  if (!query) return rows;
  return rows
    .map((row) => ({
      row,
      score: Math.max(
        fuzzyScore(row.label, query),
        fuzzyScore(row.key, query),
        row.description ? fuzzyScore(row.description, query) : -1,
      ),
    }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.row);
}

export function useDemo() {
  const [entries, setEntries] = useState<Entry[]>(INITIAL_ENTRIES);
  const [theme, setTheme] = useState<ThemeName>("mono");
  const [mode, setMode] = useState<Mode>("plan");
  const [yolo, setYolo] = useState(false);
  const [showReasoning, setShowReasoning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("ready");
  const [modal, setModal] = useState<ModalKind>(null);
  const [permission, setPermission] = useState<PermissionRequest | null>(null);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [usage, setUsage] = useState<Usage>({ input: 18432, output: 1318, cost: 0.0042 });
  const [effort, setEffort] = useState("high");
  const [composer, setComposer] = useState("");
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [queued, setQueued] = useState<QueueChip[]>([]);
  const [steering, setSteering] = useState<QueueChip[]>([]);
  const [pastes, setPastes] = useState<PasteChip[]>([]);
  const [search, setSearch] = useState<SearchState | null>(null);
  const [focusedTool, setFocusedTool] = useState<string | null>(null);
  const [pickerFilter, setPickerFilter] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [rate, setRate] = useState(0);
  const [mouseCapture, setMouseCapture] = useState(true);

  const rootRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const busyRef = useRef(false);
  const modeRef = useRef<Mode>("plan");
  const yoloRef = useRef(false);
  const reasoningRef = useRef(false);
  const runCounter = useRef(0);
  const permissionResolve = useRef<((choice: PermissionChoice) => void) | null>(null);
  const lastToolId = useRef<string | null>(null);
  const reduceMotion = useRef(false);
  const history = useRef<string[]>([]);
  const historyIndex = useRef<number | null>(null);
  const usageRef = useRef<Usage>(usage);
  const escTimer = useRef<number | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reduceMotion.current = mq.matches;
    const onChange = () => {
      reduceMotion.current = mq.matches;
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    yoloRef.current = yolo;
  }, [yolo]);

  useEffect(() => {
    reasoningRef.current = showReasoning;
  }, [showReasoning]);

  useEffect(() => {
    usageRef.current = usage;
  }, [usage]);

  useEffect(() => {
    const savedTheme = window.localStorage.getItem("justcode.demo.theme");
    if (isThemeName(savedTheme)) setTheme(savedTheme);
    if (window.localStorage.getItem("justcode.demo.reasoning") === "1") {
      setShowReasoning(true);
    }
    return () => {
      runCounter.current += 1;
      permissionResolve.current?.("deny");
      if (escTimer.current !== null) window.clearTimeout(escTimer.current);
    };
  }, []);

  // Tick the spinner so the demo reports elapsed time and output tok/s like
  // the real status bar.
  useEffect(() => {
    if (!busy) {
      setElapsed(0);
      setRate(0);
      return;
    }
    const started = performance.now();
    const startOutput = usageRef.current.output;
    const timer = window.setInterval(() => {
      const seconds = (performance.now() - started) / 1000;
      const output = usageRef.current.output - startOutput;
      setElapsed(seconds);
      setRate(seconds > 0.5 && output > 0 ? output / seconds : 0);
    }, 120);
    return () => window.clearInterval(timer);
  }, [busy]);

  const scrollToBottom = useCallback(() => {
    const el = transcriptRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [entries, scrollToBottom]);

  // Keep dialogs readable when the demo is only partly on screen.
  useEffect(() => {
    if (!modal) return;
    rootRef.current?.scrollIntoView({ block: "nearest" });
  }, [modal]);

  const addEntry = useCallback((entry: Entry) => {
    setEntries((prev) => [...prev, entry]);
  }, []);

  const addNotice = useCallback(
    (text: string, tone: Tone = "info") => {
      addEntry({ id: uid("n"), kind: "notice", text, tone });
    },
    [addEntry],
  );

  const addAssistant = useCallback(
    (text: string) => {
      addEntry({ id: uid("a"), kind: "assistant", text });
    },
    [addEntry],
  );

  const bumpUsage = useCallback((chars: number) => {
    setUsage((u) => ({
      ...u,
      output: u.output + Math.max(1, Math.round(chars / 4)),
      cost: u.cost + chars * 0.00000042,
    }));
  }, []);

  const streamText = useCallback(
    async (text: string, run: number) => {
      const entryId = uid("a");
      if (reduceMotion.current) {
        addEntry({ id: entryId, kind: "assistant", text });
        bumpUsage(text.length);
        return;
      }
      addEntry({ id: entryId, kind: "assistant", text: "", streaming: true });
      const chunks = text.match(/\S+\s*/g) ?? [text];
      for (const chunk of chunks) {
        if (runCounter.current !== run) break;
        await sleep(15);
        setEntries((prev) =>
          prev.map((e) =>
            e.id === entryId && e.kind === "assistant"
              ? { ...e, text: e.text + chunk }
              : e,
          ),
        );
        if (chunk.trim()) bumpUsage(chunk.length);
      }
      setEntries((prev) =>
        prev.map((e) =>
          e.id === entryId && e.kind === "assistant" ? { ...e, streaming: false } : e,
        ),
      );
    },
    [addEntry, bumpUsage],
  );

  const runTool = useCallback(
    async (tool: Tool, run: number) => {
      const id = uid("t");
      lastToolId.current = id;
      setFocusedTool(id);
      setStatus(`tool · ${tool.kind}`);
      addEntry({
        id,
        kind: "tool",
        tool: { ...tool, status: "running", duration: undefined },
      });
      await sleep(reduceMotion.current ? 40 : 460);
      if (runCounter.current !== run) return;
      setEntries((prev) =>
        prev.map((e) =>
          e.id === id && e.kind === "tool"
            ? { ...e, tool: { ...tool, status: "done" } }
            : e,
        ),
      );
      if (tool.kind === "todo" && tool.todos) setTodos(tool.todos);
    },
    [addEntry],
  );

  const askPermission = useCallback(
    (req: PermissionRequest): Promise<PermissionChoice> => {
      const current = modeRef.current;
      if (current === "plan") {
        addAssistant(`Plan mode is read-only, so I won't run \`${req.tool}\` on ${req.title}.`);
        addNotice("plan mode blocked a non-read-only tool", "warn");
        return Promise.resolve("deny");
      }
      if (yoloRef.current) {
        addNotice("auto-approved by YOLO mode", "ok");
        return Promise.resolve("allow");
      }
      setPermission(req);
      setModal("permission");
      setStatus("permission");
      return new Promise<PermissionChoice>((resolve) => {
        permissionResolve.current = resolve;
      });
    },
    [addAssistant, addNotice],
  );

  const runSteps = useCallback(
    async (steps: ScenarioStep[], run: number) => {
      for (const step of steps) {
        if (runCounter.current !== run) return;
        switch (step.type) {
          case "assistant":
            setStatus("streaming");
            await streamText(step.text, run);
            break;
          case "reasoning": {
            const duration =
              step.duration ??
              `${Math.max(0.6, step.text.length / 130).toFixed(1)}s`;
            addEntry({ id: uid("r"), kind: "reasoning", text: step.text, duration });
            break;
          }
          case "tool":
            await runTool(step.tool, run);
            break;
          case "notice":
            addNotice(step.text, step.tone ?? "info");
            break;
          case "permission": {
            const choice = await askPermission(step.permission);
            if (runCounter.current !== run) return;
            if (choice === "deny") {
              setStatus("denied");
              addAssistant("Understood — I left the file untouched. Nothing was written.");
              return;
            }
            setStatus("thinking");
            break;
          }
          case "model":
            setModel(step.model);
            break;
          case "mode":
            setMode(step.mode);
            break;
          case "clear":
            setEntries([]);
            break;
        }
        await sleep(reduceMotion.current ? 30 : (step.wait ?? 170));
      }
    },
    [addAssistant, addEntry, addNotice, askPermission, runTool, streamText],
  );

  const openModels = useCallback(() => {
    setPickerFilter("");
    setSuggestionIndex(0);
    setModal("models");
    setStatus("models");
  }, []);

  const openSessions = useCallback(() => {
    setPickerFilter("");
    setSuggestionIndex(0);
    setModal("sessions");
    setStatus("sessions");
  }, []);

  const openPalette = useCallback(() => {
    setPickerFilter("");
    setSuggestionIndex(0);
    setModal("palette");
    setStatus("commands");
  }, []);

  const openRewind = useCallback(() => {
    setPickerFilter("");
    setSuggestionIndex(0);
    setModal("rewind");
    setStatus("rewind");
  }, []);

  const openSearch = useCallback(() => {
    setSearch({ query: "", matches: [], current: 0 });
    setStatus("search");
  }, []);

  const handleCommand = useCallback(
    async (input: string, run: number) => {
      const [name, ...rest] = input.split(/\s+/);
      const arg = rest.join(" ").trim();

      switch (name.toLowerCase()) {
        case "/help":
          setModal("help");
          return;
        case "/models":
          openModels();
          return;
        case "/sessions":
        case "/resume":
          openSessions();
          return;
        case "/rewind":
          openRewind();
          return;
        case "/model":
          if (arg) {
            setModel(arg);
            addNotice(`model → ${arg}`, "ok");
          } else {
            openModels();
          }
          return;
        case "/theme": {
          if (isThemeName(arg)) {
            setTheme(arg);
            window.localStorage.setItem("justcode.demo.theme", arg);
            addNotice(`theme → ${arg}`, "info");
          } else {
            const next = NEXT_THEME[theme];
            setTheme(next);
            window.localStorage.setItem("justcode.demo.theme", next);
            addNotice(`theme → ${next}`, "info");
          }
          return;
        }
        case "/plan": {
          const next: Mode = modeRef.current === "plan" ? "build" : "plan";
          setMode(next);
          addNotice(`mode → ${MODE_LABELS[next]}`, next === "plan" ? "warn" : "ok");
          return;
        }
        case "/mode": {
          const next = arg.toLowerCase() as Mode;
          if (["plan", "build"].includes(next)) {
            setMode(next);
            addNotice(`mode → ${MODE_LABELS[next]}`, next === "plan" ? "warn" : "ok");
          } else {
            addNotice("usage: /mode plan | build", "warn");
          }
          return;
        }
        case "/effort": {
          const next = arg.toLowerCase();
          if (EFFORTS.includes(next) || next === "off" || next === "auto" || next === "default") {
            const value =
              next === "off" ? "none" : next === "auto" || next === "default" ? "high" : next;
            setEffort(value);
            addNotice(`reasoning effort → ${value}`, "ok");
          } else {
            addNotice(`reasoning effort: ${effort}`, "info");
          }
          return;
        }
        case "/cost":
          addAssistant(COST_TEXT);
          return;
        case "/tools":
          addAssistant(TOOLS_TEXT);
          return;
        case "/commands":
          addAssistant(CUSTOM_COMMANDS_TEXT);
          return;
        case "/connection":
          addNotice("openrouter.ai/api/v1 · 200 OK · 42 ms · key configured", "ok");
          return;
        case "/clear":
          setEntries([]);
          addNotice("transcript cleared", "info");
          return;
        case "/yolo": {
          const next = !yoloRef.current;
          yoloRef.current = next;
          setYolo(next);
          addNotice(`auto-approval ${next ? "on" : "off"}`, next ? "warn" : "info");
          return;
        }
        case "/reasoning": {
          const next = !reasoningRef.current;
          setShowReasoning(next);
          window.localStorage.setItem("justcode.demo.reasoning", next ? "1" : "0");
          addNotice("reasoning display toggled", "info");
          return;
        }
        case "/compact":
          setUsage((u) => ({ ...u, input: 9930, output: 420 }));
          addNotice("compacted 24 messages · context 57% → 31%", "ok");
          return;
        case "/review":
          await runSteps(
            [
              {
                type: "assistant",
                text: "Reviewing the working tree for bugs and missing tests.",
              },
              {
                type: "reasoning",
                duration: "0.9s",
                text: "Check the retry path first: the header can be delta-seconds or an HTTP date.",
              },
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
                text: "Two findings:\n\n1. **`Retry-After` may be an HTTP date.** `Number(header)` only handles delta-seconds; RFC 7231 allows both.\n2. **No test for a hostile header.** Add coverage for `retry-after: 999999` to prove the 30s cap holds.",
              },
            ],
            run,
          );
          return;
        case "/init":
          await runSteps(
            [
              {
                type: "assistant",
                text: "Scanning the repository for build, test, and lint commands.",
              },
              {
                type: "tool",
                tool: {
                  kind: "glob",
                  title: "**/{package.json,Cargo.toml,*.md}",
                  duration: "4ms",
                  lines: [
                    "package.json",
                    "Cargo.toml",
                    "README.md",
                    "tui/Cargo.toml",
                    "site/package.json",
                  ],
                },
              },
              {
                type: "assistant",
                text: "Wrote `JUSTCODE.md` with the build, test, format, and lint commands, plus the conventions that matter: the TUI and CLI share `src/rpc.ts`, the Node agent stays dependency-free, and writes stay inside the workspace.",
              },
              {
                type: "notice",
                text: "JUSTCODE.md is read automatically on the next turn",
                tone: "ok",
              },
            ],
            run,
          );
          return;
        case "/exit":
          addNotice("This is a browser demo. In the real TUI, Ctrl+Q quits.", "info");
          return;
        default:
          addNotice(`unknown command: ${name} · try /help`, "error");
          return;
      }
    },
    [addAssistant, addNotice, effort, openModels, openRewind, openSessions, runSteps, theme],
  );

  const handleShell = useCallback(
    async (command: string, run: number) => {
      const cmd = command.trim();
      if (!cmd) return;
      let lines: string[] = [];
      if (cmd === "ls") {
        lines = ["bin  docs  site  src  test  tui  Cargo.toml  package.json  README.md"];
      } else if (cmd.startsWith("git status")) {
        lines = [
          "On branch master",
          "Your branch is up to date with 'origin/master'.",
          "",
          "nothing to commit, working tree clean",
        ];
      } else if (cmd.startsWith("npm test")) {
        lines = [
          "✔ provider honours Retry-After (2014ms)",
          "✔ agent streams tool calls (48ms)",
          "",
          "ℹ pass 93",
          "ℹ fail 0",
        ];
      } else if (cmd.startsWith("cargo test")) {
        lines = ["running 66 tests", "test result: ok. 66 passed; 0 failed"];
      } else if (cmd === "pwd") {
        lines = ["/home/dev/justcode"];
      } else {
        lines = [`bash: ${cmd}: demo sandbox — the command was not executed`];
      }
      await runTool(
        { kind: "bash", title: cmd, duration: "12ms", command: cmd, lines },
        run,
      );
    },
    [runTool],
  );

  const submit = useCallback(
    async (raw: string) => {
      const pasteText = pastes
        .map((paste) => paste.text.trim())
        .filter(Boolean)
        .join("\n\n");
      const input = [raw.trim(), pasteText].filter(Boolean).join("\n\n");
      if (!input) return;
      if (busyRef.current) {
        setQueued((prev) => [...prev, { id: uid("q"), text: input }]);
        setComposer("");
        setPastes([]);
        setStatus("queued");
        addNotice("queued · runs when the current turn finishes", "info");
        return;
      }
      setComposer("");
      setPastes([]);
      setSuggestionIndex(0);
      history.current = [input, ...history.current].slice(0, 30);
      historyIndex.current = null;
      addEntry({ id: uid("u"), kind: "user", text: input });
      const run = ++runCounter.current;
      busyRef.current = true;
      setBusy(true);
      setStatus("thinking");
      try {
        if (input.startsWith("/")) {
          await handleCommand(input, run);
        } else if (input.startsWith("!")) {
          await handleShell(input.slice(1), run);
        } else {
          const scenario = matchScenario(input);
          await runSteps(scenario.steps, run);
        }
      } finally {
        if (runCounter.current === run) {
          busyRef.current = false;
          setBusy(false);
          setStatus("ready");
          setSteering([]);
        }
      }
    },
    [addEntry, addNotice, handleCommand, handleShell, pastes, runSteps],
  );

  // Drain queued messages once the running turn finishes.
  useEffect(() => {
    if (busy || queued.length === 0) return;
    const [next, ...rest] = queued;
    setQueued(rest);
    void submit(next.text);
  }, [busy, queued, submit]);

  const cancel = useCallback(() => {
    runCounter.current += 1;
    permissionResolve.current?.("deny");
    permissionResolve.current = null;
    setPermission(null);
    setModal(null);
    busyRef.current = false;
    setBusy(false);
    setStatus("cancelled");
    setQueued([]);
    setSteering([]);
    setEntries((prev) =>
      prev.map((e) =>
        e.kind === "assistant"
          ? { ...e, streaming: false }
          : e.kind === "tool" && e.tool.status === "running"
            ? { ...e, tool: { ...e.tool, status: "error" } }
            : e,
      ),
    );
    addNotice("cancelled · Esc again clears the composer", "warn");
  }, [addNotice]);

  const steer = useCallback(
    (text: string) => {
      const input = text.trim();
      if (!input) return;
      setSteering((prev) => [...prev, { id: uid("s"), text: input }]);
      setComposer("");
      addNotice("steering the running turn at its next tool boundary", "info");
    },
    [addNotice],
  );

  const answerPermission = useCallback(
    (choice: PermissionChoice) => {
      const resolve = permissionResolve.current;
      permissionResolve.current = null;
      setPermission(null);
      setModal(null);
      if (choice === "deny") addNotice("permission denied", "error");
      else if (choice === "allow-session") addNotice("allowed for this session", "ok");
      else addNotice("allowed once", "ok");
      setStatus("thinking");
      resolve?.(choice);
    },
    [addNotice],
  );

  const closeModal = useCallback(() => {
    if (modal === "permission") {
      answerPermission("deny");
      return;
    }
    setModal(null);
    setPickerFilter("");
    setStatus("ready");
  }, [modal, answerPermission]);

  const reset = useCallback(() => {
    cancel();
    setEntries(INITIAL_ENTRIES);
    setModel(DEFAULT_MODEL);
    setMode("plan");
    setYolo(false);
    yoloRef.current = false;
    setTheme("mono");
    window.localStorage.setItem("justcode.demo.theme", "mono");
    setUsage({ input: 18432, output: 1318, cost: 0.0042 });
    setComposer("");
    setExpanded({});
    setTodos([]);
    setQueued([]);
    setSteering([]);
    setPastes([]);
    setSearch(null);
    setFocusedTool(null);
    setPickerFilter("");
    setStatus("ready");
  }, [cancel]);

  const cycleTheme = useCallback(() => {
    const next = NEXT_THEME[theme];
    setTheme(next);
    window.localStorage.setItem("justcode.demo.theme", next);
    addNotice(`theme → ${next}`, "info");
  }, [addNotice, theme]);

  const cycleMode = useCallback(() => {
    const next = NEXT_MODE[mode];
    setMode(next);
    addNotice(`mode → ${MODE_LABELS[next]}`, next === "plan" ? "warn" : "ok");
  }, [addNotice, mode]);

  const toggleReasoning = useCallback(() => {
    const next = !showReasoning;
    setShowReasoning(next);
    window.localStorage.setItem("justcode.demo.reasoning", next ? "1" : "0");
    addNotice(`reasoning display ${next ? "on" : "off"}`, "info");
  }, [addNotice, showReasoning]);

  // Single tool calls open by default; grouped parallel reads start collapsed
  // so the grouping, not the file bodies, is what the card communicates.
  const isExpanded = useCallback(
    (id: string) => {
      const entry = entries.find((item) => item.id === id);
      const fallback =
        entry === undefined ||
        entry.kind !== "tool" ||
        (entry.tool.calls?.length ?? 0) <= 1;
      return expanded[id] ?? fallback;
    },
    [entries, expanded],
  );

  const toggleTool = useCallback(
    (id: string) => {
      setFocusedTool(id);
      setExpanded((prev) => ({ ...prev, [id]: !isExpanded(id) }));
    },
    [isExpanded],
  );

  const toggleFocusedTool = useCallback(() => {
    const id = focusedTool ?? lastToolId.current;
    if (!id) return;
    setExpanded((prev) => ({ ...prev, [id]: !isExpanded(id) }));
  }, [focusedTool, isExpanded]);

  const moveToolFocus = useCallback(
    (delta: number) => {
      const ids = entries
        .filter((entry): entry is Extract<Entry, { kind: "tool" }> => entry.kind === "tool")
        .map((entry) => entry.id);
      if (ids.length === 0) return;
      const current = focusedTool ? ids.indexOf(focusedTool) : -1;
      const next = current === -1 ? 0 : (current + delta + ids.length) % ids.length;
      setFocusedTool(ids[next]);
    },
    [entries, focusedTool],
  );

  const focusedToolText = useCallback(() => {
    const id = focusedTool ?? lastToolId.current;
    const entry = entries.find(
      (item): item is Extract<Entry, { kind: "tool" }> => item.kind === "tool" && item.id === id,
    );
    return entry ? toolText(entry.tool) : null;
  }, [entries, focusedTool]);

  const copyFocusedTool = useCallback(() => {
    const text = focusedToolText();
    if (!text) {
      addNotice("no tool card to copy", "warn");
      return;
    }
    const clipboard = navigator.clipboard;
    if (clipboard) void clipboard.writeText(text).catch(() => undefined);
    addNotice("copied the focused tool output (OSC 52 in the real TUI)", "ok");
  }, [addNotice, focusedToolText]);

  const openPager = useCallback(() => {
    const entry = entries.find(
      (item): item is Extract<Entry, { kind: "tool" }> =>
        item.kind === "tool" && item.id === (focusedTool ?? lastToolId.current),
    );
    addNotice(
      entry
        ? `opened ${entry.tool.title} in $PAGER (terminal only)`
        : "no tool card to open",
      entry ? "info" : "warn",
    );
  }, [addNotice, entries, focusedTool]);

  const addPaste = useCallback(
    (text: string) => {
      if (!text) return;
      const lines = text.split("\n").length;
      setPastes((prev) => [...prev, { id: uid("paste"), text, lines }]);
      addNotice(`pasted ${lines} lines · kept as a chip`, "info");
    },
    [addNotice],
  );

  const removePaste = useCallback((id: string) => {
    setPastes((prev) => prev.filter((paste) => paste.id !== id));
  }, []);

  const jumpToEntry = useCallback((index: number) => {
    const el = transcriptRef.current?.querySelector(`[data-entry-index="${index}"]`);
    el?.scrollIntoView({
      block: "center",
      behavior: reduceMotion.current ? "auto" : "smooth",
    });
  }, []);

  const updateSearch = useCallback(
    (query: string, matches: number[], current: number) => {
      setSearch({ query, matches, current });
    },
    [],
  );

  const handleSearchKey = useCallback(
    (e: React.KeyboardEvent) => {
      if (!search) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setSearch(null);
        setStatus("ready");
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (search.matches.length === 0) return;
        const current = (search.current + 1) % search.matches.length;
        updateSearch(search.query, search.matches, current);
        jumpToEntry(search.matches[current]);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (search.matches.length === 0) return;
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const current =
          (search.current + delta + search.matches.length) % search.matches.length;
        updateSearch(search.query, search.matches, current);
        jumpToEntry(search.matches[current]);
        return;
      }
      if (e.key === "Backspace") {
        e.preventDefault();
        const query = search.query.slice(0, -1);
        const matches = query
          ? entries
              .map((entry, index) =>
                entryText(entry).toLowerCase().includes(query.toLowerCase()) ? index : -1,
              )
              .filter((index) => index >= 0)
          : [];
        updateSearch(query, matches, 0);
        if (matches.length > 0) jumpToEntry(matches[0]);
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
        e.preventDefault();
        const query = search.query + e.key;
        const matches = entries
          .map((entry, index) =>
            entryText(entry).toLowerCase().includes(query.toLowerCase()) ? index : -1,
          )
          .filter((index) => index >= 0);
        updateSearch(query, matches, 0);
        if (matches.length > 0) jumpToEntry(matches[0]);
      }
    },
    [entries, jumpToEntry, search, updateSearch],
  );

  const tapEscape = useCallback(() => {
    if (escTimer.current !== null) {
      window.clearTimeout(escTimer.current);
      escTimer.current = null;
      openRewind();
      return;
    }
    escTimer.current = window.setTimeout(() => {
      escTimer.current = null;
      if (busyRef.current) {
        cancel();
      } else {
        setComposer("");
      }
    }, ESC_WINDOW_MS);
  }, [cancel, openRewind]);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (modal || search) return [];
    const slash = composer.match(/^\/([a-z-]*)$/i);
    if (slash) {
      const q = slash[1].toLowerCase();
      return COMMANDS.filter((c: Command) => c.name.slice(1).startsWith(q))
        .slice(0, 8)
        .map((c) => ({
          key: c.name,
          label: c.name + (c.args ? ` ${c.args}` : ""),
          description: c.description,
          insert: `${c.name} `,
        }));
    }
    const mention = composer.match(/(^|\s)@([\w./-]*)$/);
    if (mention) {
      const q = mention[2].toLowerCase();
      return FILES.filter((f) => f.toLowerCase().includes(q))
        .slice(0, 8)
        .map((f) => ({
          key: f,
          label: `@${f}`,
          description: "attach file",
          insert: f,
        }));
    }
    return [];
  }, [composer, modal, search]);

  const applySuggestion = useCallback(
    (s: Suggestion) => {
      if (composer.match(/^\//)) {
        setComposer(s.insert);
      } else {
        setComposer((prev) => prev.replace(/@([\w./-]*)$/, `@${s.insert} `));
      }
      setSuggestionIndex(0);
      rootRef.current?.focus();
    },
    [composer],
  );

  const onComposerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (modal) return;
      if (search) return; // the root handler owns search input
      if (suggestions.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSuggestionIndex((i) => (i + 1) % suggestions.length);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setSuggestionIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
          return;
        }
        const current = suggestions[Math.min(suggestionIndex, suggestions.length - 1)];
        const typed = composer.trim();
        const exactMatch = typed.startsWith("/")
          ? current.key === typed
          : typed.startsWith("@") && `@${current.key}` === typed;
        if (e.key === "Enter" && exactMatch) {
          e.preventDefault();
          e.stopPropagation();
          void submit(composer);
          return;
        }
        if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.altKey)) {
          e.preventDefault();
          applySuggestion(current);
          return;
        }
      }

      if (e.key === "Enter" && e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        if (busyRef.current) steer(composer);
        else setComposer((v) => `${v}\n`);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        void submit(composer);
        return;
      }
      if (e.key === "Enter" && e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        setComposer((v) => `${v}\n`);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setComposer((v) => `${v}\n`);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (suggestions.length > 0) {
          setComposer((v) => v.replace(/@([\w./-]*)$/, "").replace(/^\/[a-z-]*$/i, ""));
        } else {
          tapEscape();
        }
        return;
      }
      if (
        (e.key === "ArrowUp" || e.key === "ArrowDown") &&
        composer === "" &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey
      ) {
        e.preventDefault();
        const h = history.current;
        if (h.length === 0) return;
        if (e.key === "ArrowUp") {
          const next =
            historyIndex.current === null
              ? 0
              : Math.min(historyIndex.current + 1, h.length - 1);
          historyIndex.current = next;
          setComposer(h[next]);
        } else if (historyIndex.current !== null) {
          const next = historyIndex.current - 1;
          if (next < 0) {
            historyIndex.current = null;
            setComposer("");
          } else {
            historyIndex.current = next;
            setComposer(h[next]);
          }
        }
      }
    },
    [applySuggestion, composer, modal, search, steer, submit, suggestions, suggestionIndex, tapEscape],
  );

  const onPaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const text = e.clipboardData.getData("text");
      if (!text) return;
      if (text.length >= PASTE_CHARS || text.split("\n").length >= PASTE_LINES) {
        e.preventDefault();
        addPaste(text);
      }
    },
    [addPaste],
  );

  const pickerRows = useMemo<PickerRow[]>(
    () => createPickerRows(modal, pickerFilter),
    [modal, pickerFilter],
  );

  const selectModel = useCallback(
    (id: string) => {
      setModel(id);
      setModal(null);
      setPickerFilter("");
      addNotice(`model → ${id}`, "ok");
      setStatus("ready");
    },
    [addNotice],
  );

  const selectSession = useCallback(
    (id: string, title: string) => {
      setModal(null);
      setPickerFilter("");
      addNotice(`resumed ${id} · ${title}`, "ok");
      setStatus("ready");
    },
    [addNotice],
  );

  const forkSession = useCallback(
    (id: string, title: string) => {
      setModal(null);
      setPickerFilter("");
      addNotice(`forked ${id} · ${title} (fork)`, "ok");
      setStatus("ready");
    },
    [addNotice],
  );

  const selectCheckpoint = useCallback(
    (checkpoint: Checkpoint) => {
      setModal(null);
      setPickerFilter("");
      setEntries((prev) => prev.slice(0, checkpoint.entries));
      setSearch(null);
      setStatus("ready");
      addNotice(`rewound to ${checkpoint.label} · ${checkpoint.detail}`, "ok");
    },
    [addNotice],
  );

  const choosePickerRow = useCallback(
    (row: PickerRow) => {
      if (modal === "models") {
        selectModel(row.key);
      } else if (modal === "sessions") {
        selectSession(row.key, row.label);
      } else if (modal === "rewind") {
        const checkpoint = CHECKPOINTS.find((item) => item.id === row.key);
        if (checkpoint) selectCheckpoint(checkpoint);
      } else if (modal === "palette") {
        setModal(null);
        setPickerFilter("");
        void submit(row.key);
      }
    },
    [modal, selectCheckpoint, selectModel, selectSession, submit],
  );

  const scrollTranscript = useCallback((top: boolean) => {
    const el = transcriptRef.current;
    if (!el) return;
    el.scrollTo({
      top: top ? 0 : el.scrollHeight,
      behavior: reduceMotion.current ? "auto" : "smooth",
    });
  }, []);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const code = e.code.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      const alt = e.altKey;
      // macOS Option+letter can produce a symbol in e.key, so fall back to
      // the physical key code for Alt chords.
      const altLetter = (letter: string) =>
        alt && (key === letter || code === `key${letter}`);

      if (search) {
        handleSearchKey(e);
        return;
      }

      if (modal === "permission") {
        if (key === "y") {
          e.preventDefault();
          answerPermission("allow");
        } else if (key === "a") {
          e.preventDefault();
          answerPermission("allow-session");
        } else if (key === "n" || e.key === "Escape") {
          e.preventDefault();
          answerPermission("deny");
        }
        return;
      }

      if (modal === "help") {
        if (e.key === "Escape" || e.key === "F1") {
          e.preventDefault();
          setModal(null);
          setStatus("ready");
        }
        return;
      }

      if (modal) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSuggestionIndex((i) =>
            pickerRows.length === 0 ? 0 : (i + 1) % pickerRows.length,
          );
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setSuggestionIndex((i) =>
            pickerRows.length === 0 ? 0 : (i - 1 + pickerRows.length) % pickerRows.length,
          );
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          const row = pickerRows[Math.min(suggestionIndex, pickerRows.length - 1)];
          if (row) choosePickerRow(row);
          return;
        }
        if (e.key === "Backspace") {
          e.preventDefault();
          setPickerFilter((value) => value.slice(0, -1));
          setSuggestionIndex(0);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          if (pickerFilter) {
            setPickerFilter("");
            setSuggestionIndex(0);
          } else {
            closeModal();
          }
          return;
        }
        if (mod && key === "f" && modal === "sessions") {
          e.preventDefault();
          const row = pickerRows[Math.min(suggestionIndex, pickerRows.length - 1)];
          if (row) forkSession(row.key, row.label);
          return;
        }
        if (!mod && !alt && e.key.length === 1) {
          e.preventDefault();
          setPickerFilter((value) => value + e.key);
          setSuggestionIndex(0);
          return;
        }
        return;
      }

      if (mod && key === "f") {
        e.preventDefault();
        openSearch();
        return;
      }
      if (e.key === "F5") {
        e.preventDefault();
        openSearch();
        return;
      }
      if (e.key === "F1") {
        e.preventDefault();
        setModal("help");
        setStatus("help");
        return;
      }
      if (e.key === "F2" || (mod && e.shiftKey && key === "p")) {
        e.preventDefault();
        openPalette();
        return;
      }
      if (e.key === "F3" || (mod && e.shiftKey && key === "o")) {
        e.preventDefault();
        openModels();
        return;
      }
      if (e.key === "F4" || (mod && e.shiftKey && key === "s")) {
        e.preventDefault();
        openSessions();
        return;
      }
      if (mod && key === "q") {
        e.preventDefault();
        addNotice("Ctrl+Q quits the real TUI. The browser demo stays open.", "info");
        return;
      }
      if (altLetter("t")) {
        e.preventDefault();
        cycleTheme();
        return;
      }
      if (altLetter("y")) {
        e.preventDefault();
        toggleReasoning();
        return;
      }
      if (altLetter("m")) {
        e.preventDefault();
        const next = !mouseCapture;
        setMouseCapture(next);
        addNotice(`mouse capture ${next ? "on" : "off"}`, "info");
        return;
      }
      if (altLetter("e")) {
        e.preventDefault();
        toggleFocusedTool();
        return;
      }
      if (altLetter("c")) {
        e.preventDefault();
        copyFocusedTool();
        return;
      }
      if (altLetter("o")) {
        e.preventDefault();
        openPager();
        return;
      }
      if (altLetter("r")) {
        e.preventDefault();
        addNotice(
          "prompt history: press ↑ at an empty composer, or Alt+R in the real TUI",
          "info",
        );
        return;
      }
      if (altLetter("g")) {
        e.preventDefault();
        addNotice("$EDITOR is only available in the real TUI", "info");
        return;
      }
      if (alt && (key === "j" || code === "keyj" || e.key === "ArrowDown")) {
        e.preventDefault();
        moveToolFocus(1);
        return;
      }
      if (alt && (key === "k" || code === "keyk" || e.key === "ArrowUp")) {
        e.preventDefault();
        moveToolFocus(-1);
        return;
      }
      if (alt && e.key === "Home") {
        e.preventDefault();
        scrollTranscript(true);
        return;
      }
      if (alt && e.key === "End") {
        e.preventDefault();
        scrollTranscript(false);
        return;
      }
      if (mod && key === "l") {
        e.preventDefault();
        setEntries([]);
        addNotice("transcript cleared", "info");
        return;
      }
      if (e.key === "Tab" && e.shiftKey) {
        e.preventDefault();
        cycleMode();
        return;
      }
      if (e.key === "PageUp" || e.key === "PageDown") {
        const el = transcriptRef.current;
        if (el) {
          e.preventDefault();
          el.scrollBy({
            top: (e.key === "PageUp" ? -1 : 1) * el.clientHeight * 0.8,
            behavior: reduceMotion.current ? "auto" : "smooth",
          });
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        tapEscape();
      }
    },
    [
      addNotice,
      answerPermission,
      choosePickerRow,
      closeModal,
      copyFocusedTool,
      cycleMode,
      cycleTheme,
      forkSession,
      handleSearchKey,
      modal,
      mouseCapture,
      moveToolFocus,
      openModels,
      openPalette,
      openPager,
      openSearch,
      openSessions,
      pickerFilter,
      pickerRows,
      scrollTranscript,
      search,
      suggestionIndex,
      tapEscape,
      toggleFocusedTool,
      toggleReasoning,
    ],
  );

  const searchMatch =
    search && search.matches.length > 0 ? search.matches[search.current] : undefined;
  const contextPct = Math.min(99, Math.round(((usage.input + usage.output) / 32000) * 100));

  return {
    rootRef,
    transcriptRef,
    entries,
    theme,
    mode,
    yolo,
    showReasoning,
    busy,
    status,
    modal,
    permission,
    model,
    effort,
    composer,
    setComposer,
    suggestions,
    suggestionIndex,
    setSuggestionIndex,
    expanded,
    isExpanded,
    usage,
    contextPct,
    elapsed,
    rate,
    todos,
    queued,
    steering,
    pastes,
    search,
    searchMatch,
    focusedTool,
    mouseCapture,
    pickerFilter,
    setPickerFilter,
    pickerRows,
    choosePickerRow,
    submit,
    steer,
    cancel,
    reset,
    answerPermission,
    closeModal,
    applySuggestion,
    cycleTheme,
    cycleMode,
    toggleReasoning,
    toggleTool,
    toggleFocusedTool,
    moveToolFocus,
    copyFocusedTool,
    openPager,
    addPaste,
    removePaste,
    openSearch,
    openRewind,
    onKeyDown,
    onComposerKeyDown,
    onPaste,
    models: MODELS,
    sessions: SESSIONS,
    commands: COMMANDS,
    checkpoints: CHECKPOINTS,
    setModal,
  };
}

export type Demo = ReturnType<typeof useDemo>;
