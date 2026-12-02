"use client";

import { Check, ChevronDown, ChevronRight, Loader2, X } from "lucide-react";
import type { Tool } from "@/lib/demo/types";
import { DiffView } from "./DiffView";

export function ToolCard({
  tool,
  expanded,
  onToggle,
}: {
  tool: Tool;
  expanded: boolean;
  onToggle: () => void;
}) {
  const running = tool.status === "running";
  const failed = tool.status === "error";

  return (
    <div className="overflow-hidden rounded-md border border-[var(--d-border)] bg-[var(--d-panel)]/60">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left font-mono text-[12px] transition hover:bg-white/[0.03]"
        aria-expanded={expanded}
      >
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
        <span className="min-w-0 flex-1 truncate text-[var(--d-fg)]">{tool.title}</span>
        {tool.duration && (
          <span className="shrink-0 text-[10px] text-[var(--d-dim)]">{tool.duration}</span>
        )}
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

      {expanded && !running && (
        <div className="border-t border-[var(--d-border)]">
          {tool.diff && <DiffView lines={tool.diff.lines} />}

          {tool.command && (
            <div className="border-b border-[var(--d-border)] bg-[var(--d-code)]/60 px-3 py-1.5 font-mono text-[11.5px]">
              <span className="text-[var(--d-accent)]">$ </span>
              <span className="text-[var(--d-fg)]">{tool.command}</span>
            </div>
          )}

          {tool.lines && (
            <pre className="overflow-x-auto px-3 py-2 font-mono text-[11.5px] leading-[1.7] text-[var(--d-fg)]">
              <code>{tool.lines.join("\n")}</code>
            </pre>
          )}

          {tool.todos && (
            <ul className="space-y-1 px-3 py-2 font-mono text-[11.5px]">
              {tool.todos.map((todo, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className={todo.done ? "text-[var(--d-ok)]" : "text-[var(--d-dim)]"}>
                    {todo.done ? "✓" : "○"}
                  </span>
                  <span className={todo.done ? "text-[var(--d-dim)] line-through" : "text-[var(--d-fg)]"}>
                    {todo.text}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
