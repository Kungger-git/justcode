import { readdirSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { ModelInfo } from "./types.ts";

export const DEFAULT_RUNAI_PORT = 11435;
export const DEFAULT_RUNAI_CONTEXT_SIZE = 4096;
export const DEFAULT_RUNAI_MAX_TOKENS = 2048;

export interface LocalModelOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
}

function envNumber(value: string | undefined, fallback: number): number {
  if (!value || value.trim().length === 0) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Directory where runai stores downloaded GGUF files. */
export function runaiModelDir(options: LocalModelOptions = {}): string {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const configured = env.RUNAI_MODEL_DIR?.trim();
  return configured && configured.length > 0
    ? configured
    : path.join(home, ".runai", "models");
}

/** Loopback port for the runai OpenAI-compatible server. */
export function runaiPort(options: LocalModelOptions = {}): number {
  const env = options.env ?? process.env;
  const port = Math.floor(envNumber(env.RUNAI_PORT, DEFAULT_RUNAI_PORT));
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_RUNAI_PORT;
}

export function runaiBaseUrl(options: LocalModelOptions = {}): string {
  return `http://127.0.0.1:${runaiPort(options)}/v1`;
}

export function runaiApiKey(options: LocalModelOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const key = env.RUNAI_API_KEY?.trim();
  return key && key.length > 0 ? key : undefined;
}

export function runaiContextSize(options: LocalModelOptions = {}): number {
  const env = options.env ?? process.env;
  const context = Math.floor(envNumber(env.RUNAI_CONTEXT_SIZE, DEFAULT_RUNAI_CONTEXT_SIZE));
  return context >= 512 ? context : DEFAULT_RUNAI_CONTEXT_SIZE;
}

export function runaiMaxTokens(options: LocalModelOptions = {}): number {
  const env = options.env ?? process.env;
  const maxTokens = Math.floor(envNumber(env.RUNAI_MAX_TOKENS, DEFAULT_RUNAI_MAX_TOKENS));
  return maxTokens >= 1 ? maxTokens : DEFAULT_RUNAI_MAX_TOKENS;
}

/** True when a base URL points at the local runai API. */
export function isRunaiBaseUrl(baseUrl: string, options: LocalModelOptions = {}): boolean {
  try {
    const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl)
      ? baseUrl
      : `http://${baseUrl}`;
    const url = new URL(normalized);
    const host = url.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
      return false;
    }
    const port = url.port
      ? Number(url.port)
      : url.protocol === "https:"
        ? 443
        : 80;
    return port === runaiPort(options);
  } catch {
    return false;
  }
}

function inferLocalCapabilities(id: string): ModelInfo["capabilities"] {
  const lower = id.toLowerCase();
  return {
    tools: true,
    streaming: true,
    reasoning: /qwen|deepseek-r1|thinking|reason/.test(lower),
    vision: /llava|vision|vl\b/.test(lower),
  };
}

/** Read local GGUF models from the runai model directory. Never throws. */
export function discoverLocalModels(
  options: LocalModelOptions & { dir?: string } = {},
): ModelInfo[] {
  const dir = options.dir?.trim() || runaiModelDir(options);
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const context = runaiContextSize(options);
  const maxOutput = Math.min(runaiMaxTokens(options), context);
  const models: ModelInfo[] = [];

  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.name.toLowerCase().endsWith(".gguf")) continue;
    const fullPath = path.join(dir, entry.name);
    let isFile = entry.isFile();
    if (!isFile && entry.isSymbolicLink()) {
      try {
        isFile = statSync(fullPath).isFile();
      } catch {
        isFile = false;
      }
    }
    if (!isFile) continue;
    const id = entry.name.slice(0, -".gguf".length);
    if (!id) continue;
    models.push({
      id,
      name: id,
      contextWindow: context,
      context,
      maxOutputTokens: maxOutput,
      pricing: { input: 0, output: 0 },
      capabilities: inferLocalCapabilities(id),
      provider: "openai-chat",
      source: "local",
      localPath: fullPath,
      fetchedAt: Date.now(),
    });
  }

  return models;
}

/** Merge remote and local catalogs; local entries win on id collisions. */
export function mergeModelLists(remote: ModelInfo[], local: ModelInfo[]): ModelInfo[] {
  if (local.length === 0) return remote;
  const localIds = new Set(local.map((model) => model.id));
  return [...local, ...remote.filter((model) => !localIds.has(model.id))];
}
