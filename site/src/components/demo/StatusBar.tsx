import type { Mode, ThemeName } from "@/lib/demo/types";
import { MODE_LABELS } from "@/lib/demo/data";

const MODE_STYLES: Record<Mode, string> = {
  plan: "border-[var(--d-warn)]/40 bg-[var(--d-warn)]/10 text-[var(--d-warn)]",
  build: "border-[var(--d-ok)]/40 bg-[var(--d-ok)]/10 text-[var(--d-ok)]",
};

function fmt(n: number) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
}

export function StatusBar({
  mode,
  yolo,
  status,
  input,
  output,
  cost,
  contextPct,
  effort,
  theme,
  busy,
}: {
  mode: Mode;
  yolo: boolean;
  status: string;
  input: number;
  output: number;
  cost: number;
  contextPct: number;
  effort: string;
  theme: ThemeName;
  busy: boolean;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--d-border)] bg-[var(--d-panel)] px-3 py-1 font-mono text-[10px] text-[var(--d-dim)]">
      <span className="flex items-center gap-1.5">
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            busy ? "animate-pulse bg-[var(--d-warn)]" : "bg-[var(--d-ok)]"
          }`}
        />
        <span className={busy ? "text-[var(--d-warn)]" : "text-[var(--d-fg)]/80"}>{status}</span>
      </span>

      <span
        className={`rounded border px-1.5 py-0.5 text-[9px] uppercase tracking-wider ${MODE_STYLES[mode]}`}
      >
        {MODE_LABELS[mode]}
      </span>

      {yolo && (
        <span className="rounded border border-[var(--d-err)]/40 bg-[var(--d-err)]/10 px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-[var(--d-err)]">
          YOLO
        </span>
      )}

      <span className="hidden items-center gap-1 sm:flex">
        <span className="text-[var(--d-accent2)]">main</span>
        <span className="text-[var(--d-warn)]">*</span>
      </span>

      <span className="hidden md:inline">Ctrl+K palette</span>
      <span className="hidden lg:inline">Ctrl+O models</span>
      <span className="hidden xl:inline">Shift+Tab mode</span>

      <span className="ml-auto flex items-center gap-3">
        <span className="hidden sm:inline">{theme}</span>
        <span>
          {fmt(input)}↑ {fmt(output)}↓
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-1 w-14 overflow-hidden rounded-full bg-[var(--d-border)]">
            <span
              className="block h-full rounded-full bg-[var(--d-accent)]"
              style={{ width: `${contextPct}%` }}
            />
          </span>
          {contextPct}%
        </span>
        <span className="text-[var(--d-warn)]">${cost.toFixed(4)}</span>
        <span className="hidden sm:inline">effort:{effort}</span>
      </span>
    </div>
  );
}
