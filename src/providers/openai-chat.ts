import { isOpenRouter } from "../config.ts";
import type { Config } from "../config.ts";
import { ProviderError, isAbortError, providerErrorFromResponse } from "../errors.ts";
import {
  isRunaiBaseUrl,
  runaiContextSize,
  runaiMaxTokens,
} from "../models/local.ts";
import { parseModelsPayload } from "../models/parse.ts";
import type { ModelInfo } from "../models/types.ts";
import type { ChatMessage, ReasoningDetail, StreamResult, ToolCall, Usage } from "../types.ts";
import {
  DEFAULT_IDLE_TIMEOUT,
  idleTimeout,
  sseData,
  splitSseEvents,
} from "./http.ts";
import { endpoint } from "./types.ts";
import type { AdapterOptions, AdapterRequest, ProviderAdapter } from "./types.ts";
import { fetchWithProxy } from "../proxy.ts";

interface WireMessage {
  role: string;
  content: unknown;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  reasoning_content?: string;
  reasoning_details?: Array<Record<string, unknown>>;
}

function imageContent(message: ChatMessage): unknown {
  if (!message.images?.length) return message.content ?? "";
  const parts: Array<Record<string, unknown>> = [];
  if (message.content) parts.push({ type: "text", text: message.content });
  for (const image of message.images) {
    parts.push({
      type: "image_url",
      image_url: { url: `data:${image.mimeType};base64,${image.data}` },
    });
  }
  return parts;
}

export function toWireMessages(
  messages: ChatMessage[],
  options: { roundTripReasoning?: boolean } = {},
): WireMessage[] {
  return messages.map((message) => {
    const base: WireMessage = {
      role: message.role,
      content: imageContent(message),
    };
    if (message.role === "assistant" && message.tool_calls?.length) {
      base.tool_calls = message.tool_calls;
    }
    if (message.role === "tool" && message.tool_call_id) {
      base.tool_call_id = message.tool_call_id;
    }
    if (
      message.role === "assistant" &&
      options.roundTripReasoning !== false &&
      (message.reasoning?.length ?? 0) > 0
    ) {
      base.reasoning_content = message.reasoning;
    }
    if (
      message.role === "assistant" &&
      options.roundTripReasoning !== false &&
      message.reasoningDetails?.length
    ) {
      base.reasoning_details = message.reasoningDetails.map((detail) => ({
        ...(detail.raw ?? {}),
        type: (detail.raw?.type as string | undefined) ?? "reasoning.text",
        text: detail.text,
        signature: detail.signature,
        id: detail.id,
        data: detail.encryptedContent,
        summary: detail.summary,
      }));
    }
    return base;
  });
}

/**
 * runai accepts only system/user/assistant text messages ending with a user
 * message. Rewrite tool-result turns and native tool calls into the text
 * protocol justcode's tool-repair layer understands.
 */
export function toRunaiWireMessages(
  messages: ChatMessage[],
): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  const out: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];
  const pushUser = (content: string) => {
    const last = out[out.length - 1];
    if (last?.role === "user") {
      last.content = `${last.content}\n\n${content}`;
    } else {
      out.push({ role: "user", content });
    }
  };
  for (const message of messages) {
    if (message.role === "tool") {
      const label = message.tool_call_id ? ` (${message.tool_call_id})` : "";
      pushUser(`Tool result${label}:\n${message.content ?? ""}`);
      continue;
    }
    if (message.role === "assistant") {
      let content = typeof message.content === "string" ? message.content : "";
      if (message.tool_calls?.length && !content.includes("<tool_call>")) {
        const blocks = message.tool_calls.map((call) => {
          let args: unknown = call.function.arguments;
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            // Keep malformed arguments as text so the model can see and fix them.
          }
          return `<tool_call>${JSON.stringify({
            name: call.function.name,
            arguments: args,
          })}</tool_call>`;
        });
        content = [content, ...blocks].filter(Boolean).join("\n");
      }
      out.push({ role: "assistant", content });
      continue;
    }
    if (message.role === "system") {
      out.push({
        role: "system",
        content: typeof message.content === "string" ? message.content : "",
      });
      continue;
    }
    if (message.role === "user") {
      pushUser(typeof message.content === "string" ? message.content : "");
      continue;
    }
    pushUser(String(message.content ?? ""));
  }
  if (out.length === 0 || out[out.length - 1]?.role !== "user") {
    pushUser("Continue.");
  }
  return out;
}

/**
 * runai runs a fixed-size llama.cpp context. Clamp max_tokens against a
 * conservative prompt-size estimate so large prompts still leave room to answer.
 */
