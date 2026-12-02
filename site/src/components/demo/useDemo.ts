"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  COMMANDS,
  DEFAULT_MODEL,
  EFFORTS,
  FILES,
  MODE_LABELS,
  MODELS,
  NEXT_MODE,
  SESSIONS,
  type Command,
} from "@/lib/demo/data";
import { matchScenario } from "@/lib/demo/match";
import { COST_TEXT, TOOLS_TEXT } from "@/lib/demo/scenarios";
import { COMMANDS_TEXT as CUSTOM_COMMANDS_TEXT } from "@/lib/demo/scenarios";
import type {
  Entry,
  Mode,
  ModalKind,
  PermissionChoice,
  PermissionRequest,
  ScenarioStep,
  ThemeName,
  Tone,
  Tool,
} from "@/lib/demo/types";

const INITIAL_ENTRIES: Entry[] = [
  { id: "seed-user", kind: "user", text: "how does the tool loop work?" },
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
    text: "The loop itself is `src/agent.ts`. Writes and shell commands pass through `src/permissions.ts` first, which is how plan mode can block them before they run.",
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

let seq = 0;
const uid = (prefix = "e") => `${prefix}-${++seq}`;
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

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
    const savedTheme = window.localStorage.getItem("justcode.demo.theme");
    if (savedTheme === "justcode" || savedTheme === "midnight" || savedTheme === "mono") {
      setTheme(savedTheme);
    }
    if (window.localStorage.getItem("justcode.demo.reasoning") === "1") {
      setShowReasoning(true);
    }
    return () => {
      runCounter.current += 1;
      permissionResolve.current?.("deny");
    };
  }, []);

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
      setStatus(`tool · ${tool.kind}`);
      addEntry({ id, kind: "tool", tool: { ...tool, status: "running", duration: undefined } });
      await sleep(reduceMotion.current ? 40 : 460);
      if (runCounter.current !== run) return;
      setEntries((prev) =>
        prev.map((e) =>
          e.id === id && e.kind === "tool" ? { ...e, tool: { ...tool, status: "done" } } : e,
        ),
      );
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
          case "reasoning":
            if (reasoningRef.current) {
              addEntry({ id: uid("r"), kind: "reasoning", text: step.text });
            }
            break;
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

  const handleCommand = useCallback(
    async (input: string, run: number) => {
      const [name, ...rest] = input.split(/\s+/);
      const arg = rest.join(" ").trim();

      switch (name.toLowerCase()) {
        case "/help":
          setModal("help");
          return;
        case "/models":
          setModal("models");
          return;
        case "/sessions":
        case "/resume":
          setModal("sessions");
          return;
        case "/model":
          if (arg) {
            setModel(arg);
            addNotice(`model → ${arg}`, "ok");
          } else {
            setModal("models");
          }
          return;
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
        case "/think": {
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
                  lines: ["package.json", "Cargo.toml", "README.md", "tui/Cargo.toml"],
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
    [addAssistant, addNotice, effort, runSteps],
  );

  const handleShell = useCallback(
    async (command: string, run: number) => {
      const cmd = command.trim();
      if (!cmd) return;
      let lines: string[] = [];
      if (cmd === "ls") {
        lines = ["bin  docs  src  test  tui  Cargo.toml  package.json  README.md"];
      } else if (cmd.startsWith("git status")) {
        lines = [
          "On branch main",
          "Your branch is up to date with 'origin/main'.",
          "",
          "nothing to commit, working tree clean",
        ];
      } else if (cmd.startsWith("npm test")) {
        lines = [
          "✔ provider honours Retry-After (2014ms)",
          "✔ agent streams tool calls (48ms)",
          "",
          "ℹ pass 3",
          "ℹ fail 0",
        ];
      } else if (cmd.startsWith("cargo test")) {
        lines = ["running 42 tests", "test result: ok. 42 passed; 0 failed"];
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
      const input = raw.trim();
      if (!input || busyRef.current) return;
      setComposer("");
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
        }
      }
    },
    [addEntry, handleCommand, handleShell, runSteps],
  );

  const cancel = useCallback(() => {
    runCounter.current += 1;
    permissionResolve.current?.("deny");
    permissionResolve.current = null;
    setPermission(null);
    setModal(null);
    busyRef.current = false;
    setBusy(false);
    setStatus("cancelled");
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
    setStatus("ready");
  }, [cancel]);

  const cycleTheme = useCallback(() => {
    const next: ThemeName =
      theme === "justcode" ? "midnight" : theme === "midnight" ? "mono" : "justcode";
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

  const toggleTool = useCallback((id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: prev[id] === false }));
  }, []);

  const toggleLastTool = useCallback(() => {
    const id = lastToolId.current;
    if (!id) return;
    setExpanded((prev) => ({ ...prev, [id]: prev[id] === false }));
  }, []);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (modal) return [];
    const slash = composer.match(/^\/([a-z-]*)$/i);
    if (slash) {
      const q = slash[1].toLowerCase();
      return COMMANDS.filter((c: Command) => c.name.slice(1).startsWith(q))
        .slice(0, 7)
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
  }, [composer, modal]);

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
          void submit(composer);
          return;
        }
        if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.altKey)) {
          e.preventDefault();
          applySuggestion(current);
          return;
        }
      }

      if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        void submit(composer);
        return;
      }
      if (e.key === "Enter" && (e.altKey || e.shiftKey)) {
        e.preventDefault();
        setComposer((v) => `${v}\n`);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setComposer((v) => `${v}\n`);
        return;
      }
      if (e.key === "Escape") {
        if (suggestions.length > 0) {
          setComposer((v) => v.replace(/@([\w./-]*)$/, "").replace(/^\/[a-z-]*$/i, ""));
        } else {
          setComposer("");
        }
        return;
      }
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && composer === "") {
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
    [applySuggestion, composer, modal, submit, suggestions, suggestionIndex],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;

      if (modal === "palette") {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSuggestionIndex((i) => (i + 1) % COMMANDS.length);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setSuggestionIndex((i) => (i - 1 + COMMANDS.length) % COMMANDS.length);
        } else if (e.key === "Enter") {
          e.preventDefault();
          const cmd = COMMANDS[suggestionIndex] ?? COMMANDS[0];
          setModal(null);
          void submit(cmd.name);
        } else if (e.key === "Escape") {
          e.preventDefault();
          setModal(null);
        }
        return;
      }

      if (modal === "permission") {
        if (e.key.toLowerCase() === "y") {
          e.preventDefault();
          answerPermission("allow");
        } else if (e.key.toLowerCase() === "a") {
          e.preventDefault();
          answerPermission("allow-session");
        } else if (e.key.toLowerCase() === "n" || e.key === "Escape") {
          e.preventDefault();
          answerPermission("deny");
        }
        return;
      }

      if (modal) {
        if (e.key === "Escape") {
          e.preventDefault();
          setModal(null);
        }
        return;
      }

      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSuggestionIndex(0);
        setModal("palette");
        return;
      }
      if (mod && e.key.toLowerCase() === "o") {
        e.preventDefault();
        setModal("models");
        return;
      }
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        setModal("sessions");
        return;
      }
      if (mod && e.key.toLowerCase() === "t") {
        e.preventDefault();
        cycleTheme();
        return;
      }
      if (mod && e.key.toLowerCase() === "l") {
        e.preventDefault();
        setEntries([]);
        addNotice("transcript cleared", "info");
        return;
      }
      if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        toggleReasoning();
        return;
      }
      if (mod && e.key.toLowerCase() === "e") {
        e.preventDefault();
        toggleLastTool();
        return;
      }
      if (mod && e.key.toLowerCase() === "p") {
        e.preventDefault();
        const next: Mode = mode === "plan" ? "build" : "plan";
        setMode(next);
        addNotice(`mode → ${MODE_LABELS[next]}`, next === "plan" ? "warn" : "ok");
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
        if (busyRef.current) {
          cancel();
        } else {
          setComposer("");
        }
      }
    },
    [
      addNotice,
      answerPermission,
      cancel,
      cycleMode,
      cycleTheme,
      modal,
      mode,
      submit,
      suggestionIndex,
      toggleLastTool,
      toggleReasoning,
    ],
  );

  const selectModel = useCallback(
    (id: string) => {
      setModel(id);
      setModal(null);
      addNotice(`model → ${id}`, "ok");
      setStatus("ready");
    },
    [addNotice],
  );

  const selectSession = useCallback(
    (id: string, title: string) => {
      setModal(null);
      addNotice(`resumed ${id} · ${title}`, "ok");
      setStatus("ready");
    },
    [addNotice],
  );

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
    usage,
    contextPct,
    submit,
    cancel,
    reset,
    answerPermission,
    closeModal,
    applySuggestion,
    cycleTheme,
    cycleMode,
    toggleReasoning,
    toggleTool,
    toggleLastTool,
    selectModel,
    selectSession,
    onKeyDown,
    onComposerKeyDown,
    models: MODELS,
    sessions: SESSIONS,
    commands: COMMANDS,
    setModal,
  };
}

export type Demo = ReturnType<typeof useDemo>;
