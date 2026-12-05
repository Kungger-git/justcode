import { ProviderError, providerErrorFromResponse } from "../errors.ts";
import { parseModelsPayload } from "../models/parse.ts";
import type { ModelInfo } from "../models/types.ts";
import type { ChatMessage, ReasoningDetail, StreamResult, ToolCall } from "../types.ts";
import {
  DEFAULT_IDLE_TIMEOUT,
  idleTimeout,
  sseData,
  sseEventName,
  splitSseEvents,
} from "./http.ts";
import { endpoint } from "./types.ts";
import type { AdapterOptions, AdapterRequest, ProviderAdapter } from "./types.ts";
import { fetchWithProxy } from "../proxy.ts";

interface AnthropicBlock {
  type: string;
  text?: string;
  thinking?: string;
  signature?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

function messagesEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/messages") ? trimmed : `${trimmed}/messages`;
}

function parseToolInput(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return { __raw: raw };
  }
}

function textBlocks(message: ChatMessage): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  if (message.content) blocks.push({ type: "text", text: message.content });
  for (const image of message.images ?? []) {
    blocks.push({
      type: "image",
      source: { type: "base64", media_type: image.mimeType, data: image.data },
    });
  }
  return blocks;
}

function anthropicMessages(
  messages: ChatMessage[],
  roundTripReasoning: boolean,
): { system: string; messages: Array<Record<string, unknown>> } {
  const system: string[] = [];
  const output: Array<Record<string, unknown>> = [];
  let pendingToolResults: Array<Record<string, unknown>> = [];

  const flushTools = () => {
    if (pendingToolResults.length === 0) return;
    output.push({ role: "user", content: pendingToolResults });
    pendingToolResults = [];
  };

  for (const message of messages) {
    if (message.role === "system") {
      if (message.content) system.push(message.content);
      continue;
    }
    if (message.role === "tool") {
      pendingToolResults.push({
        type: "tool_result",
        tool_use_id: message.tool_call_id ?? "",
        content: message.content ?? "",
      });
      continue;
    }
    flushTools();
    if (message.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      if (roundTripReasoning) {
        for (const detail of message.reasoningDetails ?? []) {
          if (detail.provider !== "anthropic") continue;
          if (detail.text || detail.signature) {
            blocks.push({
              type: "thinking",
              thinking: detail.text ?? "",
              signature: detail.signature ?? "",
            });
          }
        }
      }
      if (message.content) blocks.push({ type: "text", text: message.content });
      for (const call of message.tool_calls ?? []) {
        let input: Record<string, unknown> = {};
        try {
          input = JSON.parse(call.function.arguments) as Record<string, unknown>;
        } catch {
          input = { __raw: call.function.arguments };
        }
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.function.name,
          input,
        });
      }
      output.push({ role: "assistant", content: blocks.length > 0 ? blocks : "" });
      continue;
    }
    const blocks = textBlocks(message);
    output.push({ role: "user", content: blocks.length > 0 ? blocks : "" });
  }
  flushTools();
  return { system: system.join("\n\n"), messages: output };
}

function thinkingBudget(
  effort: string | undefined,
  maxTokens: number,
): number | undefined {
  if (!effort || effort === "none") return undefined;
  const requested =
    effort === "minimal"
      ? 1024
      : effort === "low"
        ? 2048
        : effort === "medium"
          ? 4096
          : effort === "high"
            ? 8192
            : 16_000;
  // Anthropic requires max_tokens to exceed the thinking budget, and a
  // budget below 1024 is rejected.
  const limit = maxTokens - 1024;
  if (limit < 1024) return undefined;
  return Math.min(requested, limit);
}

export class AnthropicAdapter implements ProviderAdapter {
  kind = "anthropic" as const;
  private options: AdapterOptions;

  constructor(options: AdapterOptions) {
    this.options = options;
  }

