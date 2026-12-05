import { ProviderError, providerErrorFromResponse } from "../errors.ts";
import { parseModelsPayload } from "../models/parse.ts";
import type { ModelInfo } from "../models/types.ts";
import type { ChatMessage, ReasoningDetail, StreamResult, ToolCall, Usage } from "../types.ts";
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

function responsesEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/responses") ? trimmed : `${trimmed}/responses`;
}

function contentParts(message: ChatMessage): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  if (message.content) parts.push({ type: "input_text", text: message.content });
  for (const image of message.images ?? []) {
    parts.push({ type: "input_image", image_url: `data:${image.mimeType};base64,${image.data}` });
  }
  return parts;
}

function serializeInput(
  messages: ChatMessage[],
  roundTripReasoning: boolean,
): { instructions: string; input: Array<Record<string, unknown>> } {
  const system: string[] = [];
  const input: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    if (message.role === "system") {
      if (message.content) system.push(message.content);
      continue;
    }
    if (message.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.tool_call_id ?? "",
        output: message.content ?? "",
      });
      continue;
    }
    if (message.role === "assistant") {
      if (roundTripReasoning) {
        for (const detail of message.reasoningDetails ?? []) {
          if (detail.provider !== "openai-responses") continue;
          input.push({
            type: "reasoning",
            id: detail.id,
            summary: detail.summary ? [{ type: "summary_text", text: detail.summary }] : [],
            encrypted_content: detail.encryptedContent,
          });
        }
      }
      if (message.content) {
        input.push({
          role: "assistant",
          content: [{ type: "output_text", text: message.content }],
        });
      }
      for (const call of message.tool_calls ?? []) {
        input.push({
          type: "function_call",
          call_id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        });
      }
      continue;
    }
    const parts = contentParts(message);
    input.push({ role: "user", content: parts.length > 0 ? parts : "" });
  }
  return { instructions: system.join("\n\n"), input };
}

function usageFrom(raw: Record<string, unknown> | undefined): Usage | undefined {
  if (!raw) return undefined;
  const inputDetails = raw.input_tokens_details as Record<string, unknown> | undefined;
  const outputDetails = raw.output_tokens_details as Record<string, unknown> | undefined;
  const input = typeof raw.input_tokens === "number" ? raw.input_tokens : undefined;
  const output = typeof raw.output_tokens === "number" ? raw.output_tokens : undefined;
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens:
      typeof raw.total_tokens === "number"
        ? raw.total_tokens
        : input !== undefined && output !== undefined
          ? input + output
          : undefined,
    input_tokens: input,
    output_tokens: output,
    prompt_tokens_details: {
      cached_tokens:
        typeof inputDetails?.cached_tokens === "number" ? inputDetails.cached_tokens : undefined,
    },
  };
}

export class OpenAIResponsesAdapter implements ProviderAdapter {
  kind = "openai-responses" as const;
  private options: AdapterOptions;

  constructor(options: AdapterOptions) {
    this.options = options;
  }

