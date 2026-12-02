import React from "react";

function inline(text: string, prefix: string): React.ReactNode[] {
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*[^*]+\*)/g;
  const parts = text.split(pattern).filter((p) => p !== "");
  return parts.map((part, i) => {
    const key = `${prefix}-${i}`;
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={key} className="font-semibold text-[var(--d-fg)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code
          key={key}
          className="rounded border border-[var(--d-border)] bg-[var(--d-code)] px-1 py-0.5 font-mono text-[0.9em] text-[var(--d-fg)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) {
      return (
        <a
          key={key}
          href={link[2]}
          target="_blank"
          rel="noreferrer"
          className="text-[var(--d-accent)] underline underline-offset-2"
        >
          {link[1]}
        </a>
      );
    }
    if (part.startsWith("*") && part.endsWith("*")) {
      return (
        <em key={key} className="text-[var(--d-fg)]">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

function Table({ rows, prefix }: { rows: string[]; prefix: string }) {
  const parsed = rows
    .map((line) => line.trim())
    .filter((line) => !/^\|?[\s:-]+\|[\s:|-]*$/.test(line))
    .map((line) =>
      line
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim()),
    );
  if (parsed.length === 0) return null;
  const [head, ...body] = parsed;
  return (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-left text-[12px]">
        <thead>
          <tr>
            {head.map((cell, i) => (
              <th
                key={`${prefix}-h-${i}`}
                className="border border-[var(--d-border)] bg-[var(--d-code)] px-2 py-1 font-mono font-medium text-[var(--d-accent2)]"
              >
                {inline(cell, `${prefix}-h-${i}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, r) => (
            <tr key={`${prefix}-r-${r}`}>
              {row.map((cell, c) => (
                <td
                  key={`${prefix}-c-${r}-${c}`}
                  className="border border-[var(--d-border)] px-2 py-1 text-[var(--d-fg)]"
                >
                  {inline(cell, `${prefix}-c-${r}-${c}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RichText({ text, streaming }: { text: string; streaming?: boolean }) {
  const lines = text.split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let para: string[] = [];

  const flush = () => {
    if (para.length === 0) return;
    const key = `p-${blocks.length}`;
    blocks.push(
      <p key={key} className="leading-relaxed text-[var(--d-fg)]">
        {inline(para.join(" "), key)}
      </p>,
    );
    para = [];
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith("```")) {
      flush();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("```")) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      const key = `code-${blocks.length}`;
      blocks.push(
        <pre
          key={key}
          className="overflow-x-auto rounded-md border border-[var(--d-border)] bg-[var(--d-code)] px-3 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--d-fg)]"
        >
          <code>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    if (/^#{1,4}\s/.test(line)) {
      flush();
      const level = (line.match(/^#+/) ?? ["#"])[0].length;
      const content = line.replace(/^#+\s*/, "");
      const key = `h-${blocks.length}`;
      const cls =
        level <= 2
          ? "mt-3 text-[15px] font-semibold text-[var(--d-accent)]"
          : "mt-2 text-[13px] font-semibold text-[var(--d-accent2)]";
      blocks.push(
        <div key={key} className={`font-mono ${cls}`}>
          {inline(content, key)}
        </div>,
      );
      i += 1;
      continue;
    }

    if (line.trim() === "") {
      flush();
      i += 1;
      continue;
    }

    if (/^[-*]\s/.test(line)) {
      flush();
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*]\s/, ""));
        i += 1;
      }
      const key = `ul-${blocks.length}`;
      blocks.push(
        <ul key={key} className="my-1.5 space-y-1 pl-4">
          {items.map((item, n) => (
            <li key={`${key}-${n}`} className="list-disc text-[var(--d-fg)] marker:text-[var(--d-accent)]">
              {inline(item, `${key}-${n}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s/.test(line)) {
      flush();
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s/, ""));
        i += 1;
      }
      const key = `ol-${blocks.length}`;
      blocks.push(
        <ol key={key} className="my-1.5 space-y-1 pl-5">
          {items.map((item, n) => (
            <li key={`${key}-${n}`} className="list-decimal text-[var(--d-fg)] marker:text-[var(--d-accent)]">
              {inline(item, `${key}-${n}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    if (line.trim().startsWith("|")) {
      flush();
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(lines[i]);
        i += 1;
      }
      blocks.push(<Table key={`table-${blocks.length}`} rows={rows} prefix={`table-${blocks.length}`} />);
      continue;
    }

    para.push(line);
    i += 1;
  }
  flush();

  return (
    <div className="space-y-2 text-[13px]">
      {blocks}
      {streaming && <span className="cursor-blink inline-block h-3 w-1.5 bg-[var(--d-accent)] align-middle" />}
    </div>
  );
}
