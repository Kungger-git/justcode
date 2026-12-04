import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./config.ts";
import type { ModelListing, Provider } from "./provider.ts";

/** Model lists change slowly; one network fetch per day is plenty. */
const TTL_MS = 24 * 60 * 60 * 1000;

interface CachedModels {
  baseUrl: string;
  fetchedAt: number;
  models: ModelListing[];
}

function cacheFile(baseUrl: string): string {
  const digest = createHash("sha256").update(baseUrl).digest("hex").slice(0, 16);
  return path.join(dataDir(), "models", `${digest}.json`);
}

export function readModelsCache(baseUrl: string): CachedModels | undefined {
  try {
    const raw = JSON.parse(readFileSync(cacheFile(baseUrl), "utf8")) as CachedModels;
    if (
      raw &&
      raw.baseUrl === baseUrl &&
      Array.isArray(raw.models) &&
      typeof raw.fetchedAt === "number"
    ) {
      return raw;
    }
  } catch {
    // Missing or corrupt cache is simply a miss.
  }
  return undefined;
}

export function writeModelsCache(baseUrl: string, models: ModelListing[]): void {
  try {
    const file = cacheFile(baseUrl);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const payload: CachedModels = { baseUrl, fetchedAt: Date.now(), models };
    writeFileSync(file, JSON.stringify(payload), { mode: 0o600 });
  } catch {
    // Caching is best-effort.
  }
}

export interface LoadedModels {
  models: ModelListing[];
  source: "cache" | "network";
}

/**
 * Load the endpoint's model list, preferring a fresh on-disk cache. Pass
 * `force` for an explicit re-check (the `/connection` command).
 */
export async function loadModels(
  provider: Provider,
  options: { force?: boolean; signal?: AbortSignal } = {},
): Promise<LoadedModels> {
  const baseUrl = provider.options.baseUrl;
  if (!options.force) {
    const cached = readModelsCache(baseUrl);
    if (cached && Date.now() - cached.fetchedAt < TTL_MS) {
      return { models: cached.models, source: "cache" };
    }
  }
  const models = await provider.listModels(options.signal);
  writeModelsCache(baseUrl, models);
  return { models, source: "network" };
}
