import type { McpServerConfig } from "../config.ts";
import { VERSION } from "../config.ts";
import type { Tool } from "../tools/types.ts";
import { stringArg } from "../tools/types.ts";
import { HttpMcpTransport } from "./http.ts";
import { StdioMcpTransport } from "./stdio.ts";
import type { McpCallResult, McpServerState, McpToolDefinition, McpTransport } from "./types.ts";

const PROTOCOL_VERSION = "2024-11-05";

interface Entry {
  name: string;
  config: McpServerConfig;
  state: McpServerState;
  transport?: McpTransport;
  initialized?: Promise<void>;
}

export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, "_")}__${tool.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

function isReadOnly(definition: McpToolDefinition): boolean {
  if (definition.readOnly === true) return true;
  const annotations = (definition as McpToolDefinition & {
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  }).annotations;
  return annotations?.readOnlyHint === true && annotations?.destructiveHint !== true;
}

/** Manages configured MCP servers and exposes their tools to the agent. */
export class McpManager {
  private entries = new Map<string, Entry>();
  private active = new Set<string>();
  private discovered = false;

  constructor(servers: Record<string, McpServerConfig>) {
    for (const [name, config] of Object.entries(servers)) {
      this.entries.set(name, {
        name,
        config,
        state: { name, config, connected: false, tools: [] },
      });
    }
  }

  get configured(): boolean {
    return this.entries.size > 0;
  }

  states(): McpServerState[] {
    return [...this.entries.values()].map((entry) => entry.state);
  }

  /** Start every server once and cache its tool list. Errors are recorded per server. */
  async discover(signal?: AbortSignal): Promise<McpServerState[]> {
    if (this.discovered) return this.states();
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        try {
          await this.ensure(entry, signal);
          const tools: McpToolDefinition[] = [];
          let cursor: string | undefined;
          for (let page = 0; page < 20; page++) {
            const result = (await entry.transport!.request(
              "tools/list",
              cursor ? { cursor } : {},
              signal,
            )) as { tools?: unknown[]; nextCursor?: unknown };
            for (const raw of result?.tools ?? []) {
              if (!raw || typeof raw !== "object") continue;
              const item = raw as Record<string, unknown>;
              if (typeof item.name !== "string" || !item.name) continue;
              tools.push({
                name: item.name,
                description: typeof item.description === "string" ? item.description : "",
                inputSchema:
                  item.inputSchema && typeof item.inputSchema === "object"
                    ? (item.inputSchema as Record<string, unknown>)
                    : { type: "object", properties: {} },
                readOnly:
                  (item.annotations as { readOnlyHint?: boolean } | undefined)?.readOnlyHint ===
                  true,
              });
            }
            if (typeof result?.nextCursor !== "string" || !result.nextCursor) break;
            cursor = result.nextCursor;
          }
          entry.state.tools = tools;
          entry.state.connected = true;
          for (const tool of tools) {
            this.active.add(mcpToolName(entry.name, tool.name));
          }
        } catch (error) {
          entry.state.connected = false;
          entry.state.error = error instanceof Error ? error.message : String(error);
        }
      }),
    );
    this.discovered = true;
    return this.states();
  }

  /** Mark additional MCP tools active after a tool_search match. */
  activate(names: string[]): void {
    for (const name of names) this.active.add(name);
  }

  private toolEnabled(entry: Entry, tool: string): boolean {
    const enabled = entry.config.enabledTools;
    if (enabled && enabled.length > 0 && !enabled.includes(tool)) return false;
    const disabled = entry.config.disabledTools;
    if (disabled && disabled.includes(tool)) return false;
    return true;
  }

  allTools(): Tool[] {
    const manager = this;
    const tools: Tool[] = [];
    for (const entry of this.entries.values()) {
      for (const definition of entry.state.tools) {
        if (!this.toolEnabled(entry, definition.name)) continue;
        const name = mcpToolName(entry.name, definition.name);
        tools.push({
          name,
          description: `[MCP ${entry.name}] ${definition.description}`,
          parameters: definition.inputSchema,
          readOnly: isReadOnly(definition),
          summarize(args) {
            const json = JSON.stringify(args);
            return json.length > 120 ? `${json.slice(0, 120)}…` : json;
          },
          async execute(args, ctx) {
            return manager.call(entry.name, definition.name, args, ctx.signal);
          },
        });
      }
    }
    return tools;
  }

  activeTools(): Tool[] {
    return this.allTools().filter((tool) => this.active.has(tool.name));
  }

  hiddenCount(threshold: number): number {
    return Math.max(0, this.allTools().length - threshold);
  }

  async call(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    const entry = this.entries.get(server);
    if (!entry) throw new Error(`Unknown MCP server "${server}".`);
    await this.ensure(entry, signal);
    const result = (await entry.transport!.request(
      "tools/call",
      { name: tool, arguments: args },
      signal,
    )) as McpCallResult;
    const parts: string[] = [];
    for (const content of result?.content ?? []) {
      if (content.type === "text" && typeof content.text === "string") {
        parts.push(content.text);
      } else if (content.type === "image") {
        parts.push(`[image ${content.mimeType ?? "unknown type"}]`);
      } else if (content.type === "resource" && typeof content.text === "string") {
        parts.push(content.text);
      }
    }
    const text = parts.join("\n") || "(MCP tool returned no content)";
    if (result?.isError) throw new Error(text);
    return text;
  }

  /** Search MCP tools by name and description, returning newly activated tools. */
  search(query: string, limit = 8): Array<{ name: string; description: string }> {
    const needle = query.trim().toLowerCase();
    const scored = this.allTools()
      .map((tool) => {
        const haystack = `${tool.name} ${tool.description}`.toLowerCase();
        let score = 0;
        if (needle && haystack.includes(needle)) score += 10;
        for (const word of needle.split(/\s+/).filter(Boolean)) {
          if (haystack.includes(word)) score += 3;
        }
        return { tool, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, limit));
    this.activate(scored.map((entry) => entry.tool.name));
    return scored.map((entry) => ({
      name: entry.tool.name,
      description: entry.tool.description,
    }));
  }

  toolSearchTool(): Tool {
    const manager = this;
    return {
      name: "tool_search",
      description:
        "Search the installed MCP tool catalog and activate matching tools. Use this when the tool you need is not in the current tool list.",
      readOnly: true,
      planSafe: true,
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words describing the tool you need" },
          limit: { type: "number", description: "Maximum tools to activate (default 8)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      summarize(args) {
        return String(args.query ?? "");
      },
      async execute(args) {
        const matches = manager.search(
          stringArg(args, "query"),
          typeof args.limit === "number" ? Math.max(1, Math.min(20, args.limit)) : 8,
        );
        if (matches.length === 0) return "No matching MCP tools. Try broader words.";
        return (
          "Activated tools for the next step:\n" +
          matches.map((match) => `- ${match.name}: ${match.description}`).join("\n")
        );
      },
    };
  }

  close(): void {
    for (const entry of this.entries.values()) {
      try {
        entry.transport?.close();
      } catch {
        // Best effort.
      }
    }
    this.entries.clear();
  }

  private async ensure(entry: Entry, signal?: AbortSignal): Promise<void> {
    if (entry.initialized) return entry.initialized;
    entry.initialized = (async () => {
      const transport: McpTransport =
        entry.config.transport === "http"
          ? new HttpMcpTransport(entry.config)
          : new StdioMcpTransport(entry.config);
      entry.transport = transport;
      await transport.request(
        "initialize",
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "justcode", version: VERSION },
        },
        signal,
      );
      await transport.notify("notifications/initialized");
    })();
    return entry.initialized;
  }
}
