"use client";

import type { Entry } from "@/lib/demo/types";
import { RichText } from "./RichText";
import { ToolCard } from "./ToolCard";

const TONES = {
  info: "border-[var(--d-accent)] text-[var(--d-accent)]",
  ok: "border-[var(--d-ok)] text-[var(--d-ok)]",
  warn: "border-[var(--d-warn)] text-[var(--d-warn)]",
  error: "border-[var(--d-err)] text-[var(--d-err)]",
} as const;

export function EntryView({
  entry,
  expanded,
  focused,
  showReasoning,
  onToggle,
}: {
  entry: Entry;
  expanded: boolean;
  focused: boolean;
  showReasoning: boolean;
  onToggle: () => void;
}) {
  if (entry.kind === "user") {
    return (
      <div className="flex gap-2 text-[13px] leading-relaxed">
        <span className="select-none font-mono text-[var(--d-user)]">›</span>
        <span className="whitespace-pre-wrap text-[var(--d-fg)]">{entry.text}</span>
      </div>
    );
  }

  if (entry.kind === "assistant") {
    return <RichText text={entry.text} streaming={entry.streaming} />;
  }

  if (entry.kind === "reasoning") {
    return (
      <div className="space-y-1">
        <div className="flex items-baseline gap-2 font-mono text-[11.5px]">
          <span className="text-[var(--d-reason)]">·</span>
          <span className="font-semibold text-[var(--d-reason)]">
            {entry.duration ? `Thought for ${entry.duration}` : "Thinking…"}
          </span>
          {entry.duration && !showReasoning && (
            <span className="text-[9.5px] text-[var(--d-border)]">(Alt+Y to show)</span>
          )}
        </div>
        {showReasoning && (
          <div className="flex gap-2 border-l-2 border-[var(--d-border)] pl-2 text-[12px] italic leading-relaxed text-[var(--d-reason)]">
            <span className="not-italic text-[var(--d-accent2)]">∴</span>
            <span>{entry.text}</span>
          </div>
        )}
      </div>
    );
  }

  if (entry.kind === "notice") {
    return (
      <div
        className={`flex gap-2 border-l-2 pl-2 font-mono text-[11.5px] leading-relaxed ${TONES[entry.tone]}`}
      >
        <span className="select-none">›</span>
        <span className="text-[var(--d-fg)]/90">{entry.text}</span>
      </div>
    );
  }

  return (
    <ToolCard
      tool={entry.tool}
      expanded={expanded}
      focused={focused}
      onToggle={onToggle}
    />
  );
}
