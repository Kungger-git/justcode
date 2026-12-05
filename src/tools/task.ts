import type { Tool } from "./types.ts";
import { stringArg } from "./types.ts";

export interface SubagentRequest {
  prompt: string;
  description?: string;
  model?: string;
  /** Optional named agent from `.justcode/agents`. */
  agent?: string;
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

export interface TaskAgentInfo {
  name: string;
  description: string;
}

export function createTaskTool(factory: SubagentFactory, agents: TaskAgentInfo[] = []): Tool {
  const agentLine =
    agents.length > 0
      ? ` Available agents: ${agents
          .map((agent) => `${agent.name} (${agent.description || "no description"})`)
          .join("; ")}.`
      : "";
  return {
    name: "task",
    description:
      "Run a focused, read-only investigation in a fresh context and return a concise report. " +
      "Use it for broad codebase searches or independent questions. It cannot edit files or run mutating commands. " +
      "Provide a complete, self-contained prompt." +
      agentLine,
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
        agent: {
          type: "string",
          description:
            agents.length > 0
              ? `Optional custom agent name: ${agents.map((agent) => agent.name).join(", ")}`
              : "Optional custom agent name",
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
      const agent = typeof args.agent === "string" ? args.agent : undefined;
      const result = await factory.run({
        prompt,
        description: typeof args.description === "string" ? args.description : undefined,
        model,
        agent,
        signal: ctx.signal,
      });
      const usage = `\n\n_subagent model: ${result.model}; ${result.inputTokens} in / ${result.outputTokens} out_`;
      return `${result.text.trim()}${usage}`;
    },
  };
}
