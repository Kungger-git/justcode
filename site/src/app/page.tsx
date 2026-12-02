import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Database,
  Eye,
  FileDiff,
  Lock,
  Monitor,
  PenLine,
  Plug,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sparkles,
  Terminal,
  Zap,
} from "lucide-react";
import { site } from "@/lib/site";
import { SectionHeading } from "@/components/site/SectionHeading";
import { TuiDemo } from "@/components/demo/TuiDemo";
import { CopyButton } from "@/components/site/CopyButton";
import { Tabs } from "@/components/site/Tabs";
import { ScreenshotGallery } from "@/components/site/ScreenshotGallery";
import { Accordion } from "@/components/site/Accordion";
import { CodeBlock } from "@/components/site/CodeBlock";
import { GithubIcon } from "@/components/site/icons";

const FEATURES = [
  {
    icon: Monitor,
    title: "Full-screen Rust TUI",
    body: "ratatui interface with streaming Markdown, tool cards, inline diffs, an auto-growing composer, and modal dialogs.",
  },
  {
    icon: Plug,
    title: "Any compatible endpoint",
    body: "OpenAI chat-completions with streaming tool calls. OpenRouter, vLLM, SGLang, llama.cpp, Ollama, or LM Studio.",
  },
  {
    icon: RefreshCw,
    title: "Automatic fallback",
    body: "On a 429 or a missing model, move to the next configured or free model without duplicating output.",
  },
  {
    icon: FileDiff,
    title: "Diffs before writes",
    body: "Permission dialogs preview the exact file diff or shell command. Allow once, for the session, or deny.",
  },
  {
    icon: ShieldCheck,
    title: "Plan, accept-edits, YOLO",
    body: "Three modes plus auto-approval. Plan mode blocks every non-read-only tool before it runs.",
  },
  {
    icon: Terminal,
    title: "Custom slash commands",
    body: "Markdown files become commands with $ARGUMENTS, per-command models, and nested names like /team/review.",
  },
  {
    icon: Database,
    title: "Sessions that persist",
    body: "SQLite conversation state, input history, and automatic compaction. Resume with -c or --resume.",
  },
  {
    icon: Lock,
    title: "No accounts, no telemetry",
    body: "No login, metering, or credential database. Keys are read from ~/.env and never copied into process.env.",
  },
];

const MODES = [
  {
    icon: Shield,
    name: "Default",
    mode: "default",
    body: "Reads, search, and listing are allowed. Writes, edits, and shell commands ask first.",
  },
  {
    icon: PenLine,
    name: "Accept edits",
    mode: "accept-edits",
    body: "Auto-approve write, edit, and multiedit. Shell commands still ask, so tests stay deliberate.",
  },
  {
    icon: Eye,
    name: "Plan",
    mode: "plan",
    body: "Read-only. Every non-read-only tool is blocked, so the agent can research and propose without touching files.",
  },
  {
    icon: Zap,
    name: "YOLO",
    mode: "yolo",
    body: "Auto-approve everything. Useful for scripts and containers; careful in a real working tree.",
  },
];

const PROVIDERS = ["OpenRouter", "vLLM", "SGLang", "llama.cpp", "Ollama", "LM Studio"];

