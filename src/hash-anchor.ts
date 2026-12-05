import { createHash } from "node:crypto";

export interface RegionAnchor {
  /** 1-based inclusive start line. */
  startLine: number;
  /** 1-based inclusive end line. */
  endLine: number;
  hash: string;
}

export function hashContent(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Accept `sha256:<hex>` or a bare hex digest. */
export function normalizeHash(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/^sha256:/, "");
  if (!/^[a-f0-9]{8,64}$/.test(normalized)) {
    throw new Error(
      `Invalid hash "${value.slice(0, 80)}". Use the sha256 value returned by the read tool.`,
    );
  }
  return normalized;
}

export function formatHash(hash: string): string {
  return `sha256:${hash}`;
}

export function regionText(content: string, startLine: number, endLine: number): string {
  const lines = content.split(/\r?\n/);
  const start = Math.max(1, Math.floor(startLine));
  const end = Math.min(lines.length, Math.floor(endLine));
  if (start > end) {
    throw new Error(`Invalid line range ${startLine}-${endLine}.`);
  }
  return lines.slice(start - 1, end).join("\n");
}

export function hashRegion(content: string, startLine: number, endLine: number): string {
  return hashContent(regionText(content, startLine, endLine));
}

export function assertFileHash(
  current: string,
  expected: string | undefined,
  displayPath: string,
): void {
  if (expected === undefined) return;
  const wanted = normalizeHash(expected);
  const actual = hashContent(current);
  if (!actual.startsWith(wanted)) {
    throw new Error(
      `${displayPath} no longer matches the expected hash. ` +
        `Current ${formatHash(actual)}. Read the file again before editing.`,
    );
  }
}

export function assertRegionHash(
  content: string,
  anchor: RegionAnchor | undefined,
  displayPath: string,
): void {
  if (!anchor) return;
  const wanted = normalizeHash(anchor.hash);
  const actual = hashRegion(content, anchor.startLine, anchor.endLine);
  if (!actual.startsWith(wanted)) {
    throw new Error(
      `Lines ${anchor.startLine}-${anchor.endLine} of ${displayPath} no longer match the expected hash. ` +
        "Read the file again before editing.",
    );
  }
}

export function isRegionAnchor(value: unknown): value is RegionAnchor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const anchor = value as Record<string, unknown>;
  return (
    typeof anchor.startLine === "number" &&
    Number.isFinite(anchor.startLine) &&
    anchor.startLine >= 1 &&
    typeof anchor.endLine === "number" &&
    Number.isFinite(anchor.endLine) &&
    anchor.endLine >= anchor.startLine &&
    typeof anchor.hash === "string"
  );
}
