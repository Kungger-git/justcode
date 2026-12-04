/**
 * A short-lived cache for permission previews.
 *
 * The permission prompt already diffs a write/edit before asking. Once the
 * user approves, the tool can reuse that exact diff instead of computing it a
 * second time. Entries are cleared at the start of every turn.
 */
const cache = new Map<string, string>();
const MAX_ENTRIES = 20;

export function diffKey(tool: string, args: Record<string, unknown>): string {
  return `${tool}\0${JSON.stringify(args)}`;
}

export function rememberDiff(key: string, diff: string): void {
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, diff);
}

export function takeDiff(key: string): string | undefined {
  const diff = cache.get(key);
  if (diff !== undefined) cache.delete(key);
  return diff;
}

export function clearDiffCache(): void {
  cache.clear();
}