  private headers(accept = "text/event-stream"): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: accept,
      "anthropic-version": "2023-06-01",
      "User-Agent": "justcode/0.1.0",
    };
    const key = this.options.apiKey?.trim();
    if (key) {
      headers["x-api-key"] = key;
      // Proxies and gateways sometimes only look at Authorization.
      headers.Authorization = `Bearer ${key}`;
    }
    return headers;
  }

  private body(request: AdapterRequest, stream: boolean): Record<string, unknown> {
    const converted = anthropicMessages(
      request.messages,
      this.options.roundTripReasoning !== false,
    );
    const maxTokens = this.options.maxTokens;
    const body: Record<string, unknown> = {
      model: request.model ?? this.options.model,
      max_tokens: maxTokens,
      temperature: this.options.temperature,
      messages: converted.messages,
      stream,
    };
    if (converted.system) {
      body.system = [
        {
          type: "text",
          text: converted.system,
          cache_control: { type: "ephemeral" },
        },
      ];
    }
    const budget = thinkingBudget(this.options.reasoningEffort, maxTokens);
    if (budget !== undefined) {
      body.thinking = { type: "enabled", budget_tokens: budget };
      // Anthropic requires temperature=1 while extended thinking is enabled.
      body.temperature = 1;
    }
    if (request.tools?.length) {
      body.tools = request.tools.map((tool, index) => {
        const convertedTool: Record<string, unknown> = {
          name: tool.function.name,
          description: tool.function.description,
          input_schema: tool.function.parameters,
        };
        // Cache the tool block alongside the system prompt.
        if (index === request.tools!.length - 1) {
          convertedTool.cache_control = { type: "ephemeral" };
        }
        return convertedTool;
      });
      body.tool_choice = { type: "auto" };
    }
    // Mark the newest user text block as a cache breakpoint.
    for (let index = converted.messages.length - 1; index >= 0; index--) {
      const message = converted.messages[index];
      if (message.role !== "user" || !Array.isArray(message.content)) continue;
      const content = message.content as Array<Record<string, unknown>>;
      for (let block = content.length - 1; block >= 0; block--) {
        if (content[block]?.type === "text") {
          content[block].cache_control = { type: "ephemeral" };
          return body;
        }
      }
    }
    return body;
  }

  async stream(request: AdapterRequest): Promise<StreamResult> {
    const idleMs = this.options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT;
    const idle = idleTimeout(idleMs, request.signal);
    try {
      let response: Response;
      try {
        response = await fetchWithProxy(messagesEndpoint(this.options.baseUrl), {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify(this.body(request, true)),
          signal: idle.signal,
        });
      } catch (error) {
        if (idle.timedOut) {
          throw new ProviderError(`The provider did not respond within ${idleMs}ms.`, {
            code: "timeout",
          });
        }
        throw error;
      }
      idle.reset();
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw providerErrorFromResponse(
          response.status,
          text,
          response.headers.get("retry-after"),
        );
      }
      if (!response.body) throw new ProviderError("Provider returned an empty response body");

      const result: StreamResult = {
        content: "",
        reasoning: "",
        reasoningDetails: [],
        toolCalls: [],
        usage: undefined,
        finishReason: undefined,
      };
      const details: ReasoningDetail[] = [];
      const calls = new Map<number, { call: ToolCall; args: string }>();
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      let buffer = "";

      const handle = (eventName: string | undefined, payload: string) => {
        let json: Record<string, unknown>;
        try {
          const parsed = JSON.parse(payload) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
          json = parsed as Record<string, unknown>;
        } catch {
          return;
        }
        const type = eventName ?? (typeof json.type === "string" ? json.type : "");

        if (type === "error") {
          const error = json.error as { message?: string; type?: string } | undefined;
          throw new ProviderError(error?.message ?? "Anthropic returned an error", {
            code: error?.type,
          });
        }
        if (type === "message_start") {
          const message = json.message as
            | { usage?: Record<string, number>; content?: AnthropicBlock[] }
            | undefined;
          const usage = message?.usage;
          if (usage) {
            const cacheRead = usage.cache_read_input_tokens ?? 0;
            const cacheWrite = usage.cache_creation_input_tokens ?? 0;
            const prompt = (usage.input_tokens ?? 0) + cacheRead + cacheWrite;
            result.usage = {
              input_tokens: usage.input_tokens,
              output_tokens: usage.output_tokens,
              prompt_tokens: prompt,
              completion_tokens: usage.output_tokens,
              total_tokens: prompt + (usage.output_tokens ?? 0),
              cache_creation_input_tokens: usage.cache_creation_input_tokens,
              cache_read_input_tokens: usage.cache_read_input_tokens,
              prompt_tokens_details: {
                cached_tokens: usage.cache_read_input_tokens,
              },
            };
          }
          return;
        }
        if (type === "content_block_start") {
          const index = typeof json.index === "number" ? json.index : 0;
          const block = json.content_block as AnthropicBlock | undefined;
          if (!block) return;
          if (block.type === "tool_use") {
            calls.set(index, {
              call: {
                id: block.id ?? `tool_${index}`,
                type: "function",
                function: { name: block.name ?? "", arguments: "" },
              },
              args: "",
            });
          } else if (block.type === "thinking") {
            details.push({
              provider: "anthropic",
              text: block.thinking ?? "",
              signature: block.signature,
            });
          }
          return;
        }
        if (type === "content_block_delta") {
          const index = typeof json.index === "number" ? json.index : 0;
          const delta = json.delta as
            | { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string }
            | undefined;
          if (!delta) return;
          if (delta.type === "text_delta" && delta.text) {
            result.content += delta.text;
            request.onText?.(delta.text);
          } else if (delta.type === "thinking_delta" && delta.thinking) {
            result.reasoning += delta.thinking;
            request.onReasoning?.(delta.thinking);
            const existing = details[details.length - 1];
            if (existing && existing.provider === "anthropic" && existing.signature === undefined) {
              existing.text = `${existing.text ?? ""}${delta.thinking}`;
            } else {
              details.push({ provider: "anthropic", text: delta.thinking });
            }
          } else if (delta.type === "signature_delta" && delta.signature) {
            const existing = details[details.length - 1];
            if (existing && existing.provider === "anthropic") {
              existing.signature = `${existing.signature ?? ""}${delta.signature}`;
            }
          } else if (delta.type === "input_json_delta" && delta.partial_json) {
            const call = calls.get(index);
            if (call) call.args += delta.partial_json;
          }
          return;
        }
        if (type === "content_block_stop") {
          const index = typeof json.index === "number" ? json.index : 0;
          const call = calls.get(index);
          if (call) {
            call.call.function.arguments = call.args || "{}";
            result.toolCalls.push(call.call);
          }
          return;
        }
        if (type === "message_delta") {
          const delta = json.delta as { stop_reason?: string } | undefined;
          if (delta?.stop_reason) result.finishReason = delta.stop_reason;
          const usage = json.usage as Record<string, number> | undefined;
          if (usage && result.usage) {
            result.usage.output_tokens = usage.output_tokens ?? result.usage.output_tokens;
            result.usage.completion_tokens = usage.output_tokens ?? result.usage.completion_tokens;
          }
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          idle.reset();
          buffer += decoder.decode(value, { stream: true });
          const parsed = splitSseEvents(buffer);
          buffer = parsed.rest;
          for (const block of parsed.events) {
            const payload = sseData(block);
            if (payload !== undefined) handle(sseEventName(block), payload);
          }
        }
        buffer += decoder.decode();
        const payload = sseData(buffer);
        if (payload !== undefined) handle(sseEventName(buffer), payload);
      } finally {
        reader.releaseLock();
      }

      if (details.length > 0) result.reasoningDetails = details;
      return result;
    } finally {
      idle.cleanup();
    }
  }

  async complete(
    messages: ChatMessage[],
    options: { signal?: AbortSignal; maxTokens?: number; model?: string } = {},
  ): Promise<string> {
    const body = this.body({ messages, model: options.model }, false);
    body.max_tokens = options.maxTokens ?? this.options.maxTokens;
    body.stream = false;
    let response: Response;
    try {
      response = await fetchWithProxy(messagesEndpoint(this.options.baseUrl), {
        method: "POST",
        headers: this.headers("application/json"),
        body: JSON.stringify(body),
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(5 * 60_000)])
          : AbortSignal.timeout(5 * 60_000),
      });
    } catch (error) {
      throw new ProviderError(
        `Could not reach ${this.options.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw providerErrorFromResponse(response.status, text, response.headers.get("retry-after"));
    }
    const json = (await response.json()) as { content?: AnthropicBlock[] };
    return (json.content ?? [])
      .filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join("");
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    let response: Response;
    try {
      response = await fetchWithProxy(endpoint(this.options.baseUrl, "models"), {
        headers: this.headers("application/json"),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
          : AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new ProviderError(
        `Could not reach ${this.options.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw providerErrorFromResponse(response.status, text, response.headers.get("retry-after"));
    }
    const payload = (await response.json()) as {
      data?: Array<Record<string, unknown>>;
    };
    return parseModelsPayload(
      {
        data: (payload.data ?? []).map((model) => ({
          ...model,
          name: model.display_name ?? model.name,
        })),
      },
      { provider: "anthropic", source: "network", fetchedAt: Date.now() },
    );
  }
}

export function createAnthropicAdapter(options: AdapterOptions): ProviderAdapter {
  return new AnthropicAdapter(options);
}
