import type { McpServerConfig } from "../config.ts";
import { sseData, splitSseEvents } from "../providers/http.ts";
import type { McpTransport } from "./types.ts";
import { fetchWithProxy } from "../proxy.ts";

const DEFAULT_TIMEOUT = 60_000;

/** JSON-RPC over HTTP POST, with optional SSE responses and session headers. */
export class HttpMcpTransport implements McpTransport {
  private url: string;
  private headers: Record<string, string>;
  private nextId = 1;
  private sessionId: string | undefined;

  constructor(config: McpServerConfig) {
    if (!config.url) throw new Error("MCP HTTP server needs a url.");
    this.url = config.url;
    this.headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": "justcode/0.1.0",
      ...(config.headers ?? {}),
    };
  }

  async request(
    method: string,
    params: Record<string, unknown> | undefined,
    signal?: AbortSignal,
    timeoutMs = DEFAULT_TIMEOUT,
  ): Promise<unknown> {
    const id = this.nextId++;
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetchWithProxy(this.url, {
        method: "POST",
        headers: {
          ...this.headers,
          ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} }),
        signal: combined,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(`MCP request "${method}" timed out after ${timeoutMs}ms.`);
      }
      throw error;
    }
    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    if (!response.ok) {
      throw new Error(`MCP HTTP ${response.status} for ${method}.`);
    }
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.includes("text/event-stream")) {
      const text = await response.text();
      const parsed = splitSseEvents(text);
      for (const block of parsed.events) {
        const data = sseData(block);
        if (!data) continue;
        const message = JSON.parse(data) as Record<string, unknown>;
        if (message.id !== id) continue;
        if (message.error) {
          const error = message.error as { message?: string; code?: number };
          throw new Error(`MCP error: ${error.message ?? "unknown error"}`);
        }
        return message.result;
      }
      throw new Error(`MCP server did not return a response for "${method}".`);
    }
    const message = (await response.json()) as Record<string, unknown>;
    if (message.error) {
      const error = message.error as { message?: string; code?: number };
      throw new Error(`MCP error: ${error.message ?? "unknown error"}`);
    }
    return message.result;
  }

  async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    const response = await fetchWithProxy(this.url, {
      method: "POST",
      headers: {
        ...this.headers,
        ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, params: params ?? {} }),
      signal: AbortSignal.timeout(30_000),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
  }

  close(): void {
    // HTTP is stateless from the client side.
  }
}
