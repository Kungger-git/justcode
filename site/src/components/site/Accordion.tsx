import { ChevronRight } from "lucide-react";

export function Accordion({
  items,
}: {
  items: Array<{ question: string; answer: React.ReactNode }>;
}) {
  return (
    <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-panel/40">
      {items.map((item) => (
        <details key={item.question} className="group px-4 py-3.5 [&_summary::-webkit-details-marker]:hidden">
          <summary className="flex cursor-pointer list-none items-center gap-3 text-sm font-medium text-fg">
            <ChevronRight
              className="h-4 w-4 shrink-0 text-dim transition-transform group-open:rotate-90"
              aria-hidden
            />
            {item.question}
          </summary>
          <div className="mt-2.5 pl-7 text-sm leading-relaxed text-dim [&_a]:text-accent [&_a]:underline [&_a]:underline-offset-2">
            {item.answer}
          </div>
        </details>
      ))}
    </div>
  );
}
