"use client";

import { useEffect, useState } from "react";
import { Play, Pause, RotateCcw, MousePointerClick } from "lucide-react";

type NodeId = "tui" | "rpc" | "agent" | "provider" | "tools" | "permissions" | "session";

const NODES: Record<NodeId, { label: string; sub: string; detail: string }> = {
  tui: {
    label: "TUI",
    sub: "Rust · ratatui",
    detail:
      "Full-screen interface: header, scrollable transcript, composable prompt, modal dialogs, themes, and key handling. It never talks to the network directly.",
  },
  rpc: {
    label: "JSONL RPC",
    sub: "src/rpc.ts",
    detail:
      "The child process boundary. One JSON object per line over stdio: prompts and permission answers in, streaming events and state out.",
  },
  agent: {
    label: "Agent",
    sub: "src/agent.ts",
    detail:
      "Owns the tool loop: stream a response, assemble tool calls, check permissions, run tools, append results, repeat until the model stops.",
  },
  provider: {
    label: "Provider",
    sub: "src/provider.ts",
    detail:
      "OpenAI-compatible SSE client with retries, 429 handling, and model fallback. A switch only happens before output starts.",
  },
  tools: {
    label: "Tools",
    sub: "src/tools/",
    detail:
      "read, write, edit, multiedit, bash, grep, glob, ls, and todo. Writes are confined to the workspace; bash has a timeout and process-group kill.",
  },
  permissions: {
    label: "Permissions",
    sub: "src/permissions.ts",
    detail:
      "allow / ask / deny policy, session approvals, accept-edits mode, and read-only plan mode. The TUI renders the exact diff or command preview.",
  },
  session: {
    label: "Session",
    sub: "src/session.ts",
    detail:
      "Conversation state, token totals, input history, SQLite persistence, and automatic compaction at a fraction of the context window.",
  },
};

const STEPS = [
  {
    nodes: ["tui"] as NodeId[],
    title: "Prompt",
    text: "The composer sends a prompt over JSONL.",
  },
  {
    nodes: ["rpc", "agent"] as NodeId[],
    title: "Dispatch",
    text: "src/rpc.ts forwards it to the agent, which appends it to the session.",
  },
  {
    nodes: ["provider"] as NodeId[],
    title: "Stream",
    text: "The provider streams text, reasoning, and tool-call fragments over SSE.",
  },
  {
    nodes: ["permissions", "tui"] as NodeId[],
    title: "Approve",
    text: "A write or shell command triggers a diff or command preview in the TUI.",
  },
  {
    nodes: ["tools"] as NodeId[],
    title: "Run tools",
    text: "Approved tools execute and their results are appended to the conversation.",
  },
  {
    nodes: ["session"] as NodeId[],
    title: "Persist",
    text: "Messages, usage, and history land in SQLite under ~/.local/share/justcode/.",
  },
  {
    nodes: ["provider", "agent", "rpc", "tui"] as NodeId[],
    title: "Repeat",
    text: "The loop continues until the model stops requesting tools, then the turn ends.",
  },
];

export function ArchitectureDiagram() {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState<NodeId | null>(null);

  useEffect(() => {
    if (!playing) return;
    if (step >= STEPS.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => setStep((s) => s + 1), 1100);
    return () => window.clearTimeout(timer);
  }, [playing, step]);

  const activeNodes = STEPS[step].nodes;
  const current = STEPS[step];

  function node(id: NodeId) {
    const active = activeNodes.includes(id);
    return (
      <button
        key={id}
        type="button"
        onClick={() => setSelected(id)}
        className={`w-full rounded-lg border p-3 text-left transition ${
          active
            ? "border-accent/70 bg-accent/10 shadow-[0_0_18px_rgba(245,245,245,0.12)]"
            : "border-line bg-panel/50 hover:border-accent/40"
        }`}
      >
        <div className="flex items-center gap-2">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              active ? "animate-pulse bg-accent" : "bg-line"
            }`}
          />
          <span className="font-mono text-[12px] font-semibold text-fg">{NODES[id].label}</span>
        </div>
        <p className="mt-1 font-mono text-[10px] text-dim">{NODES[id].sub}</p>
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-line bg-panel/30 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            if (playing) {
              setPlaying(false);
            } else {
              if (step >= STEPS.length - 1) setStep(0);
              setPlaying(true);
            }
          }}
          className="inline-flex items-center gap-2 rounded-md bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold text-ink transition hover:bg-accent/90"
        >
          {playing ? (
            <>
              <Pause className="h-3.5 w-3.5" aria-hidden /> Pause
            </>
          ) : (
            <>
              <Play className="h-3.5 w-3.5" aria-hidden /> Run a turn
            </>
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            setPlaying(false);
            setStep(0);
            setSelected(null);
          }}
          className="inline-flex items-center gap-2 rounded-md border border-line bg-panel/60 px-3 py-1.5 font-mono text-[11px] text-dim transition hover:text-fg"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Reset
        </button>
        <span className="ml-auto font-mono text-[10px] text-dim">
          step {step + 1} / {STEPS.length}
        </span>
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-[1fr_1.15fr_1fr]">
        <div className="space-y-3">
          {node("tui")}
          <div className="text-center font-mono text-[9px] uppercase tracking-[0.2em] text-dim">
            ⇅ JSONL
          </div>
          {node("rpc")}
        </div>

        <div className="space-y-3">
          {node("agent")}
          <div className="grid grid-cols-2 gap-2">
            {node("provider")}
            {node("tools")}
            {node("permissions")}
            {node("session")}
          </div>
        </div>

        <div className="flex flex-col rounded-lg border border-line bg-panel/60 p-4">
          <div className="flex items-center gap-2">
            <MousePointerClick className="h-3.5 w-3.5 text-accent2" aria-hidden />
            <span className="font-mono text-[10px] uppercase tracking-wider text-dim">
              {selected ? "component" : "current step"}
            </span>
          </div>
          <h3 className="mt-2 font-mono text-sm font-semibold text-fg">
            {selected ? NODES[selected].label : current.title}
          </h3>
          <p className="mt-2 text-[12px] leading-relaxed text-dim">
            {selected ? NODES[selected].detail : current.text}
          </p>
          {selected && (
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="mt-auto pt-3 text-left font-mono text-[10px] text-accent underline underline-offset-2"
            >
              back to the turn
            </button>
          )}
        </div>
      </div>

      <ol className="mt-4 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map((item, i) => (
          <li key={item.title}>
            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                setStep(i);
                setSelected(null);
              }}
              className={`w-full rounded-md border px-2.5 py-1.5 text-left font-mono text-[10px] transition ${
                i === step
                  ? "border-accent/50 bg-accent/10 text-accent"
                  : "border-line bg-panel/40 text-dim hover:text-fg"
              }`}
            >
              <span className="mr-1.5 text-[9px] opacity-60">{String(i + 1).padStart(2, "0")}</span>
              {item.title}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
