/**
 * Opt-in timing traces for startup and per-turn hot paths.
 *
 * Enable with `JUSTCODE_TRACE=1`. Traces go to stderr so they never corrupt the
 * JSONL protocol on stdout; the TUI surfaces the last stderr line, and the CLI
 * prints them directly.
 */

const enabled = process.env.JUSTCODE_TRACE === "1";
const origin = performance.now();

function elapsed(): string {
  return (performance.now() - origin).toFixed(1).padStart(9);
}

export function traceEnabled(): boolean {
  return enabled;
}

export function trace(label: string, data?: Record<string, unknown>): void {
  if (!enabled) return;
  let extra = "";
  if (data && Object.keys(data).length > 0) {
    try {
      extra = ` ${JSON.stringify(data)}`;
    } catch {
      extra = "";
    }
  }
  try {
    process.stderr.write(`justcode trace ${elapsed()}ms  ${label}${extra}\n`);
  } catch {
    // Tracing must never break the app.
  }
}

/** Time a synchronous or asynchronous operation and trace its duration. */
export function traceTimer(label: string): <T>(value: T, data?: Record<string, unknown>) => T {
  const started = performance.now();
  return <T>(value: T, data?: Record<string, unknown>): T => {
    trace(label, { ms: Number((performance.now() - started).toFixed(1)), ...data });
    return value;
  };
}
