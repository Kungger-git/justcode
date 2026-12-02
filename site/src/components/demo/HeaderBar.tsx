import { CWD, ENDPOINT } from "@/lib/demo/data";

export function HeaderBar({ model }: { model: string }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-[var(--d-border)] bg-[var(--d-panel)] px-3 py-1.5 font-mono text-[11px]">
      <span className="shrink-0 font-semibold text-[var(--d-fg)]">
        justcode <span className="font-normal text-[var(--d-dim)]">v0.1.0</span>
      </span>
      <span className="hidden shrink-0 text-[var(--d-border)] sm:inline">|</span>
      <span className="hidden truncate text-[var(--d-fg)]/85 sm:inline">{CWD}</span>
      <span className="hidden shrink-0 text-[var(--d-dim)] sm:inline">·</span>
      <span className="min-w-0 flex-1 truncate text-[var(--d-accent)]">{model}</span>
      <span className="hidden shrink-0 text-[var(--d-dim)] lg:inline">· {ENDPOINT}</span>
      <span className="ml-1 flex shrink-0 items-center gap-1.5">
        <span
          className="h-1.5 w-1.5 rounded-full bg-[var(--d-ok)]"
          style={{ boxShadow: "0 0 6px var(--d-ok)" }}
        />
        <span className="text-[var(--d-dim)]">online</span>
      </span>
    </div>
  );
}
