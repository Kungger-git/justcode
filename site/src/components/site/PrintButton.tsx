"use client";

import { Printer } from "lucide-react";

export function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="no-print inline-flex items-center gap-2 rounded-md border border-line bg-panel/60 px-3 py-2 font-mono text-xs text-dim transition hover:border-accent/40 hover:text-fg"
    >
      <Printer className="h-3.5 w-3.5" aria-hidden />
      Print
    </button>
  );
}
