import type { Tool } from "./types.ts";
import { stringArg } from "./types.ts";

export interface AskUserOption {
  label: string;
  description?: string;
  value?: string;
}

export interface AskUserRequest {
  question: string;
  options: AskUserOption[];
  /** Allow more than one option to be selected. */
  multiple: boolean;
}

export type AskUser = (
  request: AskUserRequest,
  signal?: AbortSignal,
) => Promise<string | string[]>;

function parseOptions(raw: unknown): AskUserOption[] {
  if (!Array.isArray(raw)) {
    throw new Error('"options" must be an array of choices.');
  }
  const options: AskUserOption[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const label = entry.trim();
      if (label) options.push({ label });
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const label = typeof item.label === "string" ? item.label.trim() : "";
    if (!label) continue;
    options.push({
      label,
      description: typeof item.description === "string" ? item.description : undefined,
      value: typeof item.value === "string" ? item.value : undefined,
    });
  }
  if (options.length === 0) {
    throw new Error("Provide at least one non-empty option.");
  }
  if (options.length > 12) {
    throw new Error("Ask at most 12 options at a time.");
  }
  return options;
}

export const askUserTool: Tool = {
  name: "ask_user",
  description:
    "Ask the user a multiple-choice question and wait for the answer. " +
    "Use this when a decision genuinely needs the user's input, including in plan mode. " +
    "Provide concise options; set multiple=true when more than one choice may apply.",
  readOnly: true,
  planSafe: true,
  parameters: {
    type: "object",
    properties: {
      question: { type: "string", description: "The question to ask" },
      options: {
        type: "array",
        description: "Choices to present",
        items: {
          type: "object",
          properties: {
            label: { type: "string" },
            description: { type: "string" },
            value: { type: "string", description: "Value returned instead of the label" },
          },
          required: ["label"],
          additionalProperties: false,
        },
      },
      multiple: {
        type: "boolean",
        description: "Allow selecting more than one option",
      },
    },
    required: ["question", "options"],
    additionalProperties: false,
  },
  summarize(args) {
    return String(args.question ?? "").slice(0, 120);
  },
  async execute(args, ctx) {
    const question = stringArg(args, "question").trim();
    if (!question) throw new Error("question must not be empty.");
    const options = parseOptions(args.options);
    const ask = ctx.services?.askUser;
    if (!ask) {
      throw new Error("No interactive UI is available to answer ask_user.");
    }
    const answer = await ask(
      { question, options, multiple: args.multiple === true },
      ctx.signal,
    );
    const values = Array.isArray(answer) ? answer : [answer];
    const cleaned = values.map((value) => String(value).trim()).filter(Boolean);
    if (cleaned.length === 0) return "The user did not answer.";
    return cleaned.join(", ");
  },
};
