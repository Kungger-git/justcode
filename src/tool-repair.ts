import type { ToolRepairConfig } from "./config.ts";
import { validateToolArguments } from "./schema.ts";
import type { Tool } from "./tools/types.ts";
import type { StreamResult, ToolCall } from "./types.ts";

export interface ToolRepairResult {
  calls: ToolCall[];
  content: string;
  issues: string[];
  repaired: boolean;
}

interface Candidate {
  name: string;
  arguments: unknown;
  raw: string;
}

function normalizeJsonText(text: string): string {
  let value = text.trim();
  if (value.startsWith("\uFEFF")) value = value.slice(1);
  value = value
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/,\s*([}\]])/g, "$1");
  return value;
}

function parseJsonValue(text: string): unknown {
  const candidates = [text];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) candidates.push(fenced[1]);
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  const firstArray = text.indexOf("[");
  const lastArray = text.lastIndexOf("]");
  if (firstArray !== -1 && lastArray > firstArray) candidates.push(text.slice(firstArray, lastArray + 1));

  for (const candidate of candidates) {
    try {
      return JSON.parse(normalizeJsonText(candidate));
    } catch {
      // Try the next shape.
    }
  }
  throw new Error("not valid JSON");
}

export function normalizeArguments(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null || raw === "") return {};
  let value: unknown = raw;
  if (typeof value === "string") {
    const text = value.trim();
    if (text.length === 0) return {};
    try {
      value = parseJsonValue(text);
    } catch {
      throw new Error("arguments are not valid JSON");
    }
  }
  // Some models double-encode the arguments object.
  if (typeof value === "string") {
    try {
      value = parseJsonValue(value);
    } catch {
      throw new Error("arguments are a JSON string instead of a JSON object");
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("arguments must be a JSON object");
  }
  return value as Record<string, unknown>;
}

function candidateFromObject(value: unknown, raw: string): Candidate[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    return value.flatMap((entry) => candidateFromObject(entry, raw));
  }
  const object = value as Record<string, unknown>;
  const results: Candidate[] = [];
  for (const key of ["tool_calls", "calls", "toolCalls"]) {
    if (Array.isArray(object[key])) {
      results.push(...candidateFromObject(object[key], raw));
    }
  }
  if (object.function && typeof object.function === "object" && !Array.isArray(object.function)) {
    const fn = object.function as Record<string, unknown>;
    if (typeof fn.name === "string") {
      results.push({ name: fn.name, arguments: fn.arguments ?? fn.input ?? {}, raw });
    }
  }
  if (typeof object.name === "string") {
    if ("arguments" in object || "input" in object || "parameters" in object) {
      results.push({
        name: object.name,
        arguments: object.arguments ?? object.input ?? object.parameters ?? {},
        raw,
      });
    } else {
      const rest = { ...object };
      delete rest.name;
      results.push({ name: object.name, arguments: rest, raw });
    }
  } else if (typeof object.tool === "string") {
    results.push({
      name: object.tool,
      arguments: object.arguments ?? object.input ?? {},
      raw,
    });
  }
  return results;
}

/** Scan balanced JSON objects embedded in prose. */
function embeddedObjects(text: string): Array<{ value: unknown; raw: string }> {
  const found: Array<{ value: unknown; raw: string }> = [];
  for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') inString = true;
      else if (character === "{") depth++;
      else if (character === "}") {
        depth--;
        if (depth === 0) {
          const raw = text.slice(start, index + 1);
          try {
            found.push({ value: JSON.parse(normalizeJsonText(raw)), raw });
          } catch {
            // Not JSON; keep scanning.
          }
          start = index;
          break;
        }
      }
    }
  }
  return found;
}

