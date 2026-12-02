import type { WikiHeading } from "@/lib/wiki";

export function Toc({ headings }: { headings: WikiHeading[] }) {
  const visible = headings.filter((h) => h.level <= 3);
  if (visible.length === 0) return null;

  return (
    <aside className="hidden xl:block">
      <div className="sticky top-24 max-h-[calc(100vh-8rem)] overflow-y-auto pb-8">
        <h2 className="font-mono text-[10px] uppercase tracking-[0.16em] text-dim">On this page</h2>
        <ul className="mt-3 space-y-1.5 border-l border-line">
          {visible.map((heading) => (
            <li key={heading.id}>
              <a
                href={`#${heading.id}`}
                className={`-ml-px block border-l border-transparent py-0.5 text-[11.5px] leading-snug text-dim transition hover:border-accent/60 hover:text-fg ${
                  heading.level === 3 ? "pl-5" : "pl-3"
                }`}
              >
                {heading.text}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