export function runaiOutputBudget(
  messages: Array<{ content?: unknown }>,
  requested: number,
  options: { contextSize?: number; maxTokens?: number } = {},
): number {
  const context = options.contextSize ?? runaiContextSize();
  const modelMax = options.maxTokens ?? runaiMaxTokens();
  const chars = messages.reduce(
    (total, message) =>
      total + (typeof message.content === "string" ? message.content.length : 0),
    0,
  );
  const promptTokens = Math.ceil(chars / 3);
  const room = context - promptTokens - 128;
  return Math.max(1, Math.min(Math.floor(requested), context, modelMax, room));
}

function runaiFetchFailure(model: string, error: unknown): ProviderError {
  const detail = error instanceof Error ? error.message : String(error);
  return new ProviderError(
    `Local runai model "${model}" closed the connection before producing output (${detail}). ` +
      "runai stops requests that produce no output for 120s; the model may be too large for this machine, " +
      "or the prompt/output budget is too large. Try a smaller model or a lower RUNAI_MAX_TOKENS.",
    { code: "local-no-output" },
  );
}

export class OpenAIChatAdapter implements ProviderAdapter {
  kind = "openai-chat" as const;
  private options: AdapterOptions;

  constructor(options: AdapterOptions) {
    this.options = options;
  }

  private supportsCacheControl(): boolean {
    if (!isOpenRouter(this.options.baseUrl)) return false;
    const model = this.options.model.toLowerCase();
    return (
      model.includes("anthropic") ||
      model.includes("claude") ||
      model.includes("gemini") ||
      model.includes("google")
    );
  }

