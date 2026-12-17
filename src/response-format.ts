/**
 * Response formatting for model output.
 *
 * Local models (runai/llama.cpp) frequently return text that was serialized
 * as a JSON string, so newlines and quotes arrive as literal `\n` / `\"`
 * sequences. They also emit text-shaped tool calls that should not be shown
 * as raw markup in the transcript. These helpers normalize that output for
 * display while leaving the raw text intact for the model's own history.
 */

const TOOL_OPEN = /<(?:tool_call\b|function\b)/i;
const TOOL_CLOSE = /<\/(?:tool_call|function)>/i;

function countMatches(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/** True when text looks like a JSON-escaped string rather than normal prose. */
export function looksEscaped(text: string): boolean {
  if (!text.includes("\\")) return false;
  const escapedNewlines = countMatches(text, /\\n/g);
  if (escapedNewlines === 0) return false;
  const realNewlines = countMatches(text, /\n/g);
  if (realNewlines > 0 && escapedNewlines < realNewlines * 2) return false;
  const escapedQuotes = countMatches(text, /\\"/g);
  const trimmed = text.trim();
  const wrapped = trimmed.startsWith('"') && trimmed.endsWith('"');
  if (realNewlines === 0 && escapedNewlines >= 3) return true;
  if (realNewlines > 0 && escapedNewlines < realNewlines * 2) return false;
  return escapedQuotes > 0 || wrapped;
}

const ESCAPE_PATTERN =
  /\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|r|n|t|b|f|v|0|"|'|\\|\/)/g;

function decodeEscape(sequence: string): string {
  switch (sequence[0]) {
    case "u":
    case "x":
      return String.fromCharCode(Number.parseInt(sequence.slice(1), 16));
    case "r":
      return "\r";
    case "n":
      return "\n";
    case "t":
      return "\t";
    case "b":
      return "\b";
    case "f":
      return "\f";
    case "v":
      return "\v";
    case "0":
      return "\0";
    default:
      return sequence;
  }
}

/** Decode one layer of JSON-style escape sequences. */
export function decodeEscapes(text: string): string {
  return text.replace(ESCAPE_PATTERN, (_match, sequence: string) =>
    decodeEscape(sequence),
  );
}

/** If the whole value is a JSON string literal, return its decoded contents. */
export function unwrapJsonString(text: string): string | undefined {
  const trimmed = text.trim();
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function findToolClose(text: string): { index: number; end: number } | undefined {
  const match = TOOL_CLOSE.exec(text);
  if (!match) return undefined;
  return { index: match.index, end: match.index + match[0].length };
}

/** Remove complete and truncated text-shaped tool calls from display text. */
export function stripToolCallMarkup(text: string): string {
  let value = text;
  // Remove closed blocks first.
  value = value.replace(
    /<(?:tool_call\b|function\b)[\s\S]*?<\/(?:tool_call|function)>/gi,
    "",
  );
  // A truncated tool call (typically from the output token limit) has no
  // closing tag: hide everything from the last opener onward.
  const openers = [...value.matchAll(/<(?:tool_call\b|function\b)/gi)];
  if (openers.length > 0) {
    const last = openers[openers.length - 1];
    value = value.slice(0, last.index);
  }
  return value;
}

/** True when the response contains a tool call that was cut off mid-stream. */
export function hasTruncatedToolCall(text: string): boolean {
  const openers = [...text.matchAll(/<(?:tool_call\b|function\b)/gi)];
  if (openers.length === 0) return false;
  const last = openers[openers.length - 1];
  const rest = text.slice(last.index);
  return findToolClose(rest) === undefined;
}

function cleanupResponseText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]*\n[ \t]*\n+/g, "\n\n")
    .replace(/^\n+/, "")
    .replace(/\s+$/, "");
}

export interface FormattedResponse {
  /** Text to show in the transcript. May be empty for tool-call-only turns. */
  text: string;
  /** The response contained text-shaped tool call markup. */
  hadToolCallMarkup: boolean;
  /** The response contained an unclosed, truncated tool call. */
  truncatedToolCall: boolean;
}

/**
 * Normalize a completed assistant response for display. The raw response is
 * left untouched in the session so local models can still parse their own
 * history on the next turn.
 */
export function formatAssistantResponse(raw: string): FormattedResponse {
  const hadToolCallMarkup = /<(?:tool_call\b|function\b)/i.test(raw);
  const truncatedToolCall = hasTruncatedToolCall(raw);
  let value = stripToolCallMarkup(raw);
  value = value.replace(/\r\n?/g, "\n");
  for (let pass = 0; pass < 2; pass++) {
    const unwrapped = unwrapJsonString(value);
    if (unwrapped === undefined) break;
    value = unwrapped;
  }
  if (looksEscaped(value)) value = decodeEscapes(value);
  const text = cleanupResponseText(value);
  return {
    text: text.trim().length === 0 ? "" : text,
    hadToolCallMarkup,
    truncatedToolCall,
  };
}

/** Convenience wrapper returning only the display text. */
export function formatResponseText(raw: string): string {
  return formatAssistantResponse(raw).text;
}

function findPartialOpenerSuffix(text: string): number {
  const tokens = ["<tool_call", "<function"];
  const lower = text.toLowerCase();
  let hold = 0;
  for (const token of tokens) {
    for (let length = Math.min(token.length - 1, lower.length); length > 0; length--) {
      if (lower.endsWith(token.slice(0, length))) {
        hold = Math.max(hold, length);
        break;
      }
    }
  }
  return hold;
}

