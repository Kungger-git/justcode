import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, BookOpen, LifeBuoy, Rocket, Settings, Terminal } from "lucide-react";
import { GithubIcon } from "@/components/site/icons";
import { getAllPages, getNavigation } from "@/lib/wiki";
import { SearchTrigger } from "@/components/wiki/SearchTrigger";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "Wiki",
  description:
    "Installation, configuration, TUI keybindings, CLI reference, tools, permissions, model fallbacks, and troubleshooting for justcode.",
  alternates: { canonical: "/wiki/" },
};

const START = [
  { slug: "installation", icon: Rocket, label: "Install justcode" },
  { slug: "tui", icon: Terminal, label: "Learn the TUI" },
  { slug: "configuration", icon: Settings, label: "Configure a model" },
  { slug: "troubleshooting", icon: LifeBuoy, label: "Fix a problem" },
];

export default function WikiIndexPage() {
  const sections = getNavigation();
  const pages = getAllPages();
  const starts = START.map((item) => {
    const page = pages.find((p) => p.slug === item.slug);
    return page ? { ...item, page } : null;
  }).filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <div className="container-page py-12 sm:py-16">
      <div className="max-w-2xl">
        <p className="eyebrow">Wiki</p>
        <h1 className="mt-3 font-mono text-4xl font-semibold tracking-tight text-fg sm:text-5xl">
          Everything justcode<span className="tick text-accent">.</span>
        </h1>
        <p className="mt-4 text-base leading-relaxed text-dim">
          Installation, the full TUI and CLI reference, every configuration key, and the internals
          behind the JSONL boundary. Searchable, static, and editable on GitHub.
        </p>
        <SearchTrigger />
      </div>

      <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {starts.map(({ slug, icon: Icon, label, page }) => (
          <Link
            key={slug}
            href={`/wiki/${slug}/`}
            className="group rounded-lg border border-line bg-panel/40 p-4 transition hover:border-accent/40 hover:bg-panel/70"
          >
            <Icon className="h-4.5 w-4.5 text-accent" aria-hidden />
            <p className="mt-3 font-mono text-[12px] font-semibold text-fg">{label}</p>
            <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-dim">
              {page.description}
            </p>
            <span className="mt-3 flex items-center gap-1 font-mono text-[10px] text-accent opacity-0 transition group-hover:opacity-100">
              Open <ArrowRight className="h-3 w-3" aria-hidden />
            </span>
          </Link>
        ))}
      </div>

      <div className="mt-14 grid gap-10 md:grid-cols-2">
        {sections.map((section) => (
          <section key={section.title}>
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-accent2" aria-hidden />
              <h2 className="font-mono text-sm font-semibold text-fg">{section.title}</h2>
              <span className="font-mono text-[10px] text-dim">{section.pages.length}</span>
            </div>
            <ul className="mt-3 divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel/30">
              {section.pages.map((page) => (
                <li key={page.slug}>
                  <Link
                    href={`/wiki/${page.slug}/`}
                    className="group flex items-start gap-3 px-4 py-3 transition hover:bg-white/[0.03]"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-fg group-hover:text-accent">
                        {page.title}
                      </p>
                      <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-dim">
                        {page.description}
                      </p>
                    </div>
                    <ArrowRight
                      className="mt-1 h-3.5 w-3.5 shrink-0 text-dim transition group-hover:translate-x-0.5 group-hover:text-accent"
                      aria-hidden
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <div className="mt-14 flex flex-col gap-3 rounded-xl border border-line bg-panel/40 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <GithubIcon className="mt-0.5 h-4 w-4 shrink-0 text-dim" />
          <p className="text-sm leading-relaxed text-dim">
            The wiki is MDX in the repository. Found a mistake or a missing example?{" "}
            <a
              href={`${site.repo}/tree/${site.repoBranch}/site/content/wiki`}
              target="_blank"
              rel="noreferrer"
              className="text-accent underline underline-offset-2"
            >
              Edit it on GitHub
            </a>
            .
          </p>
        </div>
        <Link
          href="/wiki/introduction/"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-2 font-mono text-xs text-fg transition hover:border-accent/40"
        >
          Start with the introduction <ArrowRight className="h-3.5 w-3.5 text-dim" aria-hidden />
        </Link>
      </div>
    </div>
  );
}
