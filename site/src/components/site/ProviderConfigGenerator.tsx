"use client";

import { useState } from "react";
import { CopyButton } from "./CopyButton";

type Provider = {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  keyEnv: string | null;
  note: string;
};

const PROVIDERS: Provider[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "deepseek/deepseek-v4.1-flash-1017",
    keyEnv: "OPENROUTER_KEY",
    note: "Hosted gateway. The default. Paid primary model with free fallbacks.",
  },
  {
    id: "vllm",
    name: "vLLM",
    baseUrl: "http://127.0.0.1:8000/v1",
    model: "Qwen/Qwen2.5-Coder-32B-Instruct",
    keyEnv: null,
    note: "High-throughput local server. Launch with --enable-auto-tool-choice.",
  },
  {
    id: "sglang",
    name: "SGLang",
    baseUrl: "http://127.0.0.1:30000/v1",
    model: "Qwen/Qwen2.5-Coder-32B-Instruct",
    keyEnv: null,
    note: "Fast local serving with an OpenAI-compatible endpoint.",
  },
  {
    id: "llamacpp",
    name: "llama.cpp",
    baseUrl: "http://127.0.0.1:8080/v1",
    model: "qwen2.5-coder-14b",
    keyEnv: null,
    note: "Single-binary server. Use the model name llama.cpp prints at startup.",
  },
  {
    id: "ollama",
    name: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5-coder:14b",
    keyEnv: null,
    note: "Easy local models. Pull the model first with ollama pull.",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "local-model",
    keyEnv: null,
    note: "Desktop app with a local server tab. Enable tool use in the model settings.",
  },
];

export function ProviderConfigGenerator() {
  const [active, setActive] = useState(PROVIDERS[0].id);
  const [model, setModel] = useState(PROVIDERS[0].model);
  const [tab, setTab] = useState<"config" | "env" | "cli">("config");

  const provider = PROVIDERS.find((p) => p.id === active) ?? PROVIDERS[0];
  const hasKey = provider.keyEnv !== null;
  const key = hasKey ? "sk-or-v1-..." : "";

  function choose(next: Provider) {
    setActive(next.id);
    setModel(next.model);
  }

  const config = JSON.stringify(
    {
      model,
      baseUrl: provider.baseUrl,
      ...(hasKey ? { apiKey: "" } : {}),
      fallbackModels: hasKey
        ? ["nvidia/nemotron-3-ultra-550b-a55b:free", "google/gemma-4-31b-it:free"]
        : [],
      autoFallback: hasKey,
      contextWindow: 128000,
      compactAt: 0.8,
    },
    null,
    2,
  );

  const env = hasKey
    ? `${provider.keyEnv}=${key}\nJUSTCODE_MODEL=${model}\n`
    : `JUSTCODE_BASE_URL=${provider.baseUrl}\nJUSTCODE_MODEL=${model}\n`;

  const cli = hasKey
    ? `${provider.keyEnv}=${key} justcode -m ${model}`
    : `JUSTCODE_BASE_URL=${provider.baseUrl} justcode --cli -m ${model} "hello"`;

  const snippet = tab === "config" ? config : tab === "env" ? env : cli;
  const filename =
    tab === "config" ? "justcode.json" : tab === "env" ? "~/.env" : "terminal";

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-panel/30">
      <div className="border-b border-line p-4">
        <div className="flex flex-wrap gap-2">
          {PROVIDERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => choose(item)}
              className={`rounded-md border px-3 py-1.5 font-mono text-[11px] transition ${
                item.id === active
                  ? "border-accent/60 bg-accent/10 text-accent"
                  : "border-line bg-panel/60 text-dim hover:border-accent/40 hover:text-fg"
              }`}
            >
              {item.name}
            </button>
          ))}
        </div>
        <p className="mt-3 text-[12px] leading-relaxed text-dim">{provider.note}</p>
      </div>

      <div className="grid gap-4 p-4 sm:grid-cols-2">
        <label className="block">
          <span className="font-mono text-[10px] uppercase tracking-wider text-dim">
            Model id
          </span>
          <input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            spellCheck={false}
            className="mt-1.5 w-full rounded-md border border-line bg-ink px-3 py-2 font-mono text-[12px] text-fg outline-none transition focus:border-accent/60"
          />
        </label>
        <div>
          <span className="font-mono text-[10px] uppercase tracking-wider text-dim">
            Base URL
          </span>
          <div className="mt-1.5 truncate rounded-md border border-line bg-ink px-3 py-2 font-mono text-[12px] text-fg/80">
            {provider.baseUrl}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1 border-y border-line px-4 pt-2">
        {(["config", "env", "cli"] as const).map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setTab(item)}
            className={`border-b-2 px-3 py-1.5 font-mono text-[11px] transition ${
              tab === item
                ? "border-accent text-fg"
                : "border-transparent text-dim hover:text-fg"
            }`}
          >
            {item === "config" ? "justcode.json" : item === "env" ? ".env" : "command"}
          </button>
        ))}
      </div>

      <div className="relative">
        <div className="absolute right-3 top-3 z-10">
          <CopyButton text={snippet} />
        </div>
        <div className="px-4 pb-1 pt-3 font-mono text-[10px] text-dim">{filename}</div>
        <pre className="overflow-x-auto px-4 pb-4 pt-1 font-mono text-[12px] leading-[1.7] text-fg">
          <code>{snippet}</code>
        </pre>
      </div>

      <div className="border-t border-line bg-panel/40 px-4 py-2.5 font-mono text-[10px] leading-relaxed text-dim">
        {hasKey
          ? "Put the key in ~/.env — it is never written into process.env."
          : "No key is sent when the key is empty. Writes stay confined to the workspace."}
      </div>
    </div>
  );
}
