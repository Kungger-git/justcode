"use client";

import { Check, X, Terminal, Search, Monitor, Clock, RotateCcw } from "lucide-react";
import { HELP_KEYS } from "@/lib/demo/data";
import type { PickerRow } from "@/lib/demo/types";
import type { Demo } from "./useDemo";
import { DiffView } from "./DiffView";

function Shell({
  title,
  icon,
  onClose,
  children,
  footer,
}: {
  title: string;
  icon: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div
      className="absolute inset-0 z-20 flex items-center justify-center bg-black/60 p-3 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex max-h-[90%] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-[var(--d-border)] bg-[var(--d-panel)] shadow-2xl"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--d-border)] px-3 py-2">
          <span className="text-[var(--d-accent)]">{icon}</span>
          <h2 className="font-mono text-[12px] font-semibold text-[var(--d-fg)]">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto rounded p-1 text-[var(--d-dim)] transition hover:bg-white/5 hover:text-[var(--d-fg)]"
            aria-label="Close dialog"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && (
          <div className="shrink-0 border-t border-[var(--d-border)] px-3 py-1.5 font-mono text-[10px] text-[var(--d-dim)]">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

function Picker({
  demo,
  title,
  icon,
  footer,
  activeKey,
}: {
  demo: Demo;
  title: string;
  icon: React.ReactNode;
  footer: string;
  activeKey?: string;
}) {
  const rows = demo.pickerRows;
  const selected = Math.min(demo.suggestionIndex, Math.max(0, rows.length - 1));

  return (
    <Shell title={title} icon={icon} onClose={demo.closeModal} footer={footer}>
      <div className="border-b border-[var(--d-border)] px-3 py-1.5 font-mono text-[10.5px] text-[var(--d-dim)]">
        <span className="text-[var(--d-accent2)]">filter</span>{" "}
        <span className="text-[var(--d-fg)]">{demo.pickerFilter}</span>
        <span className="ml-px inline-block animate-pulse text-[var(--d-accent)]">▊</span>
      </div>

      <div className="p-2">
        {rows.length === 0 && (
          <p className="px-2 py-3 font-mono text-[11px] text-[var(--d-dim)]">No matches.</p>
        )}
        {rows.map((row: PickerRow, index: number) => {
          const isSelected = index === selected;
          const isActive = activeKey !== undefined && row.key === activeKey;
          return (
            <button
              key={row.key}
              type="button"
              onMouseEnter={() => demo.setSuggestionIndex(index)}
              onClick={() => demo.choosePickerRow(row)}
              className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left transition ${
                isSelected ? "bg-[var(--d-selection)]" : "hover:bg-white/5"
              }`}
            >
              <span
                className={`w-2 shrink-0 select-none text-[var(--d-accent)] ${
                  isSelected ? "opacity-100" : "opacity-0"
                }`}
              >
                ▸
              </span>
              <span
                className={`min-w-0 flex-1 truncate font-mono text-[11.5px] ${
                  isSelected || isActive ? "text-[var(--d-accent)]" : "text-[var(--d-fg)]"
                }`}
              >
                {row.label}
              </span>
              {row.description && (
                <span className="hidden shrink-0 font-mono text-[9.5px] text-[var(--d-dim)] sm:inline">
                  {row.description}
                </span>
              )}
              {row.meta && (
                <span className="shrink-0 font-mono text-[9.5px] text-[var(--d-dim)]">
                  {row.meta}
                </span>
              )}
              {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--d-ok)]" />}
            </button>
          );
        })}
      </div>
    </Shell>
  );
}

export function Modals({ demo }: { demo: Demo }) {
  if (!demo.modal) return null;

  if (demo.modal === "permission" && demo.permission) {
    const req = demo.permission;
    return (
      <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/65 p-3 backdrop-blur-[2px]">
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Permission required"
          className="flex max-h-[92%] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-[var(--d-warn)]/40 bg-[var(--d-panel)] shadow-2xl"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--d-border)] px-3 py-2">
            <span className="rounded border border-[var(--d-warn)]/40 bg-[var(--d-warn)]/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-[var(--d-warn)]">
              permission
            </span>
            <span className="font-mono text-[12px] font-semibold text-[var(--d-tool)]">{req.tool}</span>
            <span className="min-w-0 truncate font-mono text-[11px] text-[var(--d-fg)]">{req.title}</span>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {req.diff && (
              <div className="overflow-hidden rounded border border-[var(--d-border)] bg-[var(--d-code)]">
                <DiffView lines={req.diff.lines} />
              </div>
            )}
            {req.command && (
              <pre className="overflow-x-auto rounded border border-[var(--d-border)] bg-[var(--d-code)] px-3 py-2 font-mono text-[11.5px] text-[var(--d-fg)]">
                <span className="text-[var(--d-accent)]">$ </span>
                {req.command}
              </pre>
            )}
            <p className="mt-3 text-[11px] leading-relaxed text-[var(--d-dim)]">
              The exact change is shown above. Writes and edits stay inside the workspace unless
              <span className="font-mono text-[var(--d-fg)]"> allowOutsideWorkspace </span>
              is enabled.
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap gap-2 border-t border-[var(--d-border)] p-3">
            <button
              type="button"
              autoFocus
              onClick={() => demo.answerPermission("allow")}
              className="flex items-center gap-2 rounded-md bg-[var(--d-accent)] px-3 py-1.5 font-mono text-[11px] font-semibold text-[var(--d-bg)] transition hover:brightness-110"
            >
              Allow once <kbd className="rounded bg-black/20 px-1 text-[9px]">y</kbd>
            </button>
            <button
              type="button"
              onClick={() => demo.answerPermission("allow-session")}
              className="flex items-center gap-2 rounded-md border border-[var(--d-border)] px-3 py-1.5 font-mono text-[11px] text-[var(--d-fg)] transition hover:bg-white/5"
            >
              Allow for session <kbd className="text-[9px] text-[var(--d-dim)]">a</kbd>
            </button>
            <button
              type="button"
              onClick={() => demo.answerPermission("deny")}
              className="ml-auto flex items-center gap-2 rounded-md border border-[var(--d-err)]/40 px-3 py-1.5 font-mono text-[11px] text-[var(--d-err)] transition hover:bg-[var(--d-err)]/10"
            >
              Deny <kbd className="text-[9px] opacity-60">n</kbd>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (demo.modal === "help") {
    return (
      <Shell
        title="Help & keybindings"
        icon={<Terminal className="h-4 w-4" />}
        onClose={demo.closeModal}
        footer="Esc closes · bindings can be remapped in keybindings.json"
      >
        <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 p-3 sm:grid-cols-2">
          {HELP_KEYS.map(([key, action]) => (
            <div key={key} className="flex items-center gap-2">
              <kbd className="keycap shrink-0 border-[var(--d-border)] bg-[var(--d-code)] text-[var(--d-fg)]">
                {key}
              </kbd>
              <span className="text-[11px] text-[var(--d-dim)]">{action}</span>
            </div>
          ))}
        </div>
        <div className="mx-3 mb-3 mt-1 rounded border border-[var(--d-border)] bg-[var(--d-code)] px-3 py-2 font-mono text-[10.5px] leading-relaxed text-[var(--d-dim)]">
          <span className="text-[var(--d-ok)]">●</span> openrouter.ai/api/v1 · key configured ·
          DeepSeek V4.1 Flash
        </div>
      </Shell>
    );
  }

  if (demo.modal === "models") {
    return (
      <Picker
        demo={demo}
        title="Models"
        icon={<Monitor className="h-4 w-4" />}
        activeKey={demo.model}
        footer="↑↓ move · type to filter · Enter choose · Esc close"
      />
    );
  }

  if (demo.modal === "sessions") {
    return (
      <Picker
        demo={demo}
        title="Sessions"
        icon={<Clock className="h-4 w-4" />}
        footer="↑↓ move · type to filter · Enter resume · Ctrl+F fork · Esc close"
      />
    );
  }

  if (demo.modal === "palette") {
    return (
      <Picker
        demo={demo}
        title="Command palette"
        icon={<Search className="h-4 w-4" />}
        footer="↑↓ move · type to filter · Enter run · Esc close"
      />
    );
  }

  if (demo.modal === "rewind") {
    return (
      <Picker
        demo={demo}
        title="Rewind"
        icon={<RotateCcw className="h-4 w-4" />}
        footer="↑↓ move · type to filter · Enter rewind · Esc close"
      />
    );
  }

  return null;
}
