"use client";

import { Check, ChevronDown, ChevronRight, Loader2, X } from "lucide-react";
import type { Tool, ToolCall, TodoItem } from "@/lib/demo/types";
import { DiffView } from "./DiffView";

type Body = {
  lines?: string[];
  numbered?: boolean;
  diff?: { file: string; lines: string[] };
  command?: string;
};

function BodyView({ body }: { body: Body }) {
  return (
    <>
      {body.diff && <DiffView lines={body.diff.lines} />}

      {body.command && (
        <div className="border-b border-[var(--d-border)] bg-[var(--d-code)]/60 px-3 py-1.5 font-mono text-[11.5px]">
          <span className="text-[var(--d-accent)]">$ </span>
          <span className="text-[var(--d-fg)]">{body.command}</span>
        </div>
      )}

      {body.lines && (
        <pre className="overflow-x-auto px-3 py-2 font-mono text-[11.5px] leading-[1.7] text-[var(--d-fg)]">
          <code>{body.lines.join("\n")}</code>
        </pre>
      )}
    </>
  );
}

function TodoList({ todos }: { todos: TodoItem[] }) {
  return (
    <ul className="space-y-1 px-3 py-2 font-mono text-[11.5px]">
      {todos.map((todo, i) => {
        const icon =
          todo.status === "done" ? "✓" : todo.status === "in_progress" ? "◐" : "○";
        const color =
          todo.status === "done"
            ? "text-[var(--d-ok)]"
            : todo.status === "in_progress"
              ? "text-[var(--d-warn)]"
              : "text-[var(--d-dim)]";
        return (
          <li key={i} className="flex items-start gap-2">
            <span className={color}>{icon}</span>
            <span
              className={
                todo.status === "done"
                  ? "text-[var(--d-dim)] line-through"
                  : todo.status === "in_progress"
                    ? "text-[var(--d-fg)]"
                    : "text-[var(--d-fg)]/85"
              }
            >
              {todo.text}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function CallRow({ call }: { call: ToolCall }) {
  const running = call.status === "running";
  const failed = call.status === "error";
  return (
    <div className="flex items-center gap-2 px-3 py-1 font-mono text-[11.5px]">
      <span className="select-none text-[var(--d-border)]">├</span>
      {running ? (
        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--d-warn)]" aria-label="running" />
      ) : failed ? (
        <X className="h-3 w-3 shrink-0 text-[var(--d-err)]" aria-label="failed" />
      ) : (
        <Check className="h-3 w-3 shrink-0 text-[var(--d-ok)]" aria-label="done" />
      )}
      <span className="min-w-0 flex-1 truncate text-[var(--d-fg)]">{call.title}</span>
      {call.duration && (
        <span className="shrink-0 text-[10px] text-[var(--d-dim)]">{call.duration}</span>
      )}
    </div>
  );
}

export function ToolCard({
  tool,
  expanded,
  focused,
  onToggle,
}: {
  tool: Tool;
  expanded: boolean;
  focused: boolean;
  onToggle: () => void;
}) {
  const running = tool.status === "running";
  const failed = tool.status === "error";
  const grouped = (tool.calls?.length ?? 0) > 1;

  return (
    <div
      className={`overflow-hidden rounded-md border bg-[var(--d-panel)]/60 transition ${
        focused
          ? "border-[var(--d-accent)]/60 ring-1 ring-[var(--d-accent)]/20"
          : "border-[var(--d-border)]"
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left font-mono text-[12px] transition hover:bg-white/[0.03]"
        aria-expanded={expanded}
      >
        <span className="w-2 shrink-0 select-none text-[var(--d-accent)]">
          {focused ? "▸" : ""}
        </span>
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {running ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--d-warn)]" aria-label="running" />
          ) : failed ? (
            <X className="h-3.5 w-3.5 text-[var(--d-err)]" aria-label="failed" />
          ) : (
            <Check className="h-3.5 w-3.5 text-[var(--d-ok)]" aria-label="done" />
          )}
        </span>
        <span className="font-semibold text-[var(--d-tool)]">{tool.kind}</span>
        <span className="min-w-0 flex-1 truncate text-[var(--d-fg)]">
          {grouped ? `×${tool.calls!.length}` : tool.title}
        </span>
        {running ? (
          <span className="shrink-0 text-[10px] text-[var(--d-warn)]">running…</span>
        ) : tool.duration ? (
          <span className="shrink-0 text-[10px] text-[var(--d-dim)]">{tool.duration}</span>
        ) : null}
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--d-dim)]" aria-hidden />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--d-dim)]" aria-hidden />
        )}
      </button>

      {running && (
        <div className="h-0.5 w-full overflow-hidden bg-[var(--d-border)]">
          <div className="h-full w-1/3 animate-[shimmer_1.1s_linear_infinite] bg-[var(--d-accent)]/70" />
        </div>
      )}

      {grouped && (
        <div className="border-t border-[var(--d-border)]">
          {tool.calls!.map((call) => (
            <CallRow
              key={call.id}
              call={
                running
                  ? { ...call, status: "running", duration: undefined }
                  : { ...call, status: call.status ?? "done" }
              }
            />
          ))}
          {!expanded && (
            <div className="flex items-center gap-2 px-3 py-1 font-mono text-[10.5px] italic text-[var(--d-dim)]">
              <span className="select-none text-[var(--d-border)]">└</span>
              {running ? "reading in parallel…" : "collapsed · Alt+E to expand"}
            </div>
          )}
        </div>
      )}

      {!grouped && tool.todos && !running && <TodoList todos={tool.todos} />}

      {expanded && !running && (
        <div className="border-t border-[var(--d-border)]">
          {grouped ? (
            tool.calls!.map((call) => (
              <div key={call.id} className="border-b border-[var(--d-border)] last:border-b-0">
                <BodyView body={call} />
              </div>
            ))
          ) : (
            <BodyView body={tool} />
          )}
        </div>
      )}

      {focused && (
        <div className="border-t border-[var(--d-border)] px-3 py-1 font-mono text-[9.5px] text-[var(--d-dim)]">
          Alt+E expand · Alt+C copy · Alt+O pager
        </div>
      )}
    </div>
  );
}