const FAQ = [
  {
    question: "Is justcode free?",
    answer: (
      <>
        justcode itself is MIT licensed and has no metering. Model usage is billed by whichever
        endpoint you connect. The default OpenRouter setup uses DeepSeek V4.1 Flash with free
        fallbacks; a local server can remove upstream costs entirely.
      </>
    ),
  },
  {
    question: "Does it send telemetry?",
    answer: (
      <>
        No. Nothing is sent anywhere except the configured model endpoint. There is no account,
        login, or credential database. See{" "}
        <Link href="/wiki/security/">Security &amp; privacy</Link>.
      </>
    ),
  },
  {
    question: "Can I use a local model?",
    answer: (
      <>
        Yes. Any server that implements OpenAI chat-completions with streaming tool calls works.
        Point <code>baseUrl</code> at vLLM, SGLang, llama.cpp, Ollama, or LM Studio, and leave the
        API key empty. See <Link href="/providers/">Providers</Link>.
      </>
    ),
  },
  {
    question: "What happens when a model is rate-limited?",
    answer: (
      <>
        justcode moves to the next configured fallback without replaying the stream. With a key
        configured, discovery only considers models with <code>free</code> in the id, so it cannot
        quietly start charging you. See{" "}
        <Link href="/wiki/model-fallbacks/">Model fallbacks</Link>.
      </>
    ),
  },
  {
    question: "How are API keys handled?",
    answer: (
      <>
        Keys are read from <code>~/.env</code>, <code>./.env</code>, config, or flags. They are kept
        in the config object only and never written into <code>process.env</code>, so commands run by
        the agent cannot inherit them.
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
];

export default function HomePage() {
  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden border-b border-line">
        <div className="bg-grid mask-fade pointer-events-none absolute inset-0 opacity-60" aria-hidden />
        <div
          className="pointer-events-none absolute -top-48 left-1/2 h-[520px] w-[820px] -translate-x-1/2 rounded-full bg-accent/10 blur-[130px]"
          aria-hidden
        />
        <div className="container-page relative pb-16 pt-20 sm:pb-20 sm:pt-28">
          <div className="mx-auto max-w-3xl text-center">
            <div className="animate-fade-up inline-flex items-center gap-2 rounded-full border border-line bg-panel/60 px-3 py-1 font-mono text-[10px] uppercase tracking-[0.16em] text-dim">
              <span className="h-1.5 w-1.5 rounded-full bg-ok" />
              terminal coding assistant · MIT
            </div>

            <h1 className="animate-fade-up mt-6 font-mono text-6xl font-semibold tracking-tighter text-fg sm:text-7xl md:text-8xl">
              Just code<span className="tick text-accent">.</span>
            </h1>

            <p className="animate-fade-up mx-auto mt-6 max-w-2xl text-base leading-relaxed text-dim sm:text-lg">
              A full-screen terminal assistant with inline diffs, plan mode, and automatic model
              fallback. Point it at any OpenAI-compatible endpoint.{" "}
              <span className="text-fg/90">No accounts. No telemetry.</span>
            </p>

            <div className="animate-fade-up mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="#demo"
                className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2.5 font-mono text-sm font-semibold text-ink transition hover:bg-accent/90"
              >
                Try the TUI
                <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
              <Link
                href="/wiki/"
                className="inline-flex items-center gap-2 rounded-md border border-line bg-panel/50 px-4 py-2.5 font-mono text-sm text-fg transition hover:border-accent/40 hover:bg-panel"
              >
                Read the wiki
                <ArrowUpRight className="h-4 w-4 text-dim" aria-hidden />
              </Link>
            </div>

            <div className="animate-fade-up mx-auto mt-8 flex max-w-2xl items-center gap-2 overflow-hidden rounded-lg border border-line bg-panel/70 px-3 py-2 text-left font-mono text-[11px] text-fg/90 sm:text-xs">
              <span className="shrink-0 text-accent">$</span>
              <code className="min-w-0 flex-1 truncate">{site.install}</code>
              <CopyButton text={site.install} />
            </div>

            <div className="animate-fade-up mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 font-mono text-[11px] text-dim">
              {["Rust TUI", "Node agent", "OpenAI-compatible", "MIT"].map((item) => (
                <span key={item} className="flex items-center gap-1.5">
                  <span className="h-1 w-1 rounded-full bg-accent/70" />
                  {item}
                </span>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Demo */}
      <section id="demo" className="scroll-mt-24 border-b border-line py-16 sm:py-20">
        <div className="container-page">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <SectionHeading
              eyebrow="Interactive demo"
              title="Poke at the real interface."
              description="A browser recreation of the Rust TUI. Scenarios are scripted, so it costs nothing and never breaks — but the modes, themes, slash commands, and permission flow are the real ones."
            />
            <div className="flex shrink-0 items-center gap-2 font-mono text-[10px] text-dim">
              <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden />
              scripted · no model calls
            </div>
          </div>

          <div className="mt-8">
            <TuiDemo />
          </div>

          <p className="mt-4 text-center font-mono text-[10px] text-dim">
            Click the terminal, then try <span className="keycap">Ctrl+K</span>{" "}
            <span className="keycap">Ctrl+O</span> <span className="keycap">Ctrl+T</span>{" "}
            <span className="keycap">Shift+Tab</span>. Every response is canned; nothing is sent
            anywhere.
          </p>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="scroll-mt-24 border-b border-line py-16 sm:py-20">
        <div className="container-page">
          <SectionHeading
            eyebrow="Features"
            title="A small agent with sharp edges."
            description="Everything you need for a real terminal workflow, without a platform attached to it."
          />

          <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map((feature) => (
              <div
                key={feature.title}
                className="group rounded-lg border border-line bg-panel/40 p-4 transition hover:border-accent/30 hover:bg-panel/70"
              >
                <feature.icon className="h-5 w-5 text-accent" aria-hidden />
                <h3 className="mt-3 font-mono text-[13px] font-semibold text-fg">{feature.title}</h3>
                <p className="mt-2 text-[12px] leading-relaxed text-dim">{feature.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Modes */}
      <section className="border-b border-line py-16 sm:py-20">
        <div className="container-page grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
          <div>
            <SectionHeading
              eyebrow="Safety model"
              title="Decide how much rope to give it."
              description="Switch modes from the composer with Shift+Tab. Permission prompts show the exact diff or command before anything runs."
            />
            <div className="mt-6 rounded-lg border border-line bg-panel/40 p-4 font-mono text-[11px] leading-relaxed text-dim">
              <div className="text-accent">$ justcode --plan &quot;refactor the retry loop&quot;</div>
              <div className="mt-1">read-only · no writes · no shell</div>
              <div className="mt-3 text-accent">$ justcode --cli --accept-edits &quot;fix it&quot;</div>
              <div className="mt-1">writes auto-approved · bash still asks</div>
            </div>
            <Link
              href="/wiki/tools-and-permissions/"
              className="mt-5 inline-flex items-center gap-1.5 font-mono text-xs text-accent hover:underline"
            >
              Tools and permissions <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {MODES.map((item) => (
              <div key={item.name} className="rounded-lg border border-line bg-panel/40 p-4">
                <div className="flex items-center gap-2">
                  <item.icon className="h-4 w-4 text-accent2" aria-hidden />
                  <h3 className="font-mono text-[12px] font-semibold uppercase tracking-wider text-fg">
                    {item.name}
                  </h3>
                </div>
                <p className="mt-2 text-[12px] leading-relaxed text-dim">{item.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Providers */}
      <section className="border-b border-line py-16 sm:py-20">
        <div className="container-page grid gap-8 lg:grid-cols-2 lg:items-center">
          <div>
            <SectionHeading
              eyebrow="Bring your own model"
              title="Your endpoint. Your key. Your rules."
              description="justcode speaks the OpenAI chat-completions API, including streaming tool calls. Use a hosted gateway or run the weights yourself; the agent does not care."
            />
            <div className="mt-6 flex flex-wrap gap-2">
              {PROVIDERS.map((provider) => (
                <span
                  key={provider}
                  className="rounded-full border border-line bg-panel/50 px-3 py-1 font-mono text-[11px] text-dim"
                >
                  {provider}
                </span>
              ))}
            </div>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link
                href="/providers/"
                className="inline-flex items-center gap-2 rounded-md border border-line bg-panel/60 px-3.5 py-2 font-mono text-xs text-fg transition hover:border-accent/40"
              >
                Setup guides <ArrowRight className="h-3.5 w-3.5 text-dim" aria-hidden />
              </Link>
              <Link
                href="/wiki/configuration/"
                className="inline-flex items-center gap-2 px-1 py-2 font-mono text-xs text-dim transition hover:text-fg"
              >
                Configuration reference
              </Link>
            </div>
          </div>

          <CodeBlock
            title="justcode.json"
            lang="json"
            code={`{
  "model": "deepseek/deepseek-v4.1-flash-1017",
  "baseUrl": "https://openrouter.ai/api/v1",
  "fallbackModels": [
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "google/gemma-4-31b-it:free"
  ],
  "autoFallback": true,
  "reasoningEffort": "high"
}`}
          />
        </div>
      </section>

      {/* Gallery */}
      <section className="border-b border-line py-16 sm:py-20">
        <div className="container-page">
          <SectionHeading
            eyebrow="Screenshots"
            title="Generated from the real widgets."
            description="The README images are rendered from actual ratatui frames, not captured by hand."
          />
          <div className="mt-8">
            <ScreenshotGallery />
          </div>
        </div>
      </section>

      {/* Install */}
      <section id="install" className="scroll-mt-24 border-b border-line py-16 sm:py-20">
        <div className="container-page grid gap-10 lg:grid-cols-[0.8fr_1.2fr]">
          <div>
            <SectionHeading
              eyebrow="Install"
              title="Three commands, then justcode."
              description="The Node CLI works without Rust; the full-screen TUI needs a release build."
            />

            <ul className="mt-6 space-y-2.5 text-sm text-dim">
              {[
                "Node.js 22.18+ (Node 26 recommended)",
                "Rust 1.88+ and Cargo, for the TUI",
                "Optional: ripgrep for faster content search",
              ].map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-ok" aria-hidden />
                  {item}
                </li>
              ))}
            </ul>

            <p className="mt-6 rounded-lg border border-line bg-panel/40 p-3 text-[12px] leading-relaxed text-dim">
              Put <code className="font-mono text-fg">OPENROUTER_KEY=sk-or-v1-...</code> in{" "}
              <code className="font-mono text-fg">~/.env</code>. The key is read from the file, not
              exported into the environment.
            </p>
          </div>

          <Tabs
            items={[
              {
                id: "script",
                label: "Install script",
                content: (
                  <div className="space-y-3">
                    <CodeBlock title="terminal" code={site.install} />
                    <p className="text-[12px] text-dim">
                      Builds the release TUI and symlinks <code className="font-mono text-fg">justcode</code>{" "}
                      into <code className="font-mono text-fg">~/.local/bin</code> by default.
                    </p>
                  </div>
                ),
              },
              {
                id: "manual",
                label: "Manual build",
                content: (
                  <div className="space-y-3">
                    <CodeBlock
                      title="terminal"
                      code={`git clone https://github.com/Kungger-git/justcode.git
cd justcode
cargo build --release --manifest-path tui/Cargo.toml
npm link`}
                    />
                    <p className="text-[12px] text-dim">
                      Run <code className="font-mono text-fg">justcode</code> for the TUI, or{" "}
                      <code className="font-mono text-fg">justcode --cli</code> for the line-oriented
                      interface.
                    </p>
                  </div>
                ),
              },
              {
                id: "connect",
                label: "Connect a model",
                content: (
                  <div className="space-y-3">
                    <CodeBlock
                      title="~/.env"
                      lang="bash"
                      code="OPENROUTER_KEY=sk-or-v1-..."
                    />
                    <CodeBlock
                      title="local endpoint, no key"
                      lang="bash"
                      code={`JUSTCODE_BASE_URL=http://127.0.0.1:8000/v1 \\
  justcode --cli -m local-model -y "hello"`}
                    />
                  </div>
                ),
              },
            ]}
          />
        </div>
      </section>

      {/* FAQ */}
      <section className="border-b border-line py-16 sm:py-20">
        <div className="container-page grid gap-8 lg:grid-cols-[0.7fr_1.3fr] lg:items-start">
          <SectionHeading
            eyebrow="Questions"
            title="The short answers."
            description="The wiki has the long ones, including every config key and troubleshooting step."
          />
          <Accordion items={FAQ} />
        </div>
      </section>

      {/* CTA */}
      <section className="container-page py-16 sm:py-20">
        <div className="relative overflow-hidden rounded-2xl border border-accent/20 bg-gradient-to-br from-accent/10 via-panel to-accent2/10 px-6 py-14 text-center">
          <div className="bg-grid pointer-events-none absolute inset-0 opacity-30" aria-hidden />
          <div className="relative">
            <Terminal className="mx-auto h-7 w-7 text-accent" aria-hidden />
            <h2 className="mt-4 font-mono text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
              Run it in your terminal.
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-dim">
              Clone the repo, build the TUI, and point it at a model. No sign-up, no dashboard, no
              telemetry.
            </p>
            <div className="mx-auto mt-7 flex max-w-2xl flex-col items-center gap-3 sm:flex-row sm:justify-center">
              <div className="flex w-full items-center gap-2 rounded-lg border border-line bg-ink/70 px-3 py-2 font-mono text-[11px]">
                <span className="text-accent">$</span>
                <code className="min-w-0 flex-1 truncate text-left text-fg/90">{site.install}</code>
                <CopyButton text={site.install} />
              </div>
              <a
                href={site.repo}
                target="_blank"
                rel="noreferrer"
                className="inline-flex shrink-0 items-center gap-2 rounded-md border border-line bg-panel/70 px-4 py-2.5 font-mono text-xs text-fg transition hover:border-accent/40"
              >
                <GithubIcon className="h-4 w-4" />
                Star on GitHub
              </a>
            </div>
            <p className="mt-5 font-mono text-[10px] text-dim">
              MIT · Rust 1.88+ · Node 22.18+ · no accounts · no telemetry
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
