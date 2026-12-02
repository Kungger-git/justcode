"use client";

import { Search } from "lucide-react";
import { useSearch } from "./SearchProvider";

export function SearchTrigger({ label = "Search the wiki" }: { label?: string }) {
  const { openSearch } = useSearch();
  return (
    <button
      type="button"
      onClick={openSearch}
      className="mt-6 flex w-full max-w-md items-center gap-3 rounded-lg border border-line bg-panel/60 px-3 py-2.5 text-left text-sm text-dim transition hover:border-accent/40 hover:text-fg"
    >
      <Search className="h-4 w-4" aria-hidden />
      <span>{label}</span>
      <kbd className="ml-auto rounded border border-line bg-ink px-1.5 py-0.5 font-mono text-[10px]">
        ⌘K
      </kbd>
    </button>
  );
}
