import type { Pricing, ProviderKind } from "../config.ts";
import type { ModelInfo } from "./types.ts";

function finite(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  const parsed = finite(value);
  return parsed === undefined ? undefined : Math.floor(parsed);
}

/** OpenRouter reports per-token prices; generic endpoints report per-million. */
export function parsePricing(raw: unknown): Pricing | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const pricing = raw as Record<string, unknown>;
  const prompt = finite(pricing.prompt);
  const completion = finite(pricing.completion);
  const cacheRead = finite(pricing.input_cache_read ?? pricing.prompt_cache_hit ?? pricing.cache_read);
  const cacheWrite = finite(
    pricing.input_cache_write ?? pricing.prompt_cache_write ?? pricing.cache_write,
  );

  if (prompt !== undefined || completion !== undefined) {
    const result: Pricing = {
      input: (prompt ?? 0) * 1_000_000,
      output: (completion ?? 0) * 1_000_000,
    };
    if (cacheRead !== undefined) result.cacheRead = cacheRead * 1_000_000;
    if (cacheWrite !== undefined) result.cacheWrite = cacheWrite * 1_000_000;
    return result;
  }

  const input = finite(pricing.input);
  const output = finite(pricing.output);
  if (input !== undefined || output !== undefined) {
    const result: Pricing = { input: input ?? 0, output: output ?? 0 };
    const genericCacheRead = finite(pricing.cacheRead ?? pricing.cache_read);
    const genericCacheWrite = finite(pricing.cacheWrite ?? pricing.cache_write);
    if (genericCacheRead !== undefined) result.cacheRead = genericCacheRead;
    if (genericCacheWrite !== undefined) result.cacheWrite = genericCacheWrite;
    return result;
  }
  return undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function inferCapabilities(
  id: string,
  supported: string[],
  modalities: string[],
  model: Record<string, unknown>,
): ModelInfo["capabilities"] {
  const lower = id.toLowerCase();
  const has = (name: string): boolean =>
    supported.some((item) => item.toLowerCase() === name.toLowerCase());
  const declared = model.capabilities;
  const explicit =
    declared && typeof declared === "object" && !Array.isArray(declared)
      ? (declared as Record<string, unknown>)
      : undefined;

  const tools =
    explicit?.tools === true ||
    has("tools") ||
    has("tool_choice") ||
    has("function_calling") ||
    /claude|gpt-4|gpt-5|gemini|deepseek|qwen|llama-3\.[13]|mistral-large/.test(lower);
  const reasoning =
    explicit?.reasoning === true ||
    has("reasoning") ||
    has("include_reasoning") ||
    /o[134](-|$)|reason|thinking|deepseek-r1|gemini-2\.5|claude-3\.7|claude-4/.test(lower);
  const vision =
    explicit?.vision === true ||
    modalities.includes("image") ||
    /gpt-4o|gpt-4\.1|gpt-5|claude-(3|4)|gemini|llava|qwen.*vl|pixtral|vision/.test(lower);
  const cache =
    explicit?.cache === true ||
    /claude|gemini|anthropic|google/.test(lower) ||
    model.pricing !== undefined ||
    model.cache !== undefined;
  const streaming = explicit?.streaming !== false;
  const structured =
    explicit?.structuredOutput === true ||
    explicit?.structured_output === true ||
    has("structured_outputs") ||
    has("response_format");

  return {
    tools,
    reasoning,
    vision,
    cache,
    streaming,
    "structured-output": structured,
  };
}

export function parseModel(
  raw: Record<string, unknown>,
  options: { provider?: ProviderKind; source?: ModelInfo["source"]; fetchedAt?: number } = {},
): ModelInfo | undefined {
  const id = typeof raw.id === "string" ? raw.id : typeof raw.name === "string" ? raw.name : undefined;
  if (!id) return undefined;

  const limit =
    raw.limit && typeof raw.limit === "object" && !Array.isArray(raw.limit)
      ? (raw.limit as Record<string, unknown>)
      : undefined;
  const topProvider =
    raw.top_provider && typeof raw.top_provider === "object" && !Array.isArray(raw.top_provider)
      ? (raw.top_provider as Record<string, unknown>)
      : undefined;
  const architecture =
    raw.architecture && typeof raw.architecture === "object" && !Array.isArray(raw.architecture)
      ? (raw.architecture as Record<string, unknown>)
      : undefined;

  const context = nonNegativeInteger(
    raw.context_length ??
      raw.context_window ??
      raw.context ??
      raw.max_context_length ??
      limit?.context,
  );
  const maxOutput = nonNegativeInteger(
    raw.max_output_tokens ??
      raw.max_completion_tokens ??
      raw.max_tokens ??
      topProvider?.max_completion_tokens ??
      limit?.output,
  );
  const supported = stringList(
    raw.supported_parameters ?? raw.supportedParameters ?? raw.capabilities_list,
  );
  const modalities = stringList(architecture?.input_modalities ?? raw.input_modalities);

  return {
    id,
    name: typeof raw.name === "string" ? raw.name : undefined,
    contextWindow: context,
    context,
    maxOutputTokens: maxOutput,
    pricing: parsePricing(raw.pricing),
    capabilities: inferCapabilities(id, supported, modalities, raw),
    provider: options.provider,
    source: options.source,
    fetchedAt: options.fetchedAt,
  };
}

export function parseModelsPayload(
  payload: unknown,
  options: { provider?: ProviderKind; source?: ModelInfo["source"]; fetchedAt?: number } = {},
): ModelInfo[] {
  const list = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data)
      : [];
  const models: ModelInfo[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const parsed = parseModel(raw as Record<string, unknown>, options);
    if (parsed) models.push(parsed);
  }
  return models;
}
