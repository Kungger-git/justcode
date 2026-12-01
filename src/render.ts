const colorEnabled =
  process.stdout.isTTY === true &&
  process.env.NO_COLOR === undefined &&
  process.env.TERM !== "dumb";

type Style = (text: string) => string;

function wrap(open: number, close = 0): Style {
  return (text: string) => (colorEnabled ? `\x1b[${open}m${text}\x1b[${close}m` : text);
}

export const style = {
  dim: wrap(2),
  bold: wrap(1),
  italic: wrap(3),
  underline: wrap(4),
  red: wrap(31),
  green: wrap(32),
  yellow: wrap(33),
  blue: wrap(34),
  magenta: wrap(35),
  cyan: wrap(36),
  gray: wrap(90),
};

export function colorEnabledForOutput(): boolean {
  return colorEnabled;
}

function inline(text: string): string {
  return text.replace(
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*]+\*)|(\[[^\]]+\]\([^)]+\))|(~~[^~]+~~)/g,
    (match, code, bold, bold2, italic, link, strike) => {
      if (code) return style.cyan(code);
      if (bold) return style.bold(bold.slice(2, -2));
      if (bold2) return style.bold(bold2.slice(2, -2));
      if (italic) return style.italic(italic.slice(1, -1));
      if (strike) return style.dim(strike.slice(2, -2));
      if (link) {
        const parsed = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(link);
        if (!parsed) return match;
        return `${style.underline(parsed[1])} ${style.gray(parsed[2])}`;
      }
      return match;
    },
  );
}

/** Renders markdown incrementally while tokens stream in. */
export class MarkdownStream {
  private out: NodeJS.WriteStream;
  private buffer = "";
  private inCode = false;
  private wroteAnything = false;

  constructor(out: NodeJS.WriteStream = process.stdout) {
    this.out = out;
  }

  get wrote(): boolean {
    return this.wroteAnything;
  }

  push(chunk: string): void {
    if (chunk.length === 0) return;
    this.wroteAnything = true;
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      this.line(line);
      newline = this.buffer.indexOf("\n");
    }
  }

  end(): void {
    if (this.buffer.length > 0) {
      this.line(this.buffer);
      this.buffer = "";
    }
    if (this.wroteAnything) this.out.write("\n");
    this.inCode = false;
  }

  private line(line: string): void {
    const trimmed = line.trimStart();

    if (trimmed.startsWith("```")) {
      this.inCode = !this.inCode;
      this.out.write(style.gray(line) + "\n");
      return;
    }
    if (this.inCode) {
      this.out.write(style.gray(line) + "\n");
      return;
    }
    if (/^\s*$/.test(line)) {
      this.out.write("\n");
      return;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      this.out.write(style.bold(style.cyan(heading[1] + " " + inline(heading[2]))) + "\n");
      return;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      this.out.write(style.gray("─".repeat(40)) + "\n");
      return;
    }

    const bullet = /^(\s*)([-*+])\s+(.*)$/.exec(line);
    if (bullet) {
      this.out.write(`${bullet[1]}${style.cyan("•")} ${inline(bullet[3])}\n`);
      return;
    }

    const numbered = /^(\s*)(\d+\.)\s+(.*)$/.exec(line);
    if (numbered) {
      this.out.write(`${numbered[1]}${style.cyan(numbered[2])} ${inline(numbered[3])}\n`);
      return;
    }

    const quote = /^(\s*)>\s?(.*)$/.exec(line);
    if (quote) {
      this.out.write(`${quote[1]}${style.gray("│ " + inline(quote[2]))}\n`);
      return;
    }

    if (/^\s*\|.*\|\s*$/.test(line)) {
      this.out.write(style.gray(line) + "\n");
      return;
    }

    this.out.write(inline(line) + "\n");
  }
}

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export class Spinner {
  private timer: ReturnType<typeof setInterval> | undefined;
  private frame = 0;
  private label = "";
  private visible = false;

  start(label: string): void {
    if (!colorEnabled || !process.stdout.isTTY) {
      this.label = label;
      return;
    }
    this.label = label;
    if (this.timer) return;
    this.render();
    this.timer = setInterval(() => {
      this.frame = (this.frame + 1) % FRAMES.length;
      this.render();
    }, 90);
    this.timer.unref?.();
  }

  set(label: string): void {
    this.label = label;
    if (this.visible) this.render();
  }

  private render(): void {
    this.visible = true;
    process.stdout.write(`\r\x1b[2K${style.cyan(FRAMES[this.frame])} ${style.dim(this.label)}`);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.visible) {
      process.stdout.write("\r\x1b[2K");
      this.visible = false;
    }
  }
}

export function toolHeader(name: string, summary: string): void {
  const detail = summary.trim().replace(/\s+/g, " ").slice(0, 120);
  process.stdout.write(`\n${style.cyan("●")} ${style.bold(name)}${detail ? " " + style.dim(detail) : ""}\n`);
}

export function toolOutput(output: string, verbose: boolean, isError = false): void {
  const maxLines = verbose ? 400 : 10;
  const maxChars = verbose ? 20_000 : 1200;
  let text = output.trimEnd();
  let truncated = false;
  if (text.length > maxChars) {
    text = text.slice(0, maxChars);
    truncated = true;
  }
  const lines = text.split("\n");
  if (lines.length > maxLines) {
    lines.length = maxLines;
    truncated = true;
  }
  const body = lines.join("\n");
  process.stdout.write(
    body
      .split("\n")
      .map((line) => `  ${isError ? style.red(line) : style.gray(line)}`)
      .join("\n") + "\n",
  );
  if (truncated) process.stdout.write(`  ${style.dim("… (use /verbose to see more)")}\n`);
}

export function info(message: string): void {
  process.stdout.write(style.dim(message) + "\n");
}

export function success(message: string): void {
  process.stdout.write(style.green(message) + "\n");
}

export function warn(message: string): void {
  process.stdout.write(style.yellow(message) + "\n");
}

export function error(message: string): void {
  process.stderr.write(style.red(message) + "\n");
}

export function colorizeDiff(diff: string): string {
  return diff
    .split("\n")
    .map((line) => {
      if (line.startsWith("+") && !line.startsWith("+++")) return style.green(line);
      if (line.startsWith("-") && !line.startsWith("---")) return style.red(line);
      if (line.startsWith("@@")) return style.cyan(line);
      return style.gray(line);
    })
    .join("\n");
}
