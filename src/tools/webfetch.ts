import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { WebsearchConfig } from "../config.ts";
import { fetchWithProxy } from "../proxy.ts";
import type { Tool } from "./types.ts";
import { numberArg, stringArg } from "./types.ts";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT = 48 * 1024;
const MAX_REDIRECTS = 10;

function ipv4Blocked(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b, c] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function expandIpv6(address: string): number[] | undefined {
  let value = address.toLowerCase().split("%")[0];
  if (!value.includes(":")) return undefined;
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    const tail = value.slice(lastColon + 1).split(".").map(Number);
    if (tail.length !== 4 || tail.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return undefined;
    }
    value = `${value.slice(0, lastColon + 1)}${((tail[0] << 8) | tail[1]).toString(16)}:${((tail[2] << 8) | tail[3]).toString(16)}`;
  }
  const [head, tail] = value.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  if (value.includes("::") && left.length + right.length > 7) return undefined;
  const fill = value.includes("::") ? 8 - left.length - right.length : 0;
  const words = [...left, ...Array<string>(fill).fill("0"), ...right];
  if (words.length !== 8) return undefined;
  const parsed = words.map((word) => Number.parseInt(word || "0", 16));
  return parsed.some((word) => !Number.isInteger(word) || word < 0 || word > 0xffff)
    ? undefined
    : parsed;
}

