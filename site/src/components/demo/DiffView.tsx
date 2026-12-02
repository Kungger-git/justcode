export function DiffView({ lines }: { lines: string[] }) {
  return (
    <pre className="overflow-x-auto px-3 py-2 font-mono text-[11.5px] leading-[1.65]">
      <code>
        {lines.map((line, i) => {
          let cls = "text-[var(--d-fg)]";
          if (line.startsWith("+++") || line.startsWith("---")) {
            cls = "text-[var(--d-accent)] font-semibold";
          } else if (line.startsWith("@@")) {
            cls = "text-[var(--d-accent2)]";
          } else if (line.startsWith("+")) {
            cls = "bg-[rgba(220,220,220,0.09)] text-[var(--d-ok)]";
          } else if (line.startsWith("-")) {
            cls = "bg-[rgba(110,110,110,0.14)] text-[var(--d-err)]";
          } else if (line.startsWith(" ")) {
            cls = "text-[var(--d-dim)]";
          }
          return (
            <div key={i} className={`whitespace-pre ${cls}`}>
              {line || " "}
            </div>
          );
        })}
      </code>
    </pre>
  );
}
