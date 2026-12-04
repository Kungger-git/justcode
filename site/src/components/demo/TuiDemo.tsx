"use client";

import { RotateCcw, Palette, X } from "lucide-react";
import { useDemo } from "./useDemo";
import { HeaderBar } from "./HeaderBar";
import { StatusBar } from "./StatusBar";
import { Composer } from "./Composer";
import { EntryView } from "./EntryView";
import { Modals } from "./Modals";

const CHIPS = [
  { label: "fix the failing test", prompt: "fix the failing test" },
  { label: "plan rate limiting", prompt: "add rate limiting" },
  { label: "explain this repo", prompt: "explain this repo" },
  { label: "429 error", prompt: "show a 429 error" },
  { label: "/help", prompt: "/help" },
];

export function TuiDemo() {
  const demo = useDemo();

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-panel shadow-2xl shadow-black/50">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="flex gap-1.5" aria-hidden>
          <span className="h-2.5 w-2.5 rounded-full bg-[#4a4a4a]/90" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#6e6e6e]/90" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#9a9a9a]/90" />
        </span>
        <span className="ml-1 truncate font-mono text-[11px] text-dim">
          justcode — interactive demo
        </span>
        <span className="hidden rounded border border-line px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-dim sm:inline">
          scripted
        </span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={demo.cycleTheme}
            className="flex items-center gap-1.5 rounded px-1.5 py-1 font-mono text-[10px] text-dim transition hover:bg-white/5 hover:text-fg"
            title="Cycle theme (Alt+T)"
          >
            <Palette className="h-3 w-3" aria-hidden />
            <span className="hidden sm:inline">{demo.theme}</span>
          </button>
          <button
            type="button"
            onClick={demo.reset}
            className="flex items-center gap-1.5 rounded px-1.5 py-1 font-mono text-[10px] text-dim transition hover:bg-white/5 hover:text-fg"
            title="Reset the demo"
          >
            <RotateCcw className="h-3 w-3" aria-hidden />
            <span className="hidden sm:inline">Reset</span>
          </button>
        </div>
      </div>

      <div
        ref={demo.rootRef}
        tabIndex={0}
        role="group"
        aria-label="Interactive justcode terminal demo. Type a prompt, use slash commands, or press F2 for the command palette."
        data-theme={demo.theme}
        onKeyDown={demo.onKeyDown}
        onMouseDown={(e) => {
          const tag = (e.target as HTMLElement).tagName;
          if (!["INPUT", "TEXTAREA", "BUTTON", "A", "KBD"].includes(tag)) {
            demo.rootRef.current?.focus();
          }
        }}
        className="demo-root relative flex h-[560px] flex-col overflow-hidden bg-[var(--d-bg)] text-[13px] outline-none sm:h-[630px]"
      >
        <HeaderBar model={demo.model} />

        <div
          ref={demo.transcriptRef}
          role="log"
          aria-label="Transcript"
          className="demo-scroll flex-1 space-y-3 overflow-y-auto px-3 py-3"
        >
          {demo.entries.map((entry, index) => {
            const highlighted = demo.searchMatch === index;
            return (
              <div
                key={entry.id}
                data-entry-index={index}
                className={
                  highlighted
                    ? "rounded-md ring-1 ring-[var(--d-warn)]/50 outline outline-1 outline-offset-2 outline-[var(--d-warn)]/20"
                    : undefined
                }
              >
                <EntryView
                  entry={entry}
                  expanded={demo.isExpanded(entry.id)}
                  focused={demo.focusedTool === entry.id}
                  showReasoning={demo.showReasoning}
                  onToggle={() => demo.toggleTool(entry.id)}
                />
              </div>
            );
          })}
          {demo.entries.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center text-center font-mono text-[11px] text-[var(--d-dim)]">
              <span className="mb-1 text-[var(--d-accent)]">justcode</span>
              <p>Type a prompt, or pick a scenario below.</p>
            </div>
          )}
        </div>

        {demo.search && (
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--d-border)] bg-[var(--d-panel)] px-3 py-1 font-mono text-[10.5px]">
            <span className="text-[var(--d-warn)]">
              /{demo.search.query}
              <span className="ml-1 animate-pulse">▊</span>
            </span>
            <span className="text-[var(--d-dim)]">
              {demo.search.matches.length === 0
                ? "no matches"
                : `${demo.search.current + 1}/${demo.search.matches.length} matches`}
            </span>
            <span className="ml-auto text-[var(--d-dim)]">Enter next · ↑↓ move · Esc close</span>
          </div>
        )}

        {demo.todos.length > 0 && (
          <div className="shrink-0 border-t border-[var(--d-border)] bg-[var(--d-bg)] px-3 py-1.5 font-mono text-[11px]">
            <div className="text-[9px] uppercase tracking-[0.16em] text-[var(--d-accent2)]">
              todos
            </div>
            <ul className="mt-0.5 space-y-0.5">
              {demo.todos.slice(0, 4).map((todo, index) => (
                <li key={index} className="flex items-center gap-2">
                  <span
                    className={
                      todo.status === "done"
                        ? "text-[var(--d-ok)]"
                        : todo.status === "in_progress"
                          ? "text-[var(--d-warn)]"
                          : "text-[var(--d-dim)]"
                    }
                  >
                    {todo.status === "done" ? "[x]" : todo.status === "in_progress" ? "[>]" : "[ ]"}
                  </span>
                  <span
                    className={
                      todo.status === "done"
                        ? "text-[var(--d-dim)] line-through"
                        : "text-[var(--d-fg)]"
                    }
                  >
                    {todo.text}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-[var(--d-border)] bg-[var(--d-bg)] px-3 py-1.5">
          {demo.steering.map((chip) => (
            <span
              key={chip.id}
              className="shrink-0 rounded-full border border-[var(--d-accent2)]/40 bg-[var(--d-accent2)]/10 px-2 py-0.5 font-mono text-[10px] text-[var(--d-accent2)]"
            >
              steer · {chip.text.length > 24 ? `${chip.text.slice(0, 24)}…` : chip.text}
            </span>
          ))}
          {demo.queued.map((chip) => (
            <span
              key={chip.id}
              className="shrink-0 rounded-full border border-[var(--d-warn)]/40 bg-[var(--d-warn)]/10 px-2 py-0.5 font-mono text-[10px] text-[var(--d-warn)]"
            >
              queued · {chip.text.length > 24 ? `${chip.text.slice(0, 24)}…` : chip.text}
            </span>
          ))}
          {demo.pastes.map((paste) => (
            <span
              key={paste.id}
              className="flex shrink-0 items-center gap-1 rounded-full border border-[var(--d-accent)]/40 bg-[var(--d-accent)]/10 px-2 py-0.5 font-mono text-[10px] text-[var(--d-accent)]"
            >
              paste #{paste.id.replace("paste-", "")} · {paste.lines} lines
              <button
                type="button"
                onClick={() => demo.removePaste(paste.id)}
                className="rounded p-0.5 hover:bg-white/10"
                aria-label="Remove pasted text"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}

          <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.16em] text-[var(--d-dim)]">
            try
          </span>
          {CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              onClick={() => void demo.submit(chip.prompt)}
              className="shrink-0 rounded-full border border-[var(--d-border)] px-2 py-0.5 font-mono text-[10px] text-[var(--d-dim)] transition hover:border-[var(--d-accent)]/50 hover:text-[var(--d-accent)] disabled:cursor-not-allowed disabled:opacity-40"
            >
              {chip.label}
            </button>
          ))}
        </div>

        <Composer
          value={demo.composer}
          onChange={demo.setComposer}
          onSubmit={() => void demo.submit(demo.composer)}
          onKeyDown={demo.onComposerKeyDown}
          onPaste={demo.onPaste}
          suggestions={demo.suggestions}
          suggestionIndex={demo.suggestionIndex}
          setSuggestionIndex={demo.setSuggestionIndex}
          applySuggestion={demo.applySuggestion}
          busy={demo.busy}
        />

        <StatusBar
          mode={demo.mode}
          yolo={demo.yolo}
          status={demo.status}
          input={demo.usage.input}
          output={demo.usage.output}
          cost={demo.usage.cost}
          contextPct={demo.contextPct}
          effort={demo.effort}
          theme={demo.theme}
          busy={demo.busy}
          elapsed={demo.elapsed}
          rate={demo.rate}
          search={demo.search}
          mouseCapture={demo.mouseCapture}
        />

        <Modals demo={demo} />
      </div>
    </div>
  );
}
