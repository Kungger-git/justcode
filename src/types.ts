export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ImageAttachment {
  /** MIME type, e.g. image/png. */
  mimeType: string;
  /** Base64-encoded bytes (no data: prefix). */
  data: string;
  /** Optional source path for display. */
  path?: string;
}

/**
 * A provider-native reasoning block. Keeping the raw shape lets Anthropic
 * signatures and OpenAI Responses encrypted content survive a tool loop.
 */
export interface ReasoningDetail {
  provider: "openai-chat" | "anthropic" | "openai-responses" | string;
  text?: string;
  signature?: string;
  id?: string;
  encryptedContent?: string;
  summary?: string;
  /** Extra provider fields, preserved verbatim. */
  raw?: Record<string, unknown>;
}

export interface ChatMessage {
  role: Role;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** Reasoning text from the provider. */
  reasoning?: string;
  /** Provider-specific reasoning blocks for round-tripping. */
  reasoningDetails?: ReasoningDetail[];
  /** Images attached to a user message. */
  images?: ImageAttachment[];
}

export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
  };
  /** Anthropic cache accounting. */
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
}

export interface ToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface StreamResult {
  content: string;
  reasoning: string;
  reasoningDetails?: ReasoningDetail[];
  toolCalls: ToolCall[];
  usage?: Usage;
  finishReason?: string;
}
