/**
 * Best-effort vendor/family name for a model id.
 *
 * Model ids are not standardised. The common forms are `vendor/model`,
 * `vendor:model`, and a bare model name. Known model-name prefixes are mapped
 * back to their vendor so `claude-sonnet-4`, `anthropic/claude-sonnet-4`, and
 * `anthropic:claude-sonnet-4` all count as the same family.
 */
const FAMILY_ALIASES: Array<[RegExp, string]> = [
  [/\bclaude\b/, "anthropic"],
  [/\b(?:gpt|chatgpt|davinci|o[1-9])\b/, "openai"],
  [/\b(?:gemini|gemma|palm|bison)\b/, "google"],
  [/\b(?:llama)\b/, "meta"],
  [/\b(?:mistral|mixtral|codestral|pixtral)\b/, "mistral"],
  [/\bdeepseek\b/, "deepseek"],
  [/\bqwen\b/, "qwen"],
  [/\b(?:command|rerank)\b/, "cohere"],
  [/\bgrok\b/, "xai"],
  [/\bphi\b/, "microsoft"],
  [/\bnemotron\b/, "nvidia"],
  [/\bjamba\b/, "ai21"],
  [/\b(?:titan|nova)\b/, "amazon"],
  [/\bkimi\b/, "moonshot"],
  [/\bglm\b/, "zhipu"],
  [/\bernie\b/, "baidu"],
  [/\bdoubao\b/, "bytedance"],
  [/\byi\b/, "01-ai"],
  [/\bsonar\b/, "perplexity"],
];

export function modelFamily(model: string): string {
  const value = model.trim().toLowerCase();
  if (value.length === 0) return "";
  for (const [pattern, family] of FAMILY_ALIASES) {
    if (pattern.test(value)) return family;
  }
  const slash = value.indexOf("/");
  if (slash > 0) return value.slice(0, slash);
  const colon = value.indexOf(":");
  if (colon > 0) return value.slice(0, colon);
  const dash = value.indexOf("-");
  return dash > 0 ? value.slice(0, dash) : value;
}

export function sameModelFamily(a: string, b: string): boolean {
  const left = modelFamily(a);
  const right = modelFamily(b);
  return left.length > 0 && left === right;
}

export function differentModelFamily(a: string, b: string): boolean {
  if (modelFamily(a).length === 0 || modelFamily(b).length === 0) return false;
  return !sameModelFamily(a, b);
}
