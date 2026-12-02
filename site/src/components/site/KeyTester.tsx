"use client";

import { useMemo, useState } from "react";
import { Keyboard } from "lucide-react";
import { KEYBINDINGS } from "@/lib/demo/data";

function normalize(combo: string) {
  return combo
    .split("+")
    .map((part) => (part.length === 1 ? part.toUpperCase() : part))
    .join("+");
}

const BINDINGS = new Map<string, string>();
for (const binding of KEYBINDINGS) {
  for (const combo of binding.keys.split(" / ")) {
    BINDINGS.set(normalize(combo.trim()), binding.action);
  }
}

export function KeyTester() {
  const [last, setLast] = useState<string | null>(null);
  const [action, setAction] = useState<string | null>(null);

  const hint = useMemo(() => {
    if (!last) return "Click this box, then press a shortcut.";
    return BINDINGS.get(normalize(last)) ?? "No justcode binding for that combination.";
  }, [last]);

  function onKeyDown(e: React.KeyboardEvent) {
    const parts: string[] = [];
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    if (e.metaKey) parts.push("Meta");
    const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    parts.push(key);
    const combo = parts.join("+");
    const matched = BINDINGS.get(normalize(combo));
    if (matched) e.preventDefault();
    setLast(combo);
    setAction(matched ?? null);
  }

  return (
    <div
      tabIndex={0}
      role="application"
      aria-label="Keybinding tester"
      onKeyDown={onKeyDown}
      className="group rounded-xl border border-line bg-panel/40 p-5 outline-none transition focus:border-accent/60 focus:bg-panel/70"
    >
      <div className="flex items-center gap-2">
        <Keyboard className="h-4 w-4 text-accent" aria-hidden />
        <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-fg">
          Key tester
        </h2>
        <span className="ml-auto font-mono text-[10px] text-dim">focus the box</span>
      </div>

      <div className="mt-5 flex flex-col items-center gap-3 text-center">
        <div className="min-h-[2.5rem] font-mono text-2xl text-fg">
          {last ? (
            <span className="rounded-md border border-accent/40 bg-accent/10 px-3 py-1 text-accent">
              {last}
            </span>
          ) : (
            <span className="text-dim">—</span>
          )}
        </div>
        <p className={`text-sm ${action ? "text-ok" : "text-dim"}`}>{hint}</p>
        {last && (
          <button
            type="button"
            onClick={() => {
              setLast(null);
              setAction(null);
            }}
            className="font-mono text-[10px] text-dim underline underline-offset-2 hover:text-fg"
          >
            reset
          </button>
        )}
      </div>
    </div>
  );
}
