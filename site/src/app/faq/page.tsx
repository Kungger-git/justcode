import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, LifeBuoy } from "lucide-react";
import { Accordion } from "@/components/site/Accordion";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "FAQ",
  description:
    "Straight answers about justcode: licensing, cost, telemetry, local models, rate limits, API keys, platforms, and support.",
  alternates: { canonical: "/faq/" },
};

const FAQ = [
  {
    question: "Is justcode free?",
    answer: (
      <>
        justcode itself is MIT licensed and has no metering or paywall. Model usage is billed by
        whichever endpoint you connect. The default OpenRouter setup uses DeepSeek V4.1 Flash (paid,
        roughly $0.02/M input and $0.20/M output) with free fallback models. A local server removes
        upstream costs entirely.
      </>
    ),
  },
  {
    question: "Does it send telemetry?",
    answer: (
      <>
        No. Nothing is sent anywhere except the configured model endpoint. There is no analytics,
        crash reporting, account system, or credential database. See{" "}
        <Link href="/wiki/security/">Security &amp; privacy</Link>.
      </>
    ),
  },
  {
    question: "Do I need an OpenRouter account?",
    answer: (
      <>
        Only if you use the default endpoint. justcode needs a base URL, a model id, and optionally
        a key. Point <code>JUSTCODE_BASE_URL</code> at a local server and leave the key empty; no{" "}
        <code>Authorization</code> header is sent.
      </>
    ),
  },
  {
    question: "Can I use a local model?",
    answer: (
      <>
        Yes. Any server that implements OpenAI chat-completions with streaming tool calls works —
        vLLM, SGLang, llama.cpp, Ollama, LM Studio, or your own. See{" "}
        <Link href="/providers/">Providers</Link> for copyable setups.
      </>
    ),
  },
  {
    question: "What happens when a model is rate-limited?",
    answer: (
      <>
        justcode moves to the next configured fallback without replaying the stream. If no
        configured fallback works, discovery asks the endpoint for <code>/models</code>. With a key
        configured, discovery only considers models with <code>free</code> in the id, so it cannot
        quietly start charging you. See <Link href="/wiki/model-fallbacks/">Model fallbacks</Link>.
      </>
    ),
  },
  {
    question: "Why do I still hit a limit after falling back?",
    answer: (
      <>
        OpenRouter applies an account-wide daily request limit to all <code>:free</code> models.
        Switching between them does not bypass that cap, and an agent run with several tool calls
        uses several requests. Wait for the reset, use a paid model, add credits, or run locally.
      </>
    ),
  },
  {
    question: "How are API keys handled?",
    answer: (
      <>
        Keys are read from <code>~/.env</code>, <code>./.env</code>, config, environment variables,
        or flags. They are kept in the config object only and never written into{" "}
        <code>process.env</code>, so commands run by the agent cannot inherit them.
      </>
    ),
  },
  {
    question: "Does it install a daemon or phone home?",
    answer: (
      <>
        No. <code>justcode</code> is a binary plus a Node process it spawns. State lives in local
        SQLite files under <code>~/.local/share/justcode/</code>. Nothing runs in the background
        after you exit.
      </>
    ),
  },
  {
    question: "What are the permission modes?",
    answer: (
      <>
        <strong className="text-fg">default</strong> asks before writes, edits, and shell commands.{" "}
        <strong className="text-fg">accept-edits</strong> auto-approves file writes but still asks
        for bash. <strong className="text-fg">plan</strong> blocks every non-read-only tool.{" "}
        <strong className="text-fg">yolo</strong> skips prompts entirely. See{" "}
        <Link href="/wiki/tools-and-permissions/">Tools and permissions</Link>.
      </>
    ),
  },
  {
    question: "Can it edit files outside my project?",
    answer: (
      <>
        Not by default. Writes and edits are confined to the working directory, with symlinks
        resolved before the check. Set <code>allowOutsideWorkspace</code> to opt out deliberately.
      </>
    ),
  },
  {
    question: "Does it run on Windows?",
    answer: (
      <>
        The documented requirements are Node.js 22.18+ and Rust 1.88+, and the install script
        targets Unix-like shells. Windows support is not documented; WSL should be treated as
        untested. See <Link href="/wiki/installation/">Installation</Link>.
      </>
    ),
  },
  {
    question: "How do I update it?",
    answer: (
      <>
        Pull the repository and re-run the installer. The Node agent runs the TypeScript sources
        directly, so a rebuild of the Rust TUI is the only compiled step:
        <code className="mt-2 block rounded border border-line bg-ink px-3 py-2 font-mono text-[11px] text-fg">
          git pull &amp;&amp; ./install.sh
        </code>
      </>
    ),
  },
  {
    question: "Where do I report a bug or ask a question?",
    answer: (
      <>
        Open an issue at{" "}
        <a href={`${site.repo}/issues`} target="_blank" rel="noreferrer">
          github.com/Kungger-git/justcode
        </a>
        . Do not include API keys or private source code.
      </>
    ),
  },
];

const faqJsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map((item) => ({
    "@type": "Question",
    name: item.question,
    acceptedAnswer: {
      "@type": "Answer",
      text:
        typeof item.answer === "string"
          ? item.answer
          : "See the justcode FAQ for the full answer.",
    },
  })),
};

export default function FaqPage() {
  return (
    <div className="container-page py-12 sm:py-16">
      <div className="max-w-2xl">
        <p className="eyebrow">FAQ</p>
        <h1 className="mt-3 font-mono text-4xl font-semibold tracking-tight text-fg sm:text-5xl">
          Straight answers<span className="tick text-accent">.</span>
        </h1>
        <p className="mt-4 text-base leading-relaxed text-dim">
          Cost, telemetry, local models, limits, and safety. If something is still unclear, the wiki
          goes deeper — or open an issue.
        </p>
      </div>

      <div className="mt-8 max-w-3xl">
        <Accordion items={FAQ} />
      </div>

      <div className="mt-10 flex max-w-3xl flex-col gap-3 rounded-xl border border-line bg-panel/40 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <LifeBuoy className="mt-0.5 h-4 w-4 shrink-0 text-accent2" aria-hidden />
          <p className="text-sm leading-relaxed text-dim">
            Errors, red connection dots, and denied tools are covered step by step.
          </p>
        </div>
        <Link
          href="/wiki/troubleshooting/"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-2 font-mono text-xs text-fg transition hover:border-accent/40"
        >
          Troubleshooting <ArrowRight className="h-3.5 w-3.5 text-dim" aria-hidden />
        </Link>
      </div>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />
    </div>
  );
}
