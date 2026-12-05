import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface Diagnostic {
  range?: {
    start?: { line?: number; character?: number };
    end?: { line?: number; character?: number };
  };
  severity?: number;
  message?: string;
  source?: string;
  code?: string | number;
}

export type DiagnosticsHandler = (uri: string, diagnostics: Diagnostic[]) => void;

const MAX_STDERR = 16 * 1024;

/** Minimal LSP client speaking Content-Length framed JSON-RPC over stdio. */
export class LspClient {
  private child: ChildProcess;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private disposed = false;
  private stderr = "";
  private readonly diagnosticsHandlers = new Set<DiagnosticsHandler>();

  constructor(options: {
    command: string;
    args: string[];
    cwd: string;
  }) {
    this.child = spawn(options.command, options.args, {
      cwd: options.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child.stdout?.on("data", (chunk: Buffer) => this.onData(chunk));
    this.child.stderr?.on("data", (chunk: Buffer) => {
      if (this.stderr.length < MAX_STDERR) this.stderr += chunk.toString("utf8");
    });
    this.child.on("error", (error) => this.failAll(error));
    this.child.on("exit", () => {
      if (!this.disposed) this.failAll(new Error("Language server exited."));
    });
  }

  get stderrText(): string {
    return this.stderr;
  }

  onDiagnostics(handler: DiagnosticsHandler): () => void {
    this.diagnosticsHandlers.add(handler);
    return () => this.diagnosticsHandlers.delete(handler);
  }

  async initialize(root: string, timeoutMs: number): Promise<void> {
    await this.request(
      "initialize",
      {
        processId: process.pid,
        rootUri: pathToFileURL(root).toString(),
        capabilities: {
          textDocument: {
            synchronization: { dynamicRegistration: false, didChange: true, didSave: false },
            publishDiagnostics: { relatedInformation: false },
          },
          workspace: { workspaceFolders: false },
        },
        clientInfo: { name: "justcode" },
      },
      timeoutMs,
    );
    this.notify("initialized", {});
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  async request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.disposed) throw new Error("Language server is not running.");
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Language server request timed out: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.notify("exit", {});
    } catch {
      // The server may already be gone.
    }
    this.failAll(new Error("Language server closed."));
    try {
      this.child.stdin?.end();
    } catch {
      // Ignore.
    }
    const pid = this.child.pid;
    if (pid !== undefined && process.platform !== "win32") {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        try {
          this.child.kill("SIGTERM");
        } catch {
          // Ignore.
        }
      }
    } else {
      try {
        this.child.kill();
      } catch {
        // Ignore.
      }
    }
  }

  private send(message: JsonRpcMessage): void {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
    try {
      this.child.stdin?.write(Buffer.concat([header, body]));
    } catch {
      // Writes after exit are ignored; pending requests will time out.
    }
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number.parseInt(match[1], 10);
      const start = headerEnd + 4;
      if (this.buffer.length < start + length) return;
      const body = this.buffer.subarray(start, start + length).toString("utf8");
      this.buffer = this.buffer.subarray(start + length);
      try {
        this.handle(JSON.parse(body) as JsonRpcMessage);
      } catch {
        // Ignore malformed messages; the server may be noisy.
      }
    }
  }

  private handle(message: JsonRpcMessage): void {
    if (message.id !== undefined && message.id !== null && message.method === undefined) {
      const id = typeof message.id === "number" ? message.id : Number(message.id);
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new Error(message.error.message ?? "Language server error."));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params as { uri?: string; diagnostics?: Diagnostic[] } | undefined;
      if (params?.uri) {
        const diagnostics = Array.isArray(params.diagnostics) ? params.diagnostics : [];
        for (const handler of this.diagnosticsHandlers) handler(params.uri, diagnostics);
      }
      if (message.id !== undefined) {
        this.send({ jsonrpc: "2.0", id: message.id, result: null });
      }
      return;
    }
    // Answer server-initiated requests so the server does not stall.
    if (message.id !== undefined && message.method) {
      this.send({ jsonrpc: "2.0", id: message.id, result: null });
    }
  }

  private failAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}
