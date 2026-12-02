import Link from "next/link";
import { footerGroups, site } from "@/lib/site";
import { GithubIcon } from "./icons";

export function Footer() {
  return (
    <footer className="border-t border-line bg-panel/30">
      <div className="container-page py-14">
        <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div>
            <Link href="/" className="flex items-center gap-2.5" aria-label="justcode home">
              <span className="flex h-8 w-8 items-center justify-center rounded-md border border-accent/30 bg-accent/10 font-mono text-sm font-bold text-accent">
                {">_"}
              </span>
              <span className="font-mono text-[15px] font-semibold text-fg">justcode</span>
            </Link>
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-dim">
              A terminal coding assistant with a full-screen Rust TUI and a small,
              dependency-free Node agent.
            </p>
            <p className="mt-4 font-mono text-[11px] text-dim/80">
              <span className="text-ok">●</span> no accounts · no telemetry · MIT
            </p>
          </div>

          {footerGroups.map((group) => (
            <div key={group.title}>
              <h2 className="font-mono text-[11px] uppercase tracking-[0.16em] text-dim">
                {group.title}
              </h2>
              <ul className="mt-3 space-y-2">
                {group.links.map((link) => (
                  <li key={link.href}>
                    {"external" in link && link.external ? (
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm text-dim transition hover:text-fg"
                      >
                        {link.label}
                      </a>
                    ) : (
                      <Link
                        href={link.href}
                        className="text-sm text-dim transition hover:text-fg"
                      >
                        {link.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-12 flex flex-col gap-4 border-t border-line pt-6 text-xs text-dim sm:flex-row sm:items-center sm:justify-between">
          <p className="font-mono">
            © {new Date().getFullYear()} justcode · MIT licensed
          </p>
          <div className="flex flex-wrap items-center gap-5">
            <Link href="/wiki/security/" className="transition hover:text-fg">
              Security & privacy
            </Link>
            <a href="/llms.txt" className="font-mono transition hover:text-fg">
              llms.txt
            </a>
            <a
              href={site.repo}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 transition hover:text-fg"
            >
              <GithubIcon className="h-3.5 w-3.5" /> Kungger-git/justcode
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
