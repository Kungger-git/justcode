export class ProviderError extends Error {
  status: number | undefined;
  code: string | undefined;
  retryAfterMs: number | undefined;
  body: string | undefined;

  constructor(
    message: string,
    opts: {
      status?: number;
      code?: string;
      retryAfterMs?: number;
      body?: string;
    } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.status = opts.status;
    this.code = opts.code;
    this.retryAfterMs = opts.retryAfterMs;
    this.body = opts.body;
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** A timeout is not a user cancellation; callers may retry it. */
export function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export function providerErrorFromResponse(
  status: number,
  body: string,
  retryAfterHeader?: string | null,
): ProviderError {
  let code: string | undefined;
  let message = `Request failed with HTTP ${status}`;
  try {
    const parsed = JSON.parse(body) as {
      error?: { type?: string; code?: string; message?: string };
      code?: string;
      message?: string;
    };
    code = parsed.error?.type ?? parsed.error?.code ?? parsed.code;
    message = parsed.error?.message ?? parsed.message ?? message;
  } catch {
    if (body.trim().length > 0) message = body.trim().slice(0, 500);
  }

  let retryAfterMs: number | undefined;
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds >= 0) {
      retryAfterMs = seconds * 1000;
    } else {
      const date = Date.parse(retryAfterHeader);
      if (Number.isFinite(date)) retryAfterMs = Math.max(0, date - Date.now());
    }
  }

  if (retryAfterMs !== undefined) {
    const reset = new Date(Date.now() + retryAfterMs).toLocaleString();
    message += ` The provider suggests retrying around ${reset}.`;
  }

  if (status === 401 || status === 403) {
    message +=
      " Check the API key: set OPENROUTER_KEY in ~/.env, JUSTCODE_API_KEY, or --api-key.";
  } else if (
    status === 404 &&
    /no endpoints found|data policy|privacy|prompt training/i.test(body)
  ) {
    message +=
      " OpenRouter free models may require enabling free endpoints that log prompts: " +
      "https://openrouter.ai/settings/privacy";
  } else if (status === 429 && /openrouter|free[- ]model/i.test(body)) {
    message +=
      " OpenRouter free models share an account-wide daily limit. Wait for the reset, " +
      "add credits to raise the limit, or switch to a paid model.";
  }

  return new ProviderError(message, { status, code, retryAfterMs, body });
}
