import { formatDuration, isAbortError } from "../errors.ts";

const DEFAULT_IDLE_TIMEOUT = 90_000;

export interface IdleTimeout {
  signal: AbortSignal;
  reset(): void;
  cleanup(): void;
  readonly timedOut: boolean;
}

export function idleTimeout(ms: number, parent?: AbortSignal): IdleTimeout {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parent?.reason ?? new DOMException("Aborted", "AbortError"));
  };
  const reset = () => {
    if (controller.signal.aborted) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("Stream idle timeout", "TimeoutError"));
    }, ms);
    timer.unref?.();
  };

  if (parent?.aborted) onParentAbort();
  else {
    parent?.addEventListener("abort", onParentAbort, { once: true });
    reset();
  }

  return {
    signal: controller.signal,
    reset,
    cleanup() {
      if (timer !== undefined) clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
    get timedOut() {
      return timedOut;
    },
  };
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Split complete SSE blocks, accepting LF, CRLF, and CR line endings. */
export function splitSseEvents(buffer: string): { events: string[]; rest: string } {
  const events: string[] = [];
  let rest = buffer;
  for (;;) {
    const match = /\r?\n\r?\n|\r\r/.exec(rest);
    if (!match || match.index === undefined) break;
    events.push(rest.slice(0, match.index));
    rest = rest.slice(match.index + match[0].length);
  }
  return { events, rest };
}

/** Extract the `data:` payloads from one SSE block. */
export function sseData(block: string): string | undefined {
  const lines = block
    .split(/\r\n|\r|\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart());
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** Extract the `event:` name from one SSE block. */
export function sseEventName(block: string): string | undefined {
  for (const line of block.split(/\r\n|\r|\n/)) {
    if (line.startsWith("event:")) return line.slice(6).trim();
  }
  return undefined;
}

export function headersWithKey(
  options: { apiKey?: string; userAgent?: string },
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "User-Agent": options.userAgent ?? "justcode/0.1.0",
    ...extra,
  };
  const key = options.apiKey?.trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

export function streamIdleMessage(ms: number, phase: "connect" | "stream"): string {
  return phase === "connect"
    ? `The provider did not respond within ${formatDuration(ms)}.`
    : `The provider stream was idle for ${formatDuration(ms)}.`;
}

export { DEFAULT_IDLE_TIMEOUT, isAbortError };
