import { getAllPages, getNavigation } from "@/lib/wiki";
import { site } from "@/lib/site";

export const dynamic = "force-static";

export function GET() {
  const pages = getAllPages();
  const sections = getNavigation();

  const lines: string[] = [
    "# justcode",
    "",
    `> ${site.description}`,
    "",
    "justcode is an MIT-licensed terminal coding assistant: a full-screen Rust (ratatui) TUI",
    "and a small dependency-free Node agent joined by a JSONL boundary. It speaks the OpenAI",
    "chat-completions API with streaming tool calls, so it works with OpenRouter, vLLM, SGLang,",
    "llama.cpp, Ollama, LM Studio, or any compatible endpoint.",
    "",
    "Key facts:",
    "- Default: OpenRouter with DeepSeek V4.1 Flash (paid, ~$0.02/M input, $0.20/M output).",
    "- Free fallback models are used when the primary is unavailable.",
    "- No accounts, no metering, no telemetry, no credential database.",
    `- Repository: ${site.repo} (branch: ${site.repoBranch})`,
    `- Install: ${site.install}`,
    "- Requirements: Node.js 22.18+; Rust 1.88+ for the TUI. Unix-like shells documented.",
    "",
    "## Pages",
    "",
    `${site.url}/`,
    `${site.url}/wiki/`,
    `${site.url}/cheatsheet/`,
    `${site.url}/architecture/`,
    `${site.url}/providers/`,
    `${site.url}/faq/`,
    "",
    "## Documentation",
    "",
  ];

  for (const section of sections) {
    lines.push(`### ${section.title}`, "");
    for (const page of section.pages) {
      lines.push(`- [${page.title}](${site.url}/wiki/${page.slug}/): ${page.description}`);
    }
    lines.push("");
  }

  lines.push(
    "## Source of truth",
    "",
    `Every wiki page is MDX in ${site.repo}/tree/${site.repoBranch}/site/content/wiki.`,
    "The README is the canonical product description: " + `${site.repo}#readme`,
    "",
    "## Optional",
    "",
    `- Screenshots: ${site.repo}/tree/${site.repoBranch}/docs/screenshots`,
    `- License: MIT (${site.repo}/blob/${site.repoBranch}/LICENSE)`,
    "",
  );

  return new Response(lines.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