  private body(request: AdapterRequest, stream: boolean): Record<string, unknown> {
    const runai = isRunaiBaseUrl(this.options.baseUrl);
    const messages = runai
      ? (toRunaiWireMessages(request.messages) as unknown as WireMessage[])
      : toWireMessages(request.messages, {
          roundTripReasoning: this.options.roundTripReasoning,
        });
    const body: Record<string, unknown> = {
      model: request.model ?? this.options.model,
      messages,
      stream,
      max_tokens: runai
        ? runaiOutputBudget(messages, this.options.maxTokens)
        : this.options.maxTokens,
      temperature: this.options.temperature,
    };
    if (stream && !runai) body.stream_options = { include_usage: true };
    if (!runai && request.tools?.length) {
      body.tools = request.tools;
      body.tool_choice = "auto";
    }
    if (this.options.reasoningEffort) {
      body.reasoning_effort = this.options.reasoningEffort;
    }
    if (isOpenRouter(this.options.baseUrl)) {
      if (this.options.sessionId) body.session_id = this.options.sessionId;
      if (this.supportsCacheControl() && messages.length > 0) {
        let newestUser = -1;
        for (let index = messages.length - 1; index >= 0; index--) {
          if (messages[index].role === "user" && messages[index].content) {
            newestUser = index;
            break;
          }
        }
        body.messages = messages.map((message, index) => {
          const markable =
            (index === 0 && message.role === "system") || index === newestUser;
          if (!markable || !message.content) return message;
          return {
            ...message,
            content: [
              {
                type: "text",
                text: message.content,
                cache_control: { type: "ephemeral" },
              },
            ],
          };
        });
      }
    }
    return body;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "User-Agent": "justcode/0.1.0",
    };
    if (isOpenRouter(this.options.baseUrl)) headers["X-Title"] = "justcode";
    const key = this.options.apiKey?.trim();
    if (key) headers.Authorization = `Bearer ${key}`;
    return headers;
  }

  async stream(request: AdapterRequest): Promise<StreamResult> {
    const idleMs = this.options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT;
    const idle = idleTimeout(idleMs, request.signal);
    try {
      let response: Response;
      try {
        response = await fetchWithProxy(endpoint(this.options.baseUrl, "chat/completions"), {
          method: "POST",
          headers: this.headers(),
          body: JSON.stringify(this.body(request, true)),
          signal: idle.signal,
        });
      } catch (error) {
        if (idle.timedOut) {
          throw new ProviderError(
            `The provider did not respond within ${idleMs}ms.`,
            { code: "timeout" },
          );
        }
        if (isAbortError(error)) throw error;
        if (isRunaiBaseUrl(this.options.baseUrl) && !(error instanceof ProviderError)) {
          throw runaiFetchFailure(request.model ?? this.options.model, error);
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
      const calls: ToolCall[] = [];
      const activeByIndex = new Map<number, ToolCall>();
      const details: ReasoningDetail[] = [];
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      let buffer = "";

      const handleEvent = (payload: string) => {
        if (payload === "[DONE]") return;
        let json: unknown;
        try {
          json = JSON.parse(payload);
        } catch {
          return;
        }
        const chunk = json as {
          choices?: Array<{
            delta?: {
              content?: string | Array<{ type?: string; text?: string }>;
              reasoning_content?: string;
              reasoning?: string;
              reasoning_details?: Array<Record<string, unknown>>;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                type?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
            finish_reason?: string | null;
          }>;
          usage?: Usage;
          error?: { message?: string; type?: string };
        };
        if (chunk.error) {
          throw new ProviderError(chunk.error.message ?? "Provider returned an error", {
            code: chunk.error.type,
          });
        }
        if (chunk.usage) result.usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (!choice) return;
        if (choice.finish_reason) result.finishReason = choice.finish_reason;
        const delta = choice.delta;
        if (!delta) return;

        const content = delta.content;
        if (typeof content === "string" && content.length > 0) {
          result.content += content;
          request.onText?.(content);
        } else if (Array.isArray(content)) {
          for (const part of content) {
            if (typeof part.text === "string" && part.text.length > 0) {
              result.content += part.text;
              request.onText?.(part.text);
            }
          }
        }
        const reasoning = delta.reasoning_content ?? delta.reasoning;
        if (typeof reasoning === "string" && reasoning.length > 0) {
          result.reasoning += reasoning;
          request.onReasoning?.(reasoning);
        }
        if (Array.isArray(delta.reasoning_details)) {
          for (const raw of delta.reasoning_details) {
            details.push({
              provider: "openai-chat",
              text: typeof raw.text === "string" ? raw.text : undefined,
              signature: typeof raw.signature === "string" ? raw.signature : undefined,
              id: typeof raw.id === "string" ? raw.id : undefined,
              encryptedContent:
                typeof raw.data === "string"
                  ? raw.data
                  : typeof raw.encrypted_content === "string"
                    ? raw.encrypted_content
                    : undefined,
              summary: typeof raw.summary === "string" ? raw.summary : undefined,
              raw,
            });
          }
        }

        if (delta.tool_calls) {
          for (const fragment of delta.tool_calls) {
            const index = fragment.index ?? 0;
            let call = activeByIndex.get(index);
            if (call && fragment.id && call.id !== fragment.id && call.function.arguments.length > 0) {
              call = undefined;
            }
            if (!call) {
              call = {
                id: fragment.id ?? `call_${index}_${Math.random().toString(36).slice(2, 10)}`,
                type: "function",
                function: { name: "", arguments: "" },
              };
              activeByIndex.set(index, call);
              calls.push(call);
            }
            if (fragment.id) call.id = fragment.id;
            if (fragment.function?.name) call.function.name = fragment.function.name;
            if (fragment.function?.arguments) {
              call.function.arguments += fragment.function.arguments;
            }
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
            if (payload !== undefined) handleEvent(payload);
          }
        }
        buffer += decoder.decode();
        const payload = sseData(buffer);
        if (payload !== undefined) handleEvent(payload);
      } catch (error) {
        if (isAbortError(error)) throw error;
        if (idle.timedOut) {
          throw new ProviderError(
            `The provider stream was idle for ${idleMs}ms.`,
            { code: "timeout" },
          );
        }
        if (isRunaiBaseUrl(this.options.baseUrl) && !(error instanceof ProviderError)) {
          throw runaiFetchFailure(request.model ?? this.options.model, error);
        }
        throw error;
      } finally {
        reader.releaseLock();
      }

      result.toolCalls = calls.filter((call) => call.function.name.length > 0);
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
    const requested = options.maxTokens ?? this.options.maxTokens;
    body.max_tokens = isRunaiBaseUrl(this.options.baseUrl)
      ? runaiOutputBudget(
          toRunaiWireMessages(messages),
          requested,
        )
      : requested;
    body.stream = false;

    let response: Response;
    try {
      response = await fetchWithProxy(endpoint(this.options.baseUrl, "chat/completions"), {
        method: "POST",
        headers: { ...this.headers(), Accept: "application/json" },
        body: JSON.stringify(body),
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(5 * 60_000)])
          : AbortSignal.timeout(5 * 60_000),
      });
    } catch (error) {
      if (isRunaiBaseUrl(this.options.baseUrl) && !isAbortError(error)) {
        throw runaiFetchFailure(options.model ?? this.options.model, error);
      }
      throw new ProviderError(
        `Could not reach ${this.options.baseUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw providerErrorFromResponse(response.status, text, response.headers.get("retry-after"));
    }
    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    return json.choices?.[0]?.message?.content ?? "";
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "justcode/0.1.0",
    };
    if (isOpenRouter(this.options.baseUrl)) headers["X-Title"] = "justcode";
    const key = this.options.apiKey?.trim();
    if (key) headers.Authorization = `Bearer ${key}`;
    let response: Response;
    try {
      response = await fetchWithProxy(endpoint(this.options.baseUrl, "models"), {
        headers,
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
      provider: "openai-chat",
      source: "network",
      fetchedAt: Date.now(),
    });
  }
}

export function createOpenAIChatAdapter(options: AdapterOptions): ProviderAdapter {
  return new OpenAIChatAdapter(options);
}

export type { Config };
