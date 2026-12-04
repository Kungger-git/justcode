import type { ProviderKind } from "./types.ts";

function hostOf(baseUrl: string): string {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl) ? baseUrl : `https://${baseUrl}`);
    return url.hostname.toLowerCase();
  } catch {
    return "";
  }
}

function pathOf(baseUrl: string): string {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl) ? baseUrl : `https://${baseUrl}`);
    return url.pathname.replace(/\/+$/, "").toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Pick a wire protocol from the endpoint. Explicit configuration always wins.
 * The default stays openai-chat so generic compatible endpoints keep working.
 */
export function selectAdapterKind(baseUrl: string, override?: ProviderKind): ProviderKind {
  if (override) return override;
  const host = hostOf(baseUrl);
  const path = pathOf(baseUrl);
  if (host === "api.anthropic.com" || host.endsWith(".anthropic.com") || path.endsWith("/messages")) {
    return "anthropic";
  }
  if (path.endsWith("/responses")) return "openai-responses";
  return "openai-chat";
}

export function adapterLabel(kind: ProviderKind): string {
  switch (kind) {
    case "anthropic":
      return "Anthropic Messages";
    case "openai-responses":
      return "OpenAI Responses";
    default:
      return "OpenAI chat completions";
  }
}
