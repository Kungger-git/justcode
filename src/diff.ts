export interface DiffLine {
  kind: "context" | "add" | "remove";
  text: string;
}

function lcsDiff(oldLines: string[], newLines: string[]): DiffLine[] {
  const max = 1200;
  if (oldLines.length > max || newLines.length > max) {
    let prefix = 0;
    while (
      prefix < oldLines.length &&
      prefix < newLines.length &&
      oldLines[prefix] === newLines[prefix]
    ) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < oldLines.length - prefix &&
      suffix < newLines.length - prefix &&
      oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
      suffix++;
    }
    return [
      ...oldLines.slice(0, prefix).map((text): DiffLine => ({ kind: "context", text })),
      ...oldLines.slice(prefix, oldLines.length - suffix).map((text): DiffLine => ({ kind: "remove", text })),
      ...newLines.slice(prefix, newLines.length - suffix).map((text): DiffLine => ({ kind: "add", text })),
      ...oldLines.slice(oldLines.length - suffix).map((text): DiffLine => ({ kind: "context", text })),
    ];
  }

  const n = oldLines.length;
  const m = newLines.length;
  const table: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] =
        oldLines[i] === newLines[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      result.push({ kind: "context", text: oldLines[i] });
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      result.push({ kind: "remove", text: oldLines[i] });
      i++;
    } else {
      result.push({ kind: "add", text: newLines[j] });
      j++;
    }
  }
  while (i < n) result.push({ kind: "remove", text: oldLines[i++] });
  while (j < m) result.push({ kind: "add", text: newLines[j++] });
  return result;
}

/** Compact unified diff with a few lines of context and a hard line cap. */
export function diffLines(oldText: string, newText: string, context = 3, maxLines = 160): string {
  if (oldText === newText) return "(no changes)";
  const oldLines = oldText.replace(/\r\n/g, "\n").split("\n");
  const newLines = newText.replace(/\r\n/g, "\n").split("\n");
  const lines = lcsDiff(oldLines, newLines);

  const keep = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind === "context") return;
    for (let offset = -context; offset <= context; offset++) {
      const target = index + offset;
      if (target >= 0 && target < lines.length) keep.add(target);
    }
  });

  const output: string[] = [];
  let previousKept = -2;
  lines.forEach((line, index) => {
    if (!keep.has(index)) return;
    if (index !== previousKept + 1) output.push("@@");
    previousKept = index;
    const prefix = line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";
    output.push(prefix + line.text);
  });

  if (output.length > maxLines) {
    output.length = maxLines;
    output.push(`… diff truncated (${lines.length} lines total)`);
  }
  return output.join("\n");
}
