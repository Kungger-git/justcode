import type { WebsearchConfig } from "../config.ts";
import type { ToolSchema } from "../types.ts";
import { applyPatchTool } from "./apply-patch.ts";
import { askUserTool } from "./ask-user.ts";
import { bashTool } from "./bash.ts";
import { bashKillTool, bashOutputTool } from "./background-tools.ts";
import { editTool } from "./edit.ts";
import { globTool } from "./glob.ts";
import { grepTool } from "./grep.ts";
import { lsTool } from "./ls.ts";
import { multieditTool } from "./multiedit.ts";
import { readTool } from "./read.ts";
import { skillTool } from "../skills.ts";
import { createTaskTool } from "./task.ts";
import type { SubagentFactory, TaskAgentInfo } from "./task.ts";
import { todoTool } from "./todo.ts";
import type { Tool } from "./types.ts";
import { createWebsearchTool, webfetchTool } from "./webfetch.ts";
import { writeTool } from "./write.ts";

export interface ToolOptions {
  websearch?: WebsearchConfig;
  subagent?: SubagentFactory;
  agents?: TaskAgentInfo[];
}

export function createTools(options: ToolOptions = {}): Tool[] {
  const tools: Tool[] = [
    readTool,
    writeTool,
    editTool,
    multieditTool,
    applyPatchTool,
    bashTool,
    bashOutputTool,
    bashKillTool,
    grepTool,
    globTool,
    lsTool,
    webfetchTool,
    todoTool,
    skillTool,
    askUserTool,
  ];
  if (options.websearch) tools.push(createWebsearchTool(options.websearch));
  if (options.subagent) tools.push(createTaskTool(options.subagent, options.agents ?? []));
  return tools;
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

export type { Tool, ToolContext, ToolOutput, ToolServices } from "./types.ts";