  private headers(accept = "text/event-stream"): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: accept,
      "User-Agent": "justcode/0.1.0",
    };
    const key = this.options.apiKey?.trim();
    if (key) headers.Authorization = `Bearer ${key}`;
    return headers;
  }

  private body(request: AdapterRequest, stream: boolean): Record<string, unknown> {
    const { instructions, input } = serializeInput(
      request.messages,
      this.options.roundTripReasoning !== false,
    );
    const body: Record<string, unknown> = {
      model: request.model ?? this.options.model,
      input,
      max_output_tokens: this.options.maxTokens,
      temperature: this.options.temperature,
      stream,
      // Responses are stateless; encrypted reasoning lets us replay it locally.
      store: false,
    };
    if (this.options.roundTripReasoning !== false) {
      body.include = ["reasoning.encrypted_content"];
    }
    if (this.options.sessionId) body.prompt_cache_key = this.options.sessionId;
    if (instructions) body.instructions = instructions;
    if (request.tools?.length) {
      body.tools = request.tools.map((tool) => ({
        type: "function",
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
      }));
      body.tool_choice = "auto";
    }
    if (this.options.reasoningEffort) {
      body.reasoning = { effort: this.options.reasoningEffort };
    }
    return body;
  }

  async stream(request: AdapterRequest): Promise<StreamResult> {
    const idleMs = this.options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT;
    const idle = idleTimeout(idleMs, request.signal);
    try {
      let response: Response;
      try {
        response = await fetchWithProxy(responsesEndpoint(this.options.baseUrl), {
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
      const calls = new Map<string, { call: ToolCall; args: string }>();
      const byIndex = new Map<number, string>();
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
        if (type === "error" || type === "response.failed") {
          const error = json.error as { message?: string; code?: string } | undefined;
          throw new ProviderError(error?.message ?? "OpenAI Responses returned an error", {
            code: error?.code,
          });
        }
        if (type === "response.output_text.delta") {
          const delta = typeof json.delta === "string" ? json.delta : "";
          if (delta) {
            result.content += delta;
            request.onText?.(delta);
          }
          return;
        }
        if (
          type === "response.reasoning_summary_text.delta" ||
          type === "response.reasoning_text.delta"
        ) {
          const delta = typeof json.delta === "string" ? json.delta : "";
          if (delta) {
            result.reasoning += delta;
            request.onReasoning?.(delta);
          }
          return;
        }
        if (type === "response.output_item.added") {
          const index = typeof json.output_index === "number" ? json.output_index : 0;
          const item = json.item as Record<string, unknown> | undefined;
          if (!item) return;
          if (item.type === "function_call") {
            const id = typeof item.call_id === "string" ? item.call_id : `call_${index}`;
            const call: ToolCall = {
              id,
              type: "function",
              function: {
                name: typeof item.name === "string" ? item.name : "",
                arguments: "",
              },
            };
            calls.set(id, { call, args: "" });
            byIndex.set(index, id);
          }
          return;
        }
        if (type === "response.function_call_arguments.delta") {
          const index = typeof json.output_index === "number" ? json.output_index : 0;
          const id = byIndex.get(index);
          const call = id ? calls.get(id) : undefined;
          if (call && typeof json.delta === "string") call.args += json.delta;
          return;
        }
        if (type === "response.output_item.done") {
          const index = typeof json.output_index === "number" ? json.output_index : 0;
          const item = json.item as Record<string, unknown> | undefined;
          if (!item) return;
          if (item.type === "function_call") {
            const id =
              typeof item.call_id === "string"
                ? item.call_id
                : byIndex.get(index) ?? `call_${index}`;
            let call = calls.get(id);
            if (!call) {
              call = {
                call: {
                  id,
                  type: "function",
                  function: { name: typeof item.name === "string" ? item.name : "", arguments: "" },
                },
                args: "",
              };
              calls.set(id, call);
            }
            call.call.function.arguments =
              typeof item.arguments === "string" && item.arguments.length > 0
                ? item.arguments
                : call.args || "{}";
            return;
          }
          if (item.type === "reasoning") {
            const summary = Array.isArray(item.summary)
              ? item.summary
                  .map((part) =>
                    part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
                      ? (part as { text: string }).text
                      : "",
                  )
                  .join("\n")
              : "";
            details.push({
              provider: "openai-responses",
              id: typeof item.id === "string" ? item.id : undefined,
              encryptedContent:
                typeof item.encrypted_content === "string" ? item.encrypted_content : undefined,
              summary,
              text: summary || undefined,
              raw: item,
            });
          }
          return;
        }
        if (type === "response.completed") {
          const completed = json.response as Record<string, unknown> | undefined;
          if (completed) {
            result.usage = usageFrom(completed.usage as Record<string, unknown> | undefined);
            const output = Array.isArray(completed.output) ? completed.output : [];
            for (const item of output) {
              if (!item || typeof item !== "object") continue;
              const value = item as Record<string, unknown>;
              if (value.type === "function_call") {
                const id = typeof value.call_id === "string" ? value.call_id : undefined;
                if (!id) continue;
                let call = calls.get(id);
                if (!call) {
                  call = {
                    call: {
                      id,
                      type: "function",
                      function: {
                        name: typeof value.name === "string" ? value.name : "",
                        arguments: "",
                      },
                    },
                    args: "",
                  };
                  calls.set(id, call);
                }
                if (typeof value.arguments === "string") {
                  call.call.function.arguments = value.arguments;
                }
              }
            }
          }
          return;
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

      result.toolCalls = [...calls.values()].map((entry) => ({
        ...entry.call,
        function: {
          ...entry.call.function,
          arguments: entry.call.function.arguments || entry.args || "{}",
        },
      }));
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
    body.max_output_tokens = options.maxTokens ?? this.options.maxTokens;
    body.stream = false;
    let response: Response;
    try {
      response = await fetchWithProxy(responsesEndpoint(this.options.baseUrl), {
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
    const json = (await response.json()) as { output?: Array<Record<string, unknown>> };
    return (json.output ?? [])
      .map((item) => {
        if (!item || typeof item !== "object") return "";
        if (item.type === "message" && Array.isArray(item.content)) {
          return item.content
            .map((part) =>
              part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
                ? (part as { text: string }).text
                : "",
            )
            .join("");
        }
        return "";
      })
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
    return parseModelsPayload(await response.json(), {
      provider: "openai-responses",
      source: "network",
      fetchedAt: Date.now(),
    });
  }
}

export function createOpenAIResponsesAdapter(options: AdapterOptions): ProviderAdapter {
  return new OpenAIResponsesAdapter(options);
}
