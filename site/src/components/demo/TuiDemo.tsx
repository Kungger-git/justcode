"use client";

import { RotateCcw, Palette } from "lucide-react";
import { useDemo } from "./useDemo";
import { HeaderBar } from "./HeaderBar";
import { StatusBar } from "./StatusBar";
import { Composer } from "./Composer";
import { EntryView } from "./EntryView";
import { Modals } from "./Modals";

const CHIPS = [
  { label: "fix the failing test", prompt: "fix the failing test" },
  { label: "add rate limiting", prompt: "add rate limiting" },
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
            title="Cycle theme (Ctrl+T)"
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
        aria-label="Interactive justcode terminal demo. Type a prompt, use slash commands, or press Control K for the command palette."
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
          {demo.entries.map((entry) => (
            <EntryView
              key={entry.id}
              entry={entry}
              expanded={demo.expanded[entry.id] !== false}
              onToggle={() => demo.toggleTool(entry.id)}
            />
          ))}
          {demo.entries.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center text-center font-mono text-[11px] text-[var(--d-dim)]">
              <span className="mb-1 text-[var(--d-accent)]">justcode</span>
              <p>Type a prompt, or pick a scenario below.</p>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-[var(--d-border)] bg-[var(--d-bg)] px-3 py-1.5">
          <span className="shrink-0 font-mono text-[9px] uppercase tracking-[0.16em] text-[var(--d-dim)]">
            try
          </span>
          {CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              disabled={demo.busy}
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
        />

        <Modals demo={demo} />
      </div>
    </div>
  );
}
