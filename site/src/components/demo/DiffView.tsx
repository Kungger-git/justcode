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
            cls = "bg-[rgba(132,214,114,0.1)] text-[var(--d-ok)]";
          } else if (line.startsWith("-")) {
            cls = "bg-[rgba(240,113,120,0.1)] text-[var(--d-err)]";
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
