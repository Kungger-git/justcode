"use client";

import { useState } from "react";
import { Check, ClipboardCopy } from "lucide-react";

export function CopyMarkdown({ title, body }: { title: string; body: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    const text = `# ${title}\n\n${body.trim()}\n`;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Ignore; the page text is still selectable.
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex items-center gap-1.5 font-mono text-[11px] text-dim transition hover:text-fg"
      aria-label={copied ? "Copied page as Markdown" : "Copy this page as Markdown"}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-ok" aria-hidden />
      ) : (
        <ClipboardCopy className="h-3.5 w-3.5" aria-hidden />
      )}
      {copied ? "Copied" : "Copy as Markdown"}
    </button>
  );
}