/** True for loopback, private, link-local, CGNAT, and other non-public IPs. */
export function isPrivateAddress(address: string): boolean {
  const value = address.trim().replace(/^\[|\]$/g, "");
  if (isIP(value) === 4) return ipv4Blocked(value);
  if (isIP(value) !== 6) return false;
  const words = expandIpv6(value);
  if (!words) return false;
  // IPv4-mapped IPv6, e.g. ::ffff:127.0.0.1.
  if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
    const mapped = `${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`;
    return ipv4Blocked(mapped);
  }
  if (words.every((word) => word === 0)) return true; // ::
  if (words.slice(0, 7).every((word) => word === 0) && words[7] === 1) return true; // ::1
  if ((words[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((words[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((words[0] & 0xff00) === 0xff00) return true; // multicast
  if (words[0] === 0x2001 && words[1] === 0x0db8) return true; // documentation
  return false;
}

type Lookup = typeof lookup;

/** Resolve a URL host and reject it when any address is non-public. */
export async function assertPublicUrl(
  url: URL,
  lookupFn: Lookup = lookup,
): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http and https URLs are supported.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new Error("Local and private network URLs are blocked.");
    return;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookupFn(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve the host "${host}".`);
  }
  if (addresses.length === 0) throw new Error(`Could not resolve the host "${host}".`);
  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error("Local and private network URLs are blocked.");
  }
}

interface FetchDependencies {
  fetch?: typeof fetch;
  lookup?: Lookup;
}

/**
 * Fetch a URL, validating the host before every request and every redirect.
 * Using manual redirects prevents a public URL from bouncing to localhost.
 */
export async function fetchPublicUrl(
  input: string | URL,
  init: RequestInit = {},
  dependencies: FetchDependencies = {},
): Promise<Response> {
  const doFetch = dependencies.fetch ?? fetchWithProxy;
  let current = input instanceof URL ? new URL(input.href) : new URL(input);
  for (let redirects = 0; ; redirects++) {
    await assertPublicUrl(current, dependencies.lookup);
    const response = await doFetch(current, { ...init, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location) return response;
    if (redirects >= MAX_REDIRECTS) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}).`);
    }
    await response.body?.cancel().catch(() => undefined);
    current = new URL(location, current);
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

/** Very small HTML-to-text reader: enough for documentation and articles. */
export function htmlToText(html: string): string {
  const withoutHead = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const blocks = withoutHead
    .replace(/<(?:br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|section|article|header|footer|li|tr|h[1-6]|pre|blockquote)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level: string) => `${"#".repeat(Number(level))} `)
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(blocks)
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncate(text: string): string {
  return text.length > MAX_OUTPUT
    ? `${text.slice(0, MAX_OUTPUT)}\n… content truncated (${text.length} characters).`
    : text;
}

export const webfetchTool: Tool = {
  name: "webfetch",
  description:
    "Fetch a public http(s) URL and return readable text. HTML is converted to Markdown-like text. " +
    "Use it to read documentation or issues; it cannot access localhost or private networks.",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "http or https URL to fetch" },
      format: {
        type: "string",
        enum: ["text", "markdown", "html"],
        description: "How to render the response (default text)",
      },
      timeout: { type: "number", description: "Timeout in milliseconds (default 30000)" },
    },
    required: ["url"],
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.url ?? "");
  },
  async execute(args, ctx) {
    let url: URL;
    try {
      url = new URL(stringArg(args, "url"));
    } catch {
      throw new Error("url must be a valid absolute http(s) URL.");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("Only http and https URLs are supported.");
    }
    await assertPublicUrl(url);
    const timeout = Math.min(120_000, Math.max(1000, numberArg(args, "timeout", 30_000)));
    const format = stringArg(args, "format", "text");
    const signal = AbortSignal.any([
      ...(ctx.signal ? [ctx.signal] : []),
      AbortSignal.timeout(timeout),
    ]);

    let response: Response;
    try {
      response = await fetchPublicUrl(url, {
        signal,
        headers: {
          "User-Agent": "justcode/0.1.0",
          Accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5",
        },
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(`The request timed out after ${timeout}ms.`);
      }
      throw new Error(`Could not fetch ${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText} for ${url}.`);
    }
    const length = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(length) && length > MAX_BYTES) {
      throw new Error(`Response is ${(length / 1024 / 1024).toFixed(1)} MB, larger than the 2 MB limit.`);
    }

    const reader = response.body?.getReader();
    if (!reader) return "(empty response)";
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > MAX_BYTES) {
          throw new Error("Response exceeded the 2 MB limit.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
    if (buffer.subarray(0, 4096).includes(0)) {
      throw new Error(`The response is binary (${response.headers.get("content-type") ?? "unknown type"}).`);
    }
    const text = buffer.toString("utf8");
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (format === "html") return truncate(text);
    if (contentType.includes("json") || format === "markdown") {
      return truncate(contentType.includes("html") && format === "markdown" ? htmlToText(text) : text);
    }
    if (contentType.includes("html") || /^\s*<!doctype html|<html\b/i.test(text)) {
      return truncate(htmlToText(text));
    }
    return truncate(text);
  },
};

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function formatResults(query: string, results: SearchResult[]): string {
  if (results.length === 0) return `No results for "${query}".`;
  return [
    `Search results for "${query}"`,
    ...results.map(
      (result, index) =>
        `${index + 1}. ${result.title}\n   ${result.url}\n   ${result.snippet.replace(/\s+/g, " ").trim()}`,
    ),
  ].join("\n\n");
}

export function createWebsearchTool(config: WebsearchConfig): Tool {
  return {
    name: "websearch",
    description:
      "Search the web and return titles, URLs, and snippets. Use webfetch to read a promising result.",
    readOnly: true,
    planSafe: true,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        count: { type: "number", description: "Number of results (default 5, max 10)" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    summarize(args) {
      return String(args.query ?? "");
    },
    async execute(args, ctx) {
      const query = stringArg(args, "query").trim();
      if (!query) throw new Error("query must not be empty.");
      const count = Math.min(10, Math.max(1, Math.floor(numberArg(args, "count", 5))));
      const provider = config.provider ?? "brave";
      const url =
        config.url ??
        (provider === "tavily"
          ? "https://api.tavily.com/search"
          : "https://api.search.brave.com/res/v1/web/search");
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": "justcode/0.1.0",
      };
      const body: Record<string, unknown> =
        provider === "tavily"
          ? { query, max_results: count }
          : { q: query, count };
      if (provider === "brave") headers["X-Subscription-Token"] = config.apiKey ?? "";
      if (provider === "tavily") body.api_key = config.apiKey ?? "";

      const signal = AbortSignal.any([
        ...(ctx.signal ? [ctx.signal] : []),
        AbortSignal.timeout(30_000),
      ]);
      const response = await fetchWithProxy(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        throw new Error(`Search failed with HTTP ${response.status}.`);
      }
      const payload = (await response.json()) as Record<string, unknown>;
      let results: SearchResult[] = [];
      if (provider === "tavily") {
        const list = Array.isArray(payload.results) ? payload.results : [];
        results = list
          .map((raw) => {
            const item = raw as Record<string, unknown>;
            return {
              title: typeof item.title === "string" ? item.title : "",
              url: typeof item.url === "string" ? item.url : "",
              snippet: typeof item.content === "string" ? item.content : "",
            };
          })
          .filter((item) => item.url);
      } else {
        const web = payload.web as { results?: unknown[] } | undefined;
        const list = Array.isArray(web?.results) ? web.results : [];
        results = list
          .map((raw) => {
            const item = raw as Record<string, unknown>;
            return {
              title: typeof item.title === "string" ? item.title : "",
              url: typeof item.url === "string" ? item.url : "",
              snippet:
                typeof item.description === "string"
                  ? item.description
                  : typeof item.snippet === "string"
                    ? item.snippet
                    : "",
            };
          })
          .filter((item) => item.url);
      }
      return formatResults(query, results.slice(0, count));
    },
  };
}
