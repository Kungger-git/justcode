import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { runaiBaseUrl, runaiPort } from "./models/local.ts";

export interface RunaiServerOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface EnsureRunaiOptions extends RunaiServerOptions {
  modelPath: string;
  autoServe?: boolean;
  /** Override executable discovery (primarily for tests). */
  command?: string;
  /** Override the health probe (primarily for tests). */
  check?: () => Promise<boolean>;
  /** Override the launch step (primarily for tests). */
  launch?: (command: string, args: string[], env: NodeJS.ProcessEnv) => Promise<void>;
}

function healthUrl(env: NodeJS.ProcessEnv): string {
  return `http://127.0.0.1:${runaiPort({ env })}/health`;
}

export async function isRunaiServerUp(options: RunaiServerOptions = {}): Promise<boolean> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(healthUrl(env), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 800),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function isExecutable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findRunaiExecutable(
  options: { env?: NodeJS.ProcessEnv } = {},
): string | undefined {
  const env = options.env ?? process.env;
  const explicit = env.JUSTCODE_RUNAI_BIN?.trim();
  if (explicit) return explicit;
  const pathValue = env.PATH ?? env.Path ?? "";
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? (env.PATHEXT?.split(";").filter(Boolean) ?? [".EXE", ".CMD", ".BAT"])
      : [""];
  for (const name of ["runai", "run-ai"]) {
    for (const dir of dirs) {
      for (const extension of extensions) {
        const candidate = path.join(
          dir,
          process.platform === "win32" ? `${name}${extension}` : name,
        );
        if (isExecutable(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

function launchRunai(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };

    const child = spawn(command, args, {
      env,
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
      windowsHide: true,
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 4000) stderr += String(chunk);
    });
    timer = setTimeout(() => finish(), 5000);
    timer.unref?.();
    child.on("error", (error) => {
      finish(new Error(`Could not start runai: ${error.message}`));
    });
    child.on("exit", (code) => {
      if (code === 0) {
        finish();
      } else {
        const detail = stderr.trim().slice(0, 500);
        finish(
          new Error(
            `runai serve failed${code === null ? "" : ` (exit ${code})`}${detail ? `: ${detail}` : ""}`,
          ),
        );
      }
    });
    child.unref();
  });
}

/** Start the runai API when it is not already listening. */
export async function ensureRunaiServer(
  options: EnsureRunaiOptions,
): Promise<{ started: boolean; url: string }> {
  const env = options.env ?? process.env;
  const url = runaiBaseUrl({ env });
  const up = options.check ?? (() => isRunaiServerUp({ env }));
  if (await up()) return { started: false, url };

  if (options.autoServe === false) {
    throw new Error(
      `The local runai server is not running at ${url}. Start it with \`runai serve --detach --model ${options.modelPath}\`.`,
    );
  }

  const command = options.command ?? findRunaiExecutable({ env });
  if (!command) {
    throw new Error(
      `The local runai server is not running at ${url} and the \`runai\` command was not found. Install runai, or start it manually with \`runai serve --detach --model ${options.modelPath}\`.`,
    );
  }

  const args = [
    "serve",
    "--detach",
    "--port",
    String(runaiPort({ env })),
    "--model",
    options.modelPath,
  ];
  const launch = options.launch ?? ((cmd, launchArgs, launchEnv) => launchRunai(cmd, launchArgs, launchEnv));
  await launch(command, args, env);

  const deadline = Date.now() + (options.timeoutMs ?? 15_000);
  while (Date.now() < deadline) {
    if (await up()) return { started: true, url };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `The runai API did not become ready at ${url}. Check ~/.runai/runai.log or start it manually with \`runai serve --detach\`.`,
  );
}
