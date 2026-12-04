export interface DiffLine {
  kind: "context" | "add" | "remove";
  text: string;
}

/**
 * Myers O(ND) diff. Common prefixes and suffixes are trimmed first, which
 * keeps the trace small for the usual "a few lines changed" case.
 */
function myersDiff(oldLines: string[], newLines: string[]): DiffLine[] {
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

  const a = oldLines.slice(prefix, oldLines.length - suffix);
  const b = newLines.slice(prefix, newLines.length - suffix);
  const head = oldLines.slice(0, prefix).map((text): DiffLine => ({ kind: "context", text }));
  const tail = oldLines
    .slice(oldLines.length - suffix)
    .map((text): DiffLine => ({ kind: "context", text }));

  const max = a.length + b.length;
  if (max === 0) return [...head, ...tail];

  const offset = max;
  const v = new Int32Array(2 * max + 1);
  const trace: Int32Array[] = [];
  let found = -1;

  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < a.length && y < b.length && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= a.length && y >= b.length) {
        found = d;
        break outer;
      }
    }
  }

  const middle: DiffLine[] = [];
  let x = a.length;
  let y = b.length;
  for (let depth = found; depth > 0; depth--) {
    const previous = trace[depth];
    const k = x - y;
    let prevK: number;
    if (k === -depth || (k !== depth && previous[offset + k - 1] < previous[offset + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = previous[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      middle.push({ kind: "context", text: a[x - 1] });
      x--;
      y--;
    }
    if (x === prevX) {
      middle.push({ kind: "add", text: b[y - 1] });
      y--;
    } else {
      middle.push({ kind: "remove", text: a[x - 1] });
      x--;
    }
  }
  while (x > 0 && y > 0) {
    middle.push({ kind: "context", text: a[x - 1] });
    x--;
    y--;
  }
  while (x > 0) {
    middle.push({ kind: "remove", text: a[x - 1] });
    x--;
  }
  while (y > 0) {
    middle.push({ kind: "add", text: b[y - 1] });
    y--;
  }
  middle.reverse();

  return [...head, ...middle, ...tail];
}

function fallbackDiff(oldLines: string[], newLines: string[]): DiffLine[] {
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

/** Myers is quadratic in memory for huge unrelated files; fall back there. */
const MAX_MYERS_LINES = 900;

function diffLinesInternal(oldLines: string[], newLines: string[]): DiffLine[] {
  if (oldLines.length > MAX_MYERS_LINES || newLines.length > MAX_MYERS_LINES) {
    return fallbackDiff(oldLines, newLines);
  }
  return myersDiff(oldLines, newLines);
}

/** Compact unified diff with a few lines of context and a hard line cap. */
export function diffLines(oldText: string, newText: string, context = 3, maxLines = 160): string {
  if (oldText === newText) return "(no changes)";
  const oldLines = oldText.replace(/\r\n/g, "\n").split("\n");
  const newLines = newText.replace(/\r\n/g, "\n").split("\n");
  const lines = diffLinesInternal(oldLines, newLines);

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
