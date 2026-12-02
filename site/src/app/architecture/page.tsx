import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Layers } from "lucide-react";
import { ArchitectureDiagram } from "@/components/site/ArchitectureDiagram";
import { CodeBlock } from "@/components/site/CodeBlock";

export const metadata: Metadata = {
  title: "Architecture",
  description:
    "How justcode joins a Rust ratatui front end to a dependency-free Node agent over one JSONL boundary.",
  alternates: { canonical: "/architecture/" },
};

const CONTRACT = `// TUI -> agent (illustrative shapes)
{"type":"prompt","text":"fix the failing test"}
{"type":"permission","id":"req_1","answer":"allow"}
{"type":"shutdown"}

// agent -> TUI
{"type":"text","text":"Let me read the test."}
{"type":"reasoning","text":"The failure points at retry-after."}
{"type":"tool","name":"read","path":"test/provider.test.ts"}
{"type":"usage","input":18432,"output":1318}`;

export default function ArchitecturePage() {
  return (
    <div className="container-page py-12 sm:py-16">
      <div className="max-w-2xl">
        <p className="eyebrow">Architecture</p>
        <h1 className="mt-3 font-mono text-4xl font-semibold tracking-tight text-fg sm:text-5xl">
          One boundary<span className="tick text-accent">.</span> Two runtimes.
        </h1>
        <p className="mt-4 text-base leading-relaxed text-dim">
          A Rust full-screen UI and a small Node agent, joined by one JSON object per line. Run the
          turn below, or click any component.
        </p>
      </div>

      <div className="mt-8">
        <ArchitectureDiagram />
      </div>

      <div className="mt-12 grid gap-10 lg:grid-cols-2">
        <div>
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-accent2" aria-hidden />
            <h2 className="font-mono text-lg font-semibold text-fg">The contract</h2>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-dim">
            The TUI spawns <code className="font-mono text-fg">src/rpc.ts</code> and speaks JSONL
            over stdio. The shapes below are illustrative; the real types live in{" "}
            <code className="font-mono text-fg">tui/src/protocol.rs</code>.
          </p>
          <CodeBlock className="mt-4" title="JSONL exchange" lang="jsonl" code={CONTRACT} />
        </div>

        <div>
          <h2 className="font-mono text-lg font-semibold text-fg">Why split it this way?</h2>
          <ul className="mt-3 space-y-3 text-sm leading-relaxed text-dim">
            <li className="flex gap-2">
              <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-accent" />
              <span>
                <strong className="text-fg">Responsive rendering.</strong> The UI never blocks on
                the network; it renders events as they arrive.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-accent" />
              <span>
                <strong className="text-fg">A narrow seam.</strong> The agent could be replaced by
                a native Rust implementation without changing the UI contract.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-accent" />
              <span>
                <strong className="text-fg">One agent for TUI and CLI.</strong> Both front ends
                share the same tool loop, permissions, and session store.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-accent" />
              <span>
                <strong className="text-fg">Small dependency surface.</strong> The Node half stays
                dependency-free and runs TypeScript sources directly.
              </span>
            </li>
          </ul>

          <div className="mt-6 flex flex-wrap gap-2">
            <Link
              href="/wiki/architecture/"
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel/50 px-3 py-1.5 font-mono text-[11px] text-fg transition hover:border-accent/40"
            >
              Repository layout <ArrowRight className="h-3 w-3 text-dim" aria-hidden />
            </Link>
            <Link
              href="/wiki/development/"
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel/50 px-3 py-1.5 font-mono text-[11px] text-fg transition hover:border-accent/40"
            >
              Development <ArrowRight className="h-3 w-3 text-dim" aria-hidden />
            </Link>
          </div>
        </div>
      </div>

      <div className="mt-12 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            title: "The tool loop",
            body: "Stream → parse calls → permission check → execute → append result → repeat.",
          },
          {
            title: "Permissions",
            body: "allow / ask / deny, session approvals, plan/build modes, and read-only plan defaults.",
          },
          {
            title: "Sessions",
            body: "SQLite state, token totals, history, and compaction at a fraction of the window.",
          },
          {
            title: "Retries",
            body: "Exponential backoff and 429 handling; the same model is retried before the error surfaces.",
          },
        ].map((card) => (
          <div key={card.title} className="rounded-lg border border-line bg-panel/40 p-4">
            <h3 className="font-mono text-[12px] font-semibold text-fg">{card.title}</h3>
            <p className="mt-2 text-[11.5px] leading-relaxed text-dim">{card.body}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
