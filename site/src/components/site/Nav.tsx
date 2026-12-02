"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Menu, Search, X, ArrowUpRight } from "lucide-react";
import { navLinks, site } from "@/lib/site";
import { GithubIcon } from "./icons";
import { useSearch } from "@/components/wiki/SearchProvider";

function isActive(pathname: string, href: string) {
  if (href === "/wiki/" || href.startsWith("/wiki")) {
    return pathname.startsWith("/wiki");
  }
  if (href.startsWith("/#")) return false;
  return pathname === href || pathname === href.replace(/\/$/, "");
}

export function Nav() {
  const pathname = usePathname();
  const { openSearch } = useSearch();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  return (
    <header
      className={`sticky top-0 z-50 border-b transition-colors ${
        scrolled
          ? "border-line bg-ink/85 backdrop-blur-md"
          : "border-transparent bg-ink/40 backdrop-blur-sm"
      }`}
    >
      <div className="container-page flex h-16 items-center gap-4">
        <Link href="/" className="group flex items-center gap-2.5" aria-label="justcode home">
          <span className="flex h-8 w-8 items-center justify-center rounded-md border border-accent/30 bg-accent/10 font-mono text-sm font-bold text-accent transition group-hover:border-accent/60 group-hover:bg-accent/15">
            {">_"}
          </span>
          <span className="font-mono text-[15px] font-semibold tracking-tight text-fg">
            justcode
          </span>
        </Link>

        <nav className="ml-4 hidden items-center gap-1 lg:flex" aria-label="Primary">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={`rounded-md px-2.5 py-1.5 text-sm transition ${
                isActive(pathname, link.href)
                  ? "bg-white/5 text-fg"
                  : "text-dim hover:bg-white/5 hover:text-fg"
              }`}
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={openSearch}
            className="hidden items-center gap-2 rounded-md border border-line bg-panel/60 px-2.5 py-1.5 text-xs text-dim transition hover:border-accent/40 hover:text-fg sm:flex"
            aria-label="Search the wiki"
          >
            <Search className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden md:inline">Search</span>
            <kbd className="hidden rounded border border-line bg-ink px-1 py-0.5 font-mono text-[10px] text-dim md:inline">
              ⌘K
            </kbd>
          </button>

          <a
            href={site.repo}
            target="_blank"
            rel="noreferrer"
            className="hidden rounded-md p-2 text-dim transition hover:bg-white/5 hover:text-fg sm:block"
            aria-label="justcode on GitHub"
          >
            <GithubIcon className="h-4.5 w-4.5" />
          </a>

          <Link
            href="/#install"
            className="hidden items-center gap-1.5 rounded-md bg-accent px-3.5 py-2 font-mono text-xs font-semibold text-ink transition hover:bg-accent/90 sm:flex"
          >
            Install
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </Link>

          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="rounded-md p-2 text-fg transition hover:bg-white/5 lg:hidden"
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? "Close menu" : "Open menu"}
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {open && (
        <div id="mobile-nav" className="border-t border-line bg-ink/95 backdrop-blur-md lg:hidden">
          <nav className="container-page flex flex-col py-3" aria-label="Mobile">
            {navLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="rounded-md px-2 py-2.5 text-sm text-dim transition hover:bg-white/5 hover:text-fg"
              >
                {link.label}
              </Link>
            ))}
            <div className="my-2 h-px bg-line" />
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                openSearch();
              }}
              className="flex items-center gap-2 rounded-md px-2 py-2.5 text-left text-sm text-dim transition hover:bg-white/5 hover:text-fg"
            >
              <Search className="h-4 w-4" aria-hidden /> Search the wiki
            </button>
            <a
              href={site.repo}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-2 rounded-md px-2 py-2.5 text-sm text-dim transition hover:bg-white/5 hover:text-fg"
            >
              <GithubIcon className="h-4 w-4" /> GitHub
            </a>
            <Link
              href="/#install"
              className="mt-2 rounded-md bg-accent px-3 py-2.5 text-center font-mono text-sm font-semibold text-ink"
            >
              Install justcode
            </Link>
          </nav>
        </div>
      )}
    </header>
  );
}
