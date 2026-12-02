import Link from "next/link";
import { ArrowLeft, Search, Terminal } from "lucide-react";

export default function NotFound() {
  return (
    <div className="container-page flex min-h-[60vh] flex-col items-center justify-center py-20 text-center">
      <div className="font-mono text-[11px] uppercase tracking-[0.2em] text-dim">
        <span className="text-err">error</span> · 404
      </div>
      <h1 className="mt-4 font-mono text-5xl font-semibold tracking-tight text-fg sm:text-6xl">
        Not found<span className="tick text-accent">.</span>
      </h1>
      <p className="mt-4 max-w-md text-sm leading-relaxed text-dim">
        That path does not exist. Maybe it was renamed, or maybe the agent hallucinated a link.
      </p>

      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2.5 font-mono text-sm font-semibold text-ink transition hover:bg-accent/90"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> Home
        </Link>
        <Link
          href="/wiki/"
          className="inline-flex items-center gap-2 rounded-md border border-line bg-panel/60 px-4 py-2.5 font-mono text-sm text-fg transition hover:border-accent/40"
        >
          <Search className="h-4 w-4 text-dim" aria-hidden /> Browse the wiki
        </Link>
      </div>

      <div className="mt-12 w-full max-w-md overflow-hidden rounded-lg border border-line bg-panel/40 text-left">
        <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 font-mono text-[10px] text-dim">
          <Terminal className="h-3 w-3" aria-hidden /> terminal
        </div>
        <pre className="px-3 py-3 font-mono text-[12px] leading-relaxed text-fg/80">
          <code>
            <span className="text-accent">$</span> justcode
            {"\n"}
            <span className="text-dim">› </span>explain this 404
            {"\n"}
            <span className="text-err">error</span> no such route: /404
          </code>
        </pre>
      </div>
    </div>
  );
}
