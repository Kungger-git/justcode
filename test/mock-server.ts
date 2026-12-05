import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface MockToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface MockTurn {
  content?: string;
  reasoning?: string;
  toolCalls?: MockToolCall[];
  finishReason?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

export interface MockServer {
  baseUrl: string;
  requests: number;
  /** Request bodies in arrival order, useful for prompt assertions. */
  bodies: string[];
  close(): Promise<void>;
}

function chunk(delta: Record<string, unknown>, finishReason?: string): string {
  return `data: ${JSON.stringify({
    choices: [{ delta, finish_reason: finishReason ?? null }],
  })}\n\n`;
}

export async function startMockServer(turns: MockTurn[]): Promise<MockServer> {
  let requestCount = 0;
  const bodies: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (part) => {
      body += part;
    });
    request.on("end", () => {
      bodies.push(body);
      const turn = turns[Math.min(requestCount, turns.length - 1)];
      requestCount++;

      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      let parsed: { stream?: boolean };
      try {
        parsed = JSON.parse(body) as { stream?: boolean };
      } catch {
        response.writeHead(400).end("invalid json");
        return;
      }

      if (parsed.stream === false) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: turn.content ?? "" } }],
            usage: turn.usage,
          }),
        );
        return;
      }

      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });

      if (turn.content) {
        const midpoint = Math.floor(turn.content.length / 2);
        response.write(chunk({ content: turn.content.slice(0, midpoint) }));
        response.write(chunk({ content: turn.content.slice(midpoint) }));
      }
      if (turn.reasoning) {
        response.write(chunk({ reasoning_content: turn.reasoning }));
      }
      for (const call of turn.toolCalls ?? []) {
        response.write(
          chunk({
            tool_calls: [
              {
                index: 0,
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: "" },
              },
            ],
          }),
        );
        const midpoint = Math.floor(call.arguments.length / 2);
        response.write(
          chunk({
            tool_calls: [
              {
                index: 0,
                function: { arguments: call.arguments.slice(0, midpoint) },
              },
            ],
          }),
        );
        response.write(
          chunk({
            tool_calls: [
              {
                index: 0,
                function: { arguments: call.arguments.slice(midpoint) },
              },
            ],
          }),
        );
      }
      if (turn.usage) {
        response.write(`data: ${JSON.stringify({ choices: [], usage: turn.usage })}\n\n`);
      }
      response.write(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: turn.finishReason ?? (turn.toolCalls ? "tool_calls" : "stop") }],
        })}\n\n`,
      );
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    get requests() {
      return requestCount;
    },
    bodies,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
