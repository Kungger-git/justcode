"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Search, X, CornerDownLeft, Loader2 } from "lucide-react";

type PagefindResult = {
  url: string;
  excerpt: string;
  meta?: { title?: string };
};

type PagefindModule = {
  options?: (opts: Record<string, unknown>) => Promise<void> | void;
  search: (query: string) => Promise<{ results: Array<{ data: () => Promise<PagefindResult> }> }>;
};

let pagefindPromise: Promise<PagefindModule> | null = null;

function loadPagefind(): Promise<PagefindModule> {
  if (!pagefindPromise) {
    pagefindPromise = (async () => {
      // Bypass the bundler: Pagefind assets only exist after the production build.
      const dynamicImport = new Function("u", "return import(u)") as (
        u: string,
      ) => Promise<PagefindModule>;
      const mod = await dynamicImport("/pagefind/pagefind.js");
      if (mod.options) await mod.options({ excerptLength: 26 });
      return mod;
    })();
  }
  return pagefindPromise;
}

export function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PagefindResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setResults([]);
    setError(null);
    setActive(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q) {
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }
    const id = ++requestId.current;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const pagefind = await loadPagefind();
        const search = await pagefind.search(q);
        const data = await Promise.all(search.results.slice(0, 9).map((r) => r.data()));
        if (id !== requestId.current) return;
        setResults(data);
        setActive(0);
        setError(null);
      } catch {
        if (id !== requestId.current) return;
        setResults([]);
        setError(
          "Search index is generated during the production build. Run npm run build, or browse the wiki directly.",
        );
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    }, 140);
    return () => window.clearTimeout(timer);
  }, [query, open]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => Math.min(i + 1, results.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => Math.max(i - 1, 0));
      } else if (e.key === "Enter" && results[active]) {
        e.preventDefault();
        window.location.href = results[active].url;
      }
    },
    [results, active],
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center px-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Search the wiki"
    >
      <button
        type="button"
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        aria-label="Close search"
        onClick={onClose}
      />
      <div className="relative w-full max-w-2xl overflow-hidden rounded-xl border border-line bg-panel shadow-2xl shadow-black/60">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search className="h-4 w-4 shrink-0 text-dim" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search the wiki…"
            className="h-14 w-full bg-transparent font-mono text-sm text-fg outline-none placeholder:text-dim"
            aria-label="Search query"
          />
          {loading && <Loader2 className="h-4 w-4 animate-spin text-dim" aria-hidden />}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-dim transition hover:bg-white/5 hover:text-fg"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {error && (
            <p className="px-3 py-6 text-center text-sm leading-relaxed text-warn">{error}</p>
          )}
          {!error && !query.trim() && (
            <div className="px-3 py-6 text-center text-sm text-dim">
              Search pages, commands, configuration keys, and troubleshooting.
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                {["installation", "fallbacks", "permissions", "429"].map((term) => (
                  <button
                    key={term}
                    type="button"
                    onClick={() => setQuery(term)}
                    className="rounded-full border border-line px-3 py-1 font-mono text-xs text-dim transition hover:border-accent/50 hover:text-accent"
                  >
                    {term}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!error && query.trim() && !loading && results.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-dim">No matches for “{query}”.</p>
          )}
          {results.map((r, i) => (
            <a
              key={r.url}
              href={r.url}
              onMouseEnter={() => setActive(i)}
              className={`block rounded-lg px-3 py-2.5 transition ${
                i === active ? "bg-accent/10" : "hover:bg-white/5"
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-sm font-medium text-fg">
                  {r.meta?.title ?? r.url}
                </span>
                <CornerDownLeft
                  className={`h-3.5 w-3.5 shrink-0 ${i === active ? "text-accent" : "text-transparent"}`}
                  aria-hidden
                />
              </div>
              <p
                className="mt-1 line-clamp-2 text-xs leading-relaxed text-dim [&_mark]:bg-accent/20 [&_mark]:text-accent"
                dangerouslySetInnerHTML={{ __html: r.excerpt }}
              />
              <span className="mt-1 block truncate font-mono text-[10px] text-dim/70">{r.url}</span>
            </a>
          ))}
        </div>

        <div className="flex items-center justify-between border-t border-line px-4 py-2 text-[11px] text-dim">
          <span className="flex items-center gap-2">
            <span className="keycap">↑</span>
            <span className="keycap">↓</span> navigate
            <span className="keycap ml-2">↵</span> open
          </span>
          <span className="font-mono">Pagefind · static index</span>
        </div>
      </div>
    </div>
  );
}
