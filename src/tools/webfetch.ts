import type { WebsearchConfig } from "../config.ts";
import type { Tool } from "./types.ts";
import { numberArg, stringArg } from "./types.ts";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT = 48 * 1024;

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
    const host = url.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "0.0.0.0" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)
    ) {
      throw new Error("Local and private network URLs are blocked.");
    }
    const timeout = Math.min(120_000, Math.max(1000, numberArg(args, "timeout", 30_000)));
    const format = stringArg(args, "format", "text");
    const signal = AbortSignal.any([
      ...(ctx.signal ? [ctx.signal] : []),
      AbortSignal.timeout(timeout),
    ]);

    let response: Response;
    try {
      response = await fetch(url, {
        signal,
        redirect: "follow",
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
      const response = await fetch(url, {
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