function countEscapedNewlines(text: string): number {
  return countMatches(text, /\\n/g);
}

interface StreamingDecode {
  text: string;
  rest: string;
}

function decodeStreamingEscapes(input: string, final: boolean): StreamingDecode {
  let out = "";
  let index = 0;
  while (index < input.length) {
    const character = input[index];
    if (character !== "\\") {
      out += character;
      index++;
      continue;
    }
    if (index + 1 >= input.length) {
      if (!final) return { text: out, rest: input.slice(index) };
      out += "\\";
      index++;
      continue;
    }
    const code = input[index + 1];
    if (code === "u" || code === "x") {
      const digits = code === "u" ? 4 : 2;
      const end = index + 2 + digits;
      if (end > input.length) {
        if (!final) return { text: out, rest: input.slice(index) };
        out += input.slice(index);
        index = input.length;
        continue;
      }
      const hex = input.slice(index + 2, end);
      if (/^[0-9a-fA-F]+$/.test(hex)) {
        out += String.fromCharCode(Number.parseInt(hex, 16));
        index = end;
        continue;
      }
      out += character + code;
      index += 2;
      continue;
    }
    const mapped: Record<string, string> = {
      r: "\r",
      n: "\n",
      t: "\t",
      b: "\b",
      f: "\f",
      v: "\v",
      "0": "\0",
      '"': '"',
      "'": "'",
      "\\": "\\",
      "/": "/",
    };
    if (code in mapped) {
      out += mapped[code];
      index += 2;
      continue;
    }
    // Unknown escape: keep both characters so regexes and paths survive.
    out += character + code;
    index += 2;
  }
  return { text: out, rest: "" };
}

/**
 * Incremental display filter used while tokens stream in. It hides
 * text-shaped tool call blocks, unwraps escaped strings, and passes normal
 * prose through with minimal latency.
 */
export class ResponseStreamFormatter {
  private buffer = "";
  private mode: "unknown" | "plain" | "escaped" = "unknown";
  private inToolCall = false;
  private quoteOpened = false;

  push(chunk: string): string {
    if (chunk.length === 0) return "";
    this.buffer += chunk;
    return this.drain(false);
  }

  flush(): string {
    const out = this.drain(true);
    return out;
  }

  private drain(final: boolean): string {
    let out = "";
    for (;;) {
      if (this.inToolCall) {
        const close = findToolClose(this.buffer);
        if (close) {
          this.buffer = this.buffer.slice(close.end);
          this.inToolCall = false;
          continue;
        }
        if (final) {
          this.buffer = "";
          return out;
        }
        // Keep only a small tail so a split closing tag can still be found.
        if (this.buffer.length > 64) this.buffer = this.buffer.slice(-32);
        return out;
      }

      const open = TOOL_OPEN.exec(this.buffer);
      if (open) {
        if (open.index > 0) {
          const prefix = this.buffer.slice(0, open.index);
          this.buffer = this.buffer.slice(open.index);
          out += this.emitMode(prefix);
          continue;
        }
        const close = findToolClose(this.buffer);
        if (close) {
          this.buffer = this.buffer.slice(close.end);
          continue;
        }
        this.inToolCall = true;
        if (final) {
          this.buffer = "";
          return out;
        }
        if (this.buffer.length > 64) this.buffer = this.buffer.slice(-32);
        return out;
      }

      if (this.mode === "unknown") {
        const realNewlines = countMatches(this.buffer, /\n/g);
        const escapedNewlines = countEscapedNewlines(this.buffer);
        if (escapedNewlines >= 3 && realNewlines === 0) {
          this.mode = "escaped";
          const lead = /^\s*"/.exec(this.buffer);
          if (lead) {
            this.quoteOpened = true;
            this.buffer = this.buffer.slice(lead[0].length);
          }
        } else if (realNewlines > 0) {
          this.mode = "plain";
        } else if (final) {
          const unwrapped = unwrapJsonString(this.buffer);
          if (unwrapped !== undefined) {
            this.buffer = "";
            return out + unwrapped;
          }
          if (looksEscaped(this.buffer)) {
            this.mode = "escaped";
            const lead = /^\s*"/.exec(this.buffer);
            if (lead) {
              this.quoteOpened = true;
              this.buffer = this.buffer.slice(lead[0].length);
            }
          } else {
            this.mode = "plain";
          }
        } else if (this.buffer.length >= 160) {
          this.mode = looksEscaped(this.buffer) ? "escaped" : "plain";
        } else {
          return out;
        }
      }

      if (this.mode === "plain") {
        const hold = final ? 0 : findPartialOpenerSuffix(this.buffer);
        const emit = hold > 0 ? this.buffer.slice(0, this.buffer.length - hold) : this.buffer;
        this.buffer = hold > 0 ? this.buffer.slice(this.buffer.length - hold) : "";
        return out + emit;
      }

      const decoded = decodeStreamingEscapes(this.buffer, final);
      let emitted = decoded.text;
      let rest = decoded.rest;
      if (!final && this.quoteOpened && emitted.endsWith('"')) {
        // Hold the final quote until we know whether the response ends here.
        emitted = emitted.slice(0, -1);
        rest = '"' + rest;
      }
      this.buffer = rest;
      out += emitted;
      if (final && this.quoteOpened && out.endsWith('"')) {
        out = out.slice(0, -1);
      }
      return out;
    }
  }

  private emitMode(text: string): string {
    if (this.mode !== "escaped") return text;
    return decodeStreamingEscapes(text, true).text;
  }
}
