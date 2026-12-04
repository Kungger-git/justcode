"use client";

import { CornerDownLeft } from "lucide-react";
import type { Suggestion } from "./useDemo";

export function Composer({
  value,
  onChange,
  onSubmit,
  onKeyDown,
  onPaste,
  suggestions,
  suggestionIndex,
  setSuggestionIndex,
  applySuggestion,
  busy,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  suggestions: Suggestion[];
  suggestionIndex: number;
  setSuggestionIndex: (index: number) => void;
  applySuggestion: (s: Suggestion) => void;
  busy: boolean;
}) {
  const rows = Math.min(4, Math.max(1, value.split("\n").length));

  return (
    <div className="relative shrink-0 border-t border-[var(--d-border)] bg-[var(--d-panel)]">
      {suggestions.length > 0 && (
        <div className="absolute bottom-full left-0 right-0 mb-0 max-h-52 overflow-y-auto border-y border-[var(--d-border)] bg-[var(--d-panel)] shadow-[0_-8px_24px_rgba(0,0,0,0.35)]">
          {suggestions.map((s, i) => (
            <button
              key={s.key}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applySuggestion(s);
              }}
              onMouseEnter={() => setSuggestionIndex(i)}
              className={`flex w-full items-center gap-3 px-3 py-1.5 text-left font-mono text-[11.5px] transition ${
                i === suggestionIndex
                  ? "bg-[var(--d-selection)] text-[var(--d-fg)]"
                  : "text-[var(--d-dim)] hover:bg-[var(--d-selection)]/60"
              }`}
            >
              <span className={i === suggestionIndex ? "text-[var(--d-accent)]" : ""}>{s.label}</span>
              <span className="ml-auto truncate text-[10px] text-[var(--d-dim)]">{s.description}</span>
            </button>
          ))}
        </div>
      )}

      <div className="flex items-start gap-2 px-3 pt-2">
        <span className="mt-0.5 select-none font-mono text-[13px] text-[var(--d-accent)]">›</span>
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          rows={rows}
          spellCheck={false}
          placeholder="Ask anything · / commands · @ files · ! shell"
          aria-label="Message justcode demo"
          className="min-h-[24px] w-full resize-none bg-transparent font-mono text-[13px] leading-relaxed text-[var(--d-fg)] outline-none placeholder:text-[var(--d-dim)]"
        />
        <button
          type="button"
          onClick={onSubmit}
          disabled={value.trim() === ""}
          className="mt-0.5 rounded p-1 text-[var(--d-dim)] transition hover:bg-white/5 hover:text-[var(--d-accent)] disabled:cursor-not-allowed disabled:opacity-30"
          aria-label="Send message"
        >
          <CornerDownLeft className="h-4 w-4" />
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 px-3 pb-1.5 pt-1 font-mono text-[10px] text-[var(--d-dim)]">
        <span className="truncate">
          Ask anything · <span className="text-[var(--d-fg)]/70">/</span> commands ·{" "}
          <span className="text-[var(--d-fg)]/70">@</span> files ·{" "}
          <span className="text-[var(--d-fg)]/70">!</span> shell
        </span>
        <span className="hidden shrink-0 sm:inline">
          {busy ? "Enter queues · Esc cancels" : "Enter sends · Shift+Enter newline · Esc Esc rewind"}
        </span>
      </div>
    </div>
  );
}