function parseCandidates(content: string): Candidate[] {
  const candidates: Candidate[] = [];
  const push = (name: string, args: unknown, raw: string) => {
    if (name.trim()) candidates.push({ name: name.trim(), arguments: args, raw });
  };

  for (const match of content.matchAll(/<tool_call>([\s\S]*?)<\/tool_call>/gi)) {
    const raw = match[0];
    try {
      for (const candidate of candidateFromObject(parseJsonValue(match[1]), raw)) {
        push(candidate.name, candidate.arguments, raw);
      }
    } catch {
      // Leave malformed XML for the nudge path.
    }
  }
  for (const match of content.matchAll(/<function=([^>\s]+)>([\s\S]*?)<\/function>/gi)) {
    const raw = match[0];
    try {
      push(match[1], parseJsonValue(match[2]), raw);
    } catch {
      push(match[1], match[2], raw);
    }
  }
  for (const match of content.matchAll(/<function\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/function>/gi)) {
    const raw = match[0];
    try {
      push(match[1], parseJsonValue(match[2]), raw);
    } catch {
      push(match[1], match[2], raw);
    }
  }
  for (const match of content.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    try {
      for (const candidate of candidateFromObject(parseJsonValue(match[1]), match[0])) {
        push(candidate.name, candidate.arguments, match[0]);
      }
    } catch {
      // Ignore non-JSON fences.
    }
  }
  try {
    for (const candidate of candidateFromObject(parseJsonValue(content), content)) {
      push(candidate.name, candidate.arguments, content);
    }
  } catch {
    // Fall through to embedded scanning.
  }
  for (const entry of embeddedObjects(content)) {
    for (const candidate of candidateFromObject(entry.value, entry.raw)) {
      push(candidate.name, candidate.arguments, entry.raw);
    }
  }

  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    let args = "";
    try {
      args = JSON.stringify(candidate.arguments);
    } catch {
      args = String(candidate.arguments);
    }
    const key = `${candidate.name}\0${args}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function callId(index: number): string {
  return `call_repair_${Date.now().toString(36)}_${index}`;
}

function validate(
  name: string,
  args: Record<string, unknown>,
  tools: Tool[],
  enabled: boolean,
): string[] {
  if (!enabled) return [];
  const tool = tools.find((entry) => entry.name === name);
  if (!tool) {
    return [`unknown tool "${name}"`];
  }
  return validateToolArguments(args, tool.parameters);
}

/**
 * Turn text-shaped tool calls into real calls, and repair malformed native
 * arguments. Invalid calls are reported instead of executed.
 */
export function repairToolCalls(
  result: StreamResult,
  tools: Tool[],
  config: ToolRepairConfig,
): ToolRepairResult {
  if (!config.enabled) {
    return {
      calls: result.toolCalls,
      content: result.content,
      issues: [],
      repaired: false,
    };
  }
  const issues: string[] = [];
  let repaired = false;
  const calls: ToolCall[] = [];
  let content = result.content;

  for (const call of result.toolCalls) {
    let args: Record<string, unknown>;
    try {
      args = normalizeArguments(call.function.arguments);
    } catch (error) {
      issues.push(
        `${call.function.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
      calls.push(call);
      continue;
    }
    const normalized = JSON.stringify(args);
    if (normalized !== call.function.arguments.trim()) repaired = true;
    const problems = validate(call.function.name, args, tools, config.validateArguments);
    if (problems.length > 0) {
      issues.push(`${call.function.name}: ${problems.join("; ")}`);
    }
    calls.push({
      ...call,
      function: { name: call.function.name, arguments: normalized },
    });
  }

  if (calls.length === 0 && config.enabled && config.parseTextCalls) {
    const candidates = parseCandidates(result.content);
    let index = 0;
    for (const candidate of candidates) {
      if (!tools.some((tool) => tool.name === candidate.name)) continue;
      let args: Record<string, unknown>;
      try {
        args = normalizeArguments(candidate.arguments);
      } catch (error) {
        issues.push(
          `${candidate.name}: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      const problems = validate(candidate.name, args, tools, config.validateArguments);
      if (problems.length > 0) {
        issues.push(`${candidate.name}: ${problems.join("; ")}`);
        continue;
      }
      calls.push({
        id: callId(index++),
        type: "function",
        function: { name: candidate.name, arguments: JSON.stringify(args) },
      });
      if (candidate.raw) content = content.replace(candidate.raw, "").trim();
      repaired = true;
    }
    if (calls.length > 0 && content.trim().length === 0) content = "";
  }

  return { calls, content, issues, repaired };
}

/** A bounded correction message for malformed or unknown tool calls. */
export function repairNudge(issues: string[], tools: Tool[]): string {
  const available = tools.map((tool) => tool.name).join(", ");
  return [
    "Your previous message looked like a tool call, but it could not be used:",
    ...issues.map((issue) => `- ${issue}`),
    "",
    `Reissue the call using the tool interface with a JSON object of arguments. Available tools: ${available}.`,
    "Do not wrap the call in prose or Markdown unless you are using the text form.",
  ].join("\n");
}
