import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Check, Server, Terminal, Zap } from "lucide-react";
import { CodeBlock } from "@/components/site/CodeBlock";
import { ProviderConfigGenerator } from "@/components/site/ProviderConfigGenerator";
import { SectionHeading } from "@/components/site/SectionHeading";

export const metadata: Metadata = {
  title: "Providers",
  description:
    "Connect justcode to OpenRouter, vLLM, SGLang, llama.cpp, Ollama, LM Studio, or any OpenAI-compatible endpoint with streaming tool calls.",
  alternates: { canonical: "/providers/" },
};

const RECIPES = [
  {
    name: "OpenRouter",
    tag: "hosted",
    body: "The default endpoint. DeepSeek V4.1 Flash is the paid primary; free models are the fallbacks.",
    code: `# ~/.env
OPENROUTER_KEY=sk-or-v1-...

# terminal
justcode`,
  },
  {
    name: "vLLM",
    tag: "local",
    body: "Serve a tool-capable model, then point justcode at its /v1 endpoint. No API key is sent.",
    code: `vllm serve Qwen/Qwen2.5-Coder-32B-Instruct \\
  --enable-auto-tool-choice \\
  --tool-call-parser hermes

JUSTCODE_BASE_URL=http://127.0.0.1:8000/v1 \\
  justcode --cli -m Qwen/Qwen2.5-Coder-32B-Instruct "hello"`,
  },
  {
    name: "SGLang",
    tag: "local",
    body: "Launch with a tool-call parser so the server emits OpenAI-style tool calls.",
    code: `python -m sglang.launch_server \\
  --model-path Qwen/Qwen2.5-Coder-32B-Instruct \\
  --port 30000

JUSTCODE_BASE_URL=http://127.0.0.1:30000/v1 \\
  justcode --cli -m Qwen/Qwen2.5-Coder-32B-Instruct`,
  },
  {
    name: "llama.cpp",
    tag: "local",
    body: "Use the model name printed at startup. Enable a chat template that supports tool calls.",
    code: `llama-server -m qwen2.5-coder-14b.gguf \\
  --port 8080 --jinja

JUSTCODE_BASE_URL=http://127.0.0.1:8080/v1 \\
  justcode --cli -m qwen2.5-coder-14b`,
  },
  {
    name: "Ollama",
    tag: "local",
    body: "Pull a model first, then use Ollama's OpenAI-compatible endpoint.",
    code: `ollama pull qwen2.5-coder:14b

JUSTCODE_BASE_URL=http://127.0.0.1:11434/v1 \\
  justcode --cli -m qwen2.5-coder:14b`,
  },
  {
    name: "LM Studio",
    tag: "desktop",
    body: "Start the local server from the app, then use its /v1 endpoint and loaded model id.",
    code: `JUSTCODE_BASE_URL=http://127.0.0.1:1234/v1 \\
  justcode --cli -m local-model`,
  },
];

export default function ProvidersPage() {
  return (
    <div className="container-page py-12 sm:py-16">
      <div className="max-w-2xl">
        <p className="eyebrow">Providers</p>
        <h1 className="mt-3 font-mono text-4xl font-semibold tracking-tight text-fg sm:text-5xl">
          Bring your own model<span className="tick text-accent">.</span>
        </h1>
        <p className="mt-4 text-base leading-relaxed text-dim">
          justcode speaks the OpenAI chat-completions API, including streaming tool calls. Point it
          at a hosted gateway or run the weights yourself — the agent behaves the same.
        </p>
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-[1.15fr_1fr] lg:items-start">
        <ProviderConfigGenerator />

        <div className="space-y-4">
          <div className="rounded-xl border border-line bg-panel/40 p-5">
            <div className="flex items-center gap-2">
              <Check className="h-4 w-4 text-ok" aria-hidden />
              <h2 className="font-mono text-sm font-semibold text-fg">What the endpoint needs</h2>
            </div>
            <ul className="mt-3 space-y-2 text-[12.5px] leading-relaxed text-dim">
              <li>
                <code className="font-mono text-fg">POST /chat/completions</code> with streaming
                SSE.
              </li>
              <li>OpenAI-style tool calls in the stream.</li>
              <li>
                Optional <code className="font-mono text-fg">GET /models</code>, used for the model
                picker and fallback discovery.
              </li>
              <li>Bearer auth if the server requires a key; nothing is sent when the key is empty.</li>
            </ul>
          </div>

          <div className="rounded-xl border border-warn/30 bg-warn/5 p-5">
            <div className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-warn" aria-hidden />
              <h2 className="font-mono text-sm font-semibold text-fg">Run without quota</h2>
            </div>
            <p className="mt-2 text-[12.5px] leading-relaxed text-dim">
              A local server removes upstream rate limits and per-token cost. For UI work you do not
              even need a model: the repo ships a scriptable mock SSE server, and the whole test
              suite runs against it.
            </p>
            <CodeBlock
              className="mt-3"
              title="terminal"
              code={`node test/mock-server.ts

cargo run --manifest-path tui/Cargo.toml -- \\
  --base-url http://127.0.0.1:8787/v1 --api-key test`}
            />
          </div>

          <div className="rounded-xl border border-line bg-panel/40 p-5">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-accent2" aria-hidden />
              <h2 className="font-mono text-sm font-semibold text-fg">Mixed providers</h2>
            </div>
            <p className="mt-2 text-[12.5px] leading-relaxed text-dim">
              Fallbacks can point at a different server and key. Useful for a hosted primary with a
              local safety net.
            </p>
            <CodeBlock
              className="mt-3"
              title="justcode.json"
              lang="json"
              code={`{
  "fallbacks": [
    {
      "model": "qwen2.5-coder:14b",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "apiKey": "",
      "context": 32768
    }
  ]
}`}
            />
          </div>
        </div>
      </div>

      <section className="mt-16">
        <SectionHeading
          eyebrow="Recipes"
          title="Copyable setups."
          description="Small, opinionated starting points. Model ids are examples — use what your server actually advertises."
        />
        <div className="mt-8 grid gap-5 lg:grid-cols-2">
          {RECIPES.map((recipe) => (
            <div key={recipe.name} className="rounded-xl border border-line bg-panel/30 p-4">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-accent" aria-hidden />
                <h3 className="font-mono text-sm font-semibold text-fg">{recipe.name}</h3>
                <span className="rounded-full border border-line px-2 py-0.5 font-mono text-[9px] uppercase tracking-wider text-dim">
                  {recipe.tag}
                </span>
              </div>
              <p className="mt-2 min-h-[3rem] text-[12px] leading-relaxed text-dim">{recipe.body}</p>
              <CodeBlock className="mt-3" code={recipe.code} />
            </div>
          ))}
        </div>
      </section>

      <div className="mt-12 flex flex-col gap-3 rounded-xl border border-line bg-panel/40 p-5 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm leading-relaxed text-dim">
          Hosted gateways, private clusters, and laptops all work. When a model is unavailable,
          fallbacks take over before output starts.
        </p>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Link
            href="/wiki/model-fallbacks/"
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-2 font-mono text-xs text-fg transition hover:border-accent/40"
          >
            Model fallbacks <ArrowRight className="h-3.5 w-3.5 text-dim" aria-hidden />
          </Link>
          <Link
            href="/wiki/connecting-a-model/"
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel px-3 py-2 font-mono text-xs text-fg transition hover:border-accent/40"
          >
            Connection guide <ArrowRight className="h-3.5 w-3.5 text-dim" aria-hidden />
          </Link>
        </div>
      </div>
    </div>
  );
}
