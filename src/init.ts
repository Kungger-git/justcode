import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Config } from "./config.ts";
import type { Provider } from "./provider.ts";
import type { Session } from "./session.ts";
import { createTools } from "./tools/index.ts";

/**
 * Build a repository instruction file by sampling the workspace and asking the
 * model for a concise JUSTCODE.md. Shared by the CLI and the RPC backend.
 */
export async function generateInstructions(
  provider: Provider,
  session: Session,
  config: Config,
  onStatus: (text: string) => void = () => {},
): Promise<string> {
  const tools = createTools();
  const parts: string[] = [];

  try {
    const listing = await tools
      .find((tool) => tool.name === "ls")
      ?.execute({ path: "." }, { cwd: session.cwd, config });
    if (listing) parts.push(`Directory listing:\n${listing}`);
  } catch {
    // ignore
  }

  for (const name of ["package.json", "README.md", "pyproject.toml", "go.mod", "Cargo.toml"]) {
    try {
      const content = readFileSync(path.join(session.cwd, name), "utf8");
      parts.push(`### ${name}\n${content.slice(0, 6000)}`);
    } catch {
      // not present
    }
  }

  try {
    const files = await tools
      .find((tool) => tool.name === "glob")
      ?.execute({ pattern: "**/*", limit: 200 }, { cwd: session.cwd, config });
    if (files) parts.push(`Files:\n${files}`);
  } catch {
    // ignore
  }

  onStatus("Writing JUSTCODE.md…");
  const content = await provider.complete(
    [
      {
        role: "system",
        content:
          "You write concise repository instruction files for AI coding agents. Output only the markdown file, no preamble.",
      },
      {
        role: "user",
        content:
          "Create a JUSTCODE.md for this repository. Include: what the project is, how to build/test/lint, " +
          "code layout, conventions, and anything an AI agent must avoid. Keep it under 80 lines.\n\n" +
          parts.join("\n\n").slice(0, 30_000),
      },
    ],
    { maxTokens: 2000 },
  );

  const target = path.join(session.cwd, "JUSTCODE.md");
  writeFileSync(target, content.trim() + "\n", "utf8");
  return target;
}
