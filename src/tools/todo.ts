import type { Tool } from "./types.ts";
import { stringArg } from "./types.ts";

interface TodoItem {
  id: number;
  text: string;
  status: "pending" | "in_progress" | "done";
}

const todos: TodoItem[] = [];
let nextId = 1;

export function resetTodos(): void {
  todos.length = 0;
  nextId = 1;
}

function render(): string {
  if (todos.length === 0) return "(todo list is empty)";
  const icon = (status: TodoItem["status"]) =>
    status === "done" ? "[x]" : status === "in_progress" ? "[>]" : "[ ]";
  return todos
    .map((todo) => `${todo.id}. ${icon(todo.status)} ${todo.text}${todo.status === "in_progress" ? " (in progress)" : ""}`)
    .join("\n");
}

export const todoTool: Tool = {
  name: "todo",
  description:
    "Maintain a short task list for multi-step work. Actions: add (text), start (id), done (id), " +
    "remove (id), list, clear. Keep it to a handful of concrete steps and update it as you go.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["add", "start", "done", "remove", "list", "clear"],
        description: "Operation to perform",
      },
      text: { type: "string", description: "Task text, for action=add" },
      id: { type: "number", description: "Task id, for start/done/remove" },
    },
    required: ["action"],
    additionalProperties: false,
  },
  summarize(args) {
    return `${String(args.action ?? "")}${args.text ? `: ${String(args.text)}` : ""}`;
  },
  async execute(args) {
    const action = stringArg(args, "action");
    const findByInput = (): TodoItem => {
      const id = Number(args.id);
      const found = todos.find((todo) => todo.id === id);
      if (!found) throw new Error(`No todo with id ${String(args.id)}. Use action=list to see the list.`);
      return found;
    };

    switch (action) {
      case "add": {
        const text = stringArg(args, "text").trim();
        if (!text) throw new Error("Task text must not be empty.");
        const item: TodoItem = { id: nextId++, text, status: "pending" };
        todos.push(item);
        return `Added #${item.id}: ${text}\n${render()}`;
      }
      case "start": {
        const item = findByInput();
        item.status = "in_progress";
        return render();
      }
      case "done": {
        const item = findByInput();
        item.status = "done";
        return render();
      }
      case "remove": {
        const item = findByInput();
        todos.splice(todos.indexOf(item), 1);
        return render();
      }
      case "clear": {
        todos.length = 0;
        return "(todo list cleared)";
      }
      case "list":
        return render();
      default:
        throw new Error(`Unknown action "${action}". Use add, start, done, remove, list, or clear.`);
    }
  },
};
