import type { ToolSchema } from "../types.ts";
import { bashTool } from "./bash.ts";
import { editTool } from "./edit.ts";
import { globTool } from "./glob.ts";
import { grepTool } from "./grep.ts";
import { lsTool } from "./ls.ts";
import { multieditTool } from "./multiedit.ts";
import { readTool } from "./read.ts";
import { todoTool } from "./todo.ts";
import type { Tool } from "./types.ts";
import { writeTool } from "./write.ts";

export function createTools(): Tool[] {
  return [
    readTool,
    writeTool,
    editTool,
    multieditTool,
    bashTool,
    grepTool,
    globTool,
    lsTool,
    todoTool,
  ];
}

export function toolSchemas(tools: Tool[]): ToolSchema[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

export function findTool(tools: Tool[], name: string): Tool | undefined {
  return tools.find((tool) => tool.name === name);
}

export type { Tool, ToolContext } from "./types.ts";
