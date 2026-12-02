import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { CLI_FLAGS, KEYBINDINGS, SLASH_COMMANDS } from "@/lib/demo/data";
import { KeyTester } from "@/components/site/KeyTester";
import { PrintButton } from "@/components/site/PrintButton";

export const metadata: Metadata = {
  title: "Cheatsheet",
  description:
    "Every justcode keybinding, CLI flag, and slash command on one page, with an interactive key tester.",
  alternates: { canonical: "/cheatsheet/" },
};

const GROUPS = ["General", "Navigation", "Editing", "Modes", "View"];

export default function CheatsheetPage() {
  return (
    <div className="container-page py-12 sm:py-16">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <p className="eyebrow">Cheatsheet</p>
          <h1 className="mt-3 font-mono text-4xl font-semibold tracking-tight text-fg sm:text-5xl">
            Every shortcut<span className="tick text-accent">.</span>
          </h1>
          <p className="mt-4 text-base leading-relaxed text-dim">
            Keys, flags, and commands in one place. Press a combination in the tester to see what it
            does in the TUI.
          </p>
        </div>
        <PrintButton />
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1.2fr]">
        <KeyTester />
        <div className="rounded-xl border border-line bg-panel/40 p-5">
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-fg">
            Modes
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-dim">
            <span className="keycap">Shift</span>+<span className="keycap">Tab</span> cycles
            default → accept-edits → plan. <span className="keycap">Ctrl</span>+
            <span className="keycap">P</span> toggles plan. YOLO is available from{" "}
            <code className="font-mono text-fg">/yolo</code> or{" "}
            <code className="font-mono text-fg">--yolo</code>.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Link
              href="/wiki/keybindings/"
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-1.5 font-mono text-[11px] text-fg transition hover:border-accent/40"
            >
              Keybinding reference <ArrowRight className="h-3 w-3 text-dim" aria-hidden />
            </Link>
            <Link
              href="/wiki/tools-and-permissions/"
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-1.5 font-mono text-[11px] text-fg transition hover:border-accent/40"
            >
              Permission modes <ArrowRight className="h-3 w-3 text-dim" aria-hidden />
            </Link>
          </div>
        </div>
      </div>

      <section className="mt-12">
        <h2 className="font-mono text-xl font-semibold text-fg">TUI keys</h2>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {GROUPS.map((group) => {
            const rows = KEYBINDINGS.filter((row) => row.group === group);
            if (rows.length === 0) return null;
            return (
              <div key={group} className="overflow-hidden rounded-xl border border-line">
                <div className="border-b border-line bg-panel/60 px-4 py-2 font-mono text-[10px] uppercase tracking-wider text-dim">
                  {group}
                </div>
                <table className="w-full text-left text-sm">
                  <tbody className="divide-y divide-line">
                    {rows.map((row) => (
                      <tr key={row.keys}>
                        <td className="w-[45%] px-4 py-2 align-top">
                          <span className="flex flex-wrap gap-1">
                            {row.keys.split(" / ").map((combo) =>
                              combo.split("+").map((part) => (
                                <kbd key={`${row.keys}-${part}`} className="keycap">
                                  {part}
                                </kbd>
                              )),
                            )}
                          </span>
                        </td>
                        <td className="px-4 py-2 align-top text-[12.5px] leading-relaxed text-dim">
                          {row.action}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
        </div>
      </section>

      <section className="mt-12">
        <h2 className="font-mono text-xl font-semibold text-fg">CLI flags</h2>
        <div className="mt-4 overflow-hidden rounded-xl border border-line">
          <table className="w-full text-left text-sm">
            <tbody className="divide-y divide-line">
              {CLI_FLAGS.map((row) => (
                <tr key={row.flag}>
                  <td className="w-[48%] px-4 py-2 align-top">
                    <code className="font-mono text-[12px] text-accent">{row.flag}</code>
                  </td>
                  <td className="px-4 py-2 align-top text-[12.5px] leading-relaxed text-dim">
                    {row.description}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-12">
        <h2 className="font-mono text-xl font-semibold text-fg">Slash commands</h2>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {SLASH_COMMANDS.map((row) => (
            <div
              key={row.command}
              className="rounded-lg border border-line bg-panel/40 px-3 py-2.5"
            >
              <code className="font-mono text-[12px] text-accent">{row.command}</code>
              <p className="mt-1 text-[11.5px] leading-relaxed text-dim">{row.description}</p>
            </div>
          ))}
        </div>
      </section>

      <p className="mt-10 font-mono text-[10px] text-dim">
        Missing a binding?{" "}
        <a
          href="https://github.com/Kungger-git/justcode/issues"
          target="_blank"
          rel="noreferrer"
          className="text-accent underline underline-offset-2"
        >
          Open an issue
        </a>
        .
      </p>
    </div>
  );
}
