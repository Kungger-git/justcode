import type { McpServerConfig } from "../config.ts";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly?: boolean;
}

export interface McpContent {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface McpCallResult {
  content: McpContent[];
  isError: boolean;
}

export interface McpTransport {
  request(
    method: string,
    params: Record<string, unknown> | undefined,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<unknown>;
  notify(method: string, params?: Record<string, unknown>): Promise<void>;
  close(): void;
}

export interface McpServerState {
  name: string;
  config: McpServerConfig;
  connected: boolean;
  tools: McpToolDefinition[];
  error?: string;
}
