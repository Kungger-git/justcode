import type { Tool } from "./types.ts";
import { stringArg } from "./types.ts";

export interface TodoItem {
  id: number;
  text: string;
  status: "pending" | "in_progress" | "done";
}

/** Fallback for callers that use the tool outside a session (tests, previews). */
const fallbackTodos: TodoItem[] = [];

function nextId(todos: TodoItem[]): number {
  return todos.reduce((max, todo) => Math.max(max, todo.id), 0) + 1;
}

export function resetTodos(): void {
  fallbackTodos.length = 0;
}

/** Serializable snapshot used by checkpoints. */
export function snapshotTodos(todos: TodoItem[] = fallbackTodos): TodoItem[] {
  return todos.map((todo) => ({ ...todo }));
}

/** Restore a snapshot produced by snapshotTodos into the given list. */
export function restoreTodos(
  snapshot: unknown,
  target: TodoItem[] = fallbackTodos,
): TodoItem[] {
  const restored: TodoItem[] = [];
  if (Array.isArray(snapshot)) {
    for (const raw of snapshot) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Partial<TodoItem>;
      if (typeof item.text !== "string") continue;
      const id = typeof item.id === "number" && item.id > 0 ? item.id : nextId(restored);
      const status =
        item.status === "done" || item.status === "in_progress"
          ? item.status
          : "pending";
      restored.push({ id, text: item.text, status });
    }
  }
  target.splice(0, target.length, ...restored);
  return target;
}

function render(todos: TodoItem[]): string {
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
  planSafe: true,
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
  async execute(args, ctx) {
    const session = ctx.services?.session;
    const todos = session?.todos ?? fallbackTodos;
    const persist = () => session?.setTodos(todos);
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
        const item: TodoItem = { id: nextId(todos), text, status: "pending" };
        todos.push(item);
        persist();
        return `Added #${item.id}: ${text}\n${render(todos)}`;
      }
      case "start": {
        const item = findByInput();
        item.status = "in_progress";
        persist();
        return render(todos);
      }
      case "done": {
        const item = findByInput();
        item.status = "done";
        persist();
        return render(todos);
      }
      case "remove": {
        const item = findByInput();
        todos.splice(todos.indexOf(item), 1);
        persist();
        return render(todos);
      }
      case "clear": {
        todos.length = 0;
        persist();
        return "(todo list cleared)";
      }
      case "list":
        return render(todos);
      default:
        throw new Error(`Unknown action "${action}". Use add, start, done, remove, list, or clear.`);
    }
  },
};
