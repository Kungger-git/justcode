import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import type { WikiPageMeta } from "@/lib/wiki";

export function Pager({ prev, next }: { prev?: WikiPageMeta; next?: WikiPageMeta }) {
  if (!prev && !next) return null;
  return (
    <nav
      aria-label="Wiki pagination"
      className="mt-12 grid gap-3 border-t border-line pt-6 sm:grid-cols-2"
    >
      {prev ? (
        <Link
          href={`/wiki/${prev.slug}/`}
          className="group rounded-lg border border-line bg-panel/40 p-3 transition hover:border-accent/40"
        >
          <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-dim">
            <ArrowLeft className="h-3 w-3" aria-hidden /> Previous
          </span>
          <span className="mt-1 block text-sm text-fg group-hover:text-accent">{prev.title}</span>
        </Link>
      ) : (
        <span />
      )}
      {next && (
        <Link
          href={`/wiki/${next.slug}/`}
          className="group rounded-lg border border-line bg-panel/40 p-3 text-right transition hover:border-accent/40 sm:col-start-2"
        >
          <span className="flex items-center justify-end gap-1.5 font-mono text-[10px] uppercase tracking-wider text-dim">
            Next <ArrowRight className="h-3 w-3" aria-hidden />
          </span>
          <span className="mt-1 block text-sm text-fg group-hover:text-accent">{next.title}</span>
        </Link>
      )}
    </nav>
  );
}
