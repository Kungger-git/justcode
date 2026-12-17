import type { AgentUI, PermissionAnswer } from "./agent.ts";
import type { OutputFormat } from "./args.ts";
import type { TurnUsage } from "./session.ts";

export interface OutputSummary {
  session_id: string;
  model: string;
  cwd: string;
  input_tokens: number;
  output_tokens: number;
  estimated_tokens: number;
  context_window: number;
  cost?: number;
  cost_known: boolean;
  turns: TurnUsage[];
}

interface ToolRecord {
  id: string;
  name: string;
  summary: string;
  output?: string;
  duration_ms?: number;
  is_error?: boolean;
}

function writeLine(value: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/**
 * Machine-readable AgentUI used by `-p --output-format json|stream-json`.
 *
 * Nothing except protocol objects may reach stdout, so diagnostics go to
 * stderr. Permission prompts cannot be answered on a machine stream; the call
 * is denied unless auto-approval is enabled with -y.
 */
export class MachineOutput implements AgentUI {
  private format: Exclude<OutputFormat, "text">;
  private text = "";
  private segment = "";
  private reasoning = "";
  private tools: ToolRecord[] = [];
  private open = new Map<string, ToolRecord>();
  private notices: string[] = [];
  private turns: TurnUsage[] = [];

  constructor(format: Exclude<OutputFormat, "text">) {
    this.format = format;
  }

  private stream(event: Record<string, unknown>): void {
    if (this.format === "stream-json") writeLine(event);
  }

  onText(text: string): void {
    this.text += text;
    this.segment += text;
    this.stream({ type: "text", text });
  }

  onTextReplace(text: string): void {
    const segment = this.segment;
    this.segment = "";
    if (segment.length > 0 && this.text.endsWith(segment)) {
      this.text = this.text.slice(0, -segment.length) + text;
    } else if (text.length > 0) {
      this.text += text;
    }
    if (text !== segment) {
      this.stream({ type: "text_replace", text });
    }
  }

  onReasoning(text: string): void {
    this.reasoning += text;
    this.stream({ type: "reasoning", text });
  }

  onToolStart(id: string, name: string, summary: string): void {
    const record: ToolRecord = { id, name, summary };
    this.tools.push(record);
    this.open.set(id, record);
    this.stream({ type: "tool_start", id, name, summary });
  }

  onToolEnd(
    id: string,
    name: string,
    output: string,
    durationMs: number,
    isError: boolean,
  ): void {
    const record = this.open.get(id);
    if (record) {
      record.output = output;
      record.duration_ms = durationMs;
      record.is_error = isError;
      this.open.delete(id);
    }
    this.stream({
      type: "tool_end",
      id,
      name,
      output,
      duration_ms: durationMs,
      is_error: isError,
    });
  }

  onStatus(text: string): void {
    this.stream({ type: "status", text });
  }

  onNotice(text: string): void {
    this.notices.push(text);
    process.stderr.write(`${text}\n`);
    this.stream({ type: "notice", text });
  }

  onTurnUsage(usage: TurnUsage): void {
    this.turns.push(usage);
    this.stream({
      type: "turn_usage",
      index: usage.index,
      model: usage.model,
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      cost: usage.cost ?? null,
      duration_ms: usage.durationMs,
    });
  }

  askPermission(
    toolName: string,
    summary: string,
    _args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<PermissionAnswer> {
    if (signal?.aborted) return Promise.resolve("deny");
    this.onNotice(
      `Permission denied for ${toolName}${summary ? ` (${summary})` : ""}: ` +
        "machine output cannot prompt. Re-run with -y to auto-approve.",
    );
    return Promise.resolve("deny");
  }

  /** Emit the final result object. */
  finish(summary: OutputSummary): void {
    const result = {
      type: "result",
      session_id: summary.session_id,
      model: summary.model,
      cwd: summary.cwd,
      text: this.text,
      reasoning: this.reasoning || undefined,
      tool_calls: this.tools,
      notices: this.notices,
      usage: {
        input_tokens: summary.input_tokens,
        output_tokens: summary.output_tokens,
        estimated_tokens: summary.estimated_tokens,
        context_window: summary.context_window,
        cost: summary.cost ?? null,
        cost_known: summary.cost_known,
      },
      turns: summary.turns,
    };
    if (this.format === "stream-json") writeLine(result);
    else writeLine(result);
  }

  /** Emit a fatal protocol error in the selected format. */
  fail(message: string): void {
    writeLine({ type: "error", message });
  }

  idle(): void {
    // No terminal state to reset.
  }
}
