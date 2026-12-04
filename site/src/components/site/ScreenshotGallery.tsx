"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";

const SHOTS = [
  {
    src: "/screenshots/transcript.png",
    alt: "justcode TUI showing a fix, an inline diff, and a passing test run",
    caption: "Streaming transcript, inline diff, and a passing test run",
  },
  {
    src: "/screenshots/permission.png",
    alt: "Permission dialog with a diff preview",
    caption: "Permission dialog with the exact file diff",
  },
  {
    src: "/screenshots/models.png",
    alt: "Model picker",
    caption: "Model picker with the endpoint's catalogue",
  },
  {
    src: "/screenshots/sessions.png",
    alt: "Session picker",
    caption: "Saved sessions and token totals",
  },
  {
    src: "/screenshots/commands.png",
    alt: "Slash-command popup",
    caption: "Slash commands, including custom Markdown ones",
  },
  {
    src: "/screenshots/search.png",
    alt: "Transcript search with a match counter",
    caption: "Transcript search with Ctrl+F",
  },
  {
    src: "/screenshots/rewind.png",
    alt: "Rewind picker listing checkpoints",
    caption: "Rewind to an earlier checkpoint with Esc Esc",
  },
  {
    src: "/screenshots/light.png",
    alt: "The light theme with a bright background",
    caption: "Light theme for bright terminals",
  },
  {
    src: "/screenshots/help.png",
    alt: "Help dialog listing keys and the active connection",
    caption: "Help dialog and connection status",
  },
];

export function ScreenshotGallery() {
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    if (active === null) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setActive(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {SHOTS.map((shot, i) => (
          <button
            key={shot.src}
            type="button"
            onClick={() => setActive(i)}
            className="group overflow-hidden rounded-lg border border-line bg-panel/50 text-left transition hover:border-accent/40"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={shot.src}
              alt={shot.alt}
              width={960}
              height={748}
              className="w-full border-b border-line transition duration-300 group-hover:brightness-110"
            />
            <span className="block px-3 py-2 text-[11px] leading-snug text-dim">{shot.caption}</span>
          </button>
        ))}
      </div>

      {active !== null && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Screenshot preview"
          onClick={() => setActive(null)}
        >
          <button
            type="button"
            onClick={() => setActive(null)}
            className="absolute right-4 top-4 rounded-md border border-line bg-panel p-2 text-dim transition hover:text-fg"
            aria-label="Close preview"
          >
            <X className="h-4 w-4" />
          </button>
          <figure className="max-h-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={SHOTS[active].src}
              alt={SHOTS[active].alt}
              className="max-h-[80vh] w-auto rounded-lg border border-line"
            />
            <figcaption className="mt-3 text-center font-mono text-xs text-dim">
              {SHOTS[active].caption}
            </figcaption>
          </figure>
        </div>
      )}
    </>
  );
}
