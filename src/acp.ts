import { AcpServer } from "./acp/server.ts";

try {
  const { enableCompileCache } = await import("node:module");
  enableCompileCache?.();
} catch {
  // Older Node versions do not expose the compile cache.
}

// Only ACP JSON-RPC messages may go to stdout. Anything else the process logs
// is redirected to stderr so clients do not choke on stray output.
const originalLog = console.log;
console.log = (...args: unknown[]) => {
  process.stderr.write(`${args.map(String).join(" ")}\n`);
};
void originalLog;

const server = new AcpServer(process.argv.slice(2));
server.start();
