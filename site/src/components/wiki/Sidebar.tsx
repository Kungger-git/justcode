"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Search, ChevronDown } from "lucide-react";
import type { WikiNavSection } from "@/lib/wiki";
import { useSearch } from "./SearchProvider";

function isActive(pathname: string, slug: string) {
  return pathname.replace(/\/$/, "") === `/wiki/${slug}`;
}

function NavList({
  sections,
  pathname,
  onNavigate,
}: {
  sections: WikiNavSection[];
  pathname: string;
  onNavigate?: () => void;
}) {
  return (
    <>
      {sections.map((section) => (
        <div key={section.title} className="mt-5">
          <h2 className="px-3 font-mono text-[10px] uppercase tracking-[0.16em] text-dim">
            {section.title}
          </h2>
          <ul className="mt-1.5 space-y-0.5 border-l border-line">
            {section.pages.map((page) => {
              const active = isActive(pathname, page.slug);
              return (
                <li key={page.slug}>
                  <Link
                    href={`/wiki/${page.slug}/`}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={`-ml-px block border-l-2 py-1 pl-3 pr-2 text-[12.5px] transition ${
                      active
                        ? "border-accent bg-accent/5 text-fg"
                        : "border-transparent text-dim hover:border-line hover:text-fg"
                    }`}
                  >
                    {page.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </>
  );
}

export function Sidebar({ sections }: { sections: WikiNavSection[] }) {
  const pathname = usePathname();
  const { openSearch } = useSearch();

  return (
    <aside className="hidden lg:block">
      <div className="sticky top-24 max-h-[calc(100vh-8rem)] overflow-y-auto pb-8 pr-2">
        <button
          type="button"
          onClick={openSearch}
          className="mb-3 flex w-full items-center gap-2 rounded-md border border-line bg-panel/60 px-2.5 py-1.5 text-left font-mono text-[11px] text-dim transition hover:border-accent/40 hover:text-fg"
        >
          <Search className="h-3.5 w-3.5" aria-hidden />
          Search
          <kbd className="ml-auto rounded border border-line bg-ink px-1 py-0.5 text-[9px]">⌘K</kbd>
        </button>

        <Link
          href="/wiki/"
          className={`block rounded-md px-3 py-1.5 font-mono text-[12px] transition ${
            pathname.replace(/\/$/, "") === "/wiki"
              ? "bg-white/5 text-fg"
              : "text-dim hover:bg-white/5 hover:text-fg"
          }`}
        >
          Overview
        </Link>

        <NavList sections={sections} pathname={pathname} />
      </div>
    </aside>
  );
}

export function MobileWikiNav({ sections }: { sections: WikiNavSection[] }) {
  const pathname = usePathname();

  return (
    <details className="mb-6 rounded-lg border border-line bg-panel/40 lg:hidden">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 font-mono text-xs text-fg [&::-webkit-details-marker]:hidden">
        <ChevronDown className="h-4 w-4 text-dim" aria-hidden />
        Wiki contents
      </summary>
      <div className="border-t border-line px-1 pb-2">
        <NavList sections={sections} pathname={pathname} />
      </div>
    </details>
  );
}
