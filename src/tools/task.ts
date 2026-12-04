import type { Tool } from "./types.ts";
import { stringArg } from "./types.ts";

export interface SubagentRequest {
  prompt: string;
  description?: string;
  model?: string;
  signal?: AbortSignal;
}

export interface SubagentResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface SubagentFactory {
  run(request: SubagentRequest): Promise<SubagentResult>;
}

export function createTaskTool(factory: SubagentFactory): Tool {
  return {
    name: "task",
    description:
      "Run a focused, read-only investigation in a fresh context and return a concise report. " +
      "Use it for broad codebase searches or independent questions. It cannot edit files or run mutating commands. " +
      "Provide a complete, self-contained prompt.",
    readOnly: true,
    planSafe: true,
    parameters: {
      type: "object",
      properties: {
        description: { type: "string", description: "Short 3-5 word task label" },
        prompt: { type: "string", description: "Complete instructions for the subagent" },
        model: {
          type: "string",
          description: "Optional model id (defaults to the configured smallModel)",
        },
      },
      required: ["description", "prompt"],
      additionalProperties: false,
    },
    summarize(args) {
      return String(args.description ?? args.prompt ?? "").slice(0, 120);
    },
    async execute(args, ctx) {
      const prompt = stringArg(args, "prompt").trim();
      if (!prompt) throw new Error("prompt must not be empty.");
      const model = typeof args.model === "string" ? args.model : undefined;
      const result = await factory.run({
        prompt,
        description: typeof args.description === "string" ? args.description : undefined,
        model,
        signal: ctx.signal,
      });
      const usage = `\n\n_subagent model: ${result.model}; ${result.inputTokens} in / ${result.outputTokens} out_`;
      return `${result.text.trim()}${usage}`;
    },
  };
}
