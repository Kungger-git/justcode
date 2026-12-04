type Line = {
  kind: "add" | "del" | "ctx" | "hunk" | "meta";
  old?: number;
  new?: number;
  text: string;
};

function parse(lines: string[]): Line[] {
  let oldNo = 0;
  let newNo = 0;
  return lines.map((raw) => {
    const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      return { kind: "hunk", text: raw };
    }
    if (raw.startsWith("---") || raw.startsWith("+++")) {
      return { kind: "meta", text: raw };
    }
    if (raw.startsWith("\\")) {
      return { kind: "meta", text: raw };
    }
    if (raw.startsWith("+")) {
      const line: Line = { kind: "add", new: newNo, text: raw.slice(1) };
      newNo += 1;
      return line;
    }
    if (raw.startsWith("-")) {
      const line: Line = { kind: "del", old: oldNo, text: raw.slice(1) };
      oldNo += 1;
      return line;
    }
    const text = raw.startsWith(" ") ? raw.slice(1) : raw;
    const line: Line = { kind: "ctx", old: oldNo, new: newNo, text };
    oldNo += 1;
    newNo += 1;
    return line;
  });
}

export function DiffView({ lines }: { lines: string[] }) {
  return (
    <div className="overflow-x-auto px-2 py-2 font-mono text-[11.5px] leading-[1.65]">
      {parse(lines).map((line, index) => {
        if (line.kind === "meta") {
          return (
            <div key={index} className="whitespace-pre px-1 font-semibold text-[var(--d-accent)]">
              {line.text}
            </div>
          );
        }
        if (line.kind === "hunk") {
          return (
            <div key={index} className="whitespace-pre px-1 text-[var(--d-accent2)]">
              {line.text}
            </div>
          );
        }
        const tone =
          line.kind === "add"
            ? "bg-[rgba(220,220,220,0.10)] text-[var(--d-ok)]"
            : line.kind === "del"
              ? "bg-[rgba(110,110,110,0.16)] text-[var(--d-err)]"
              : "text-[var(--d-dim)]";
        return (
          <div key={index} className={`flex whitespace-pre ${tone}`}>
            <span className="w-9 shrink-0 select-none pr-2 text-right text-[var(--d-dim)]/70">
              {line.old ?? ""}
            </span>
            <span className="w-9 shrink-0 select-none pr-2 text-right text-[var(--d-dim)]/70">
              {line.new ?? ""}
            </span>
            <span className="pr-2">{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
            <span>{line.text || " "}</span>
          </div>
        );
      })}
    </div>
  );
}
