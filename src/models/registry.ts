import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "../config.ts";
import type { Pricing, ProviderKind } from "../config.ts";
import { parseModelsPayload } from "./parse.ts";
import { hasCapability } from "./types.ts";
import type { ModelCapability, ModelInfo } from "./types.ts";

const CACHE_VERSION = 2;
const TTL_MS = 24 * 60 * 60 * 1000;

interface CachePayload {
  version: number;
  baseUrl: string;
  fetchedAt: number;
  models: ModelInfo[];
}

export interface ModelRegistryOptions {
  baseUrl: string;
  provider?: ProviderKind;
  /** Fetch raw /models data or already-normalised models. */
  fetch: (signal?: AbortSignal) => Promise<unknown>;
  /** Default context window when the endpoint advertises none. */
  fallbackContext?: number;
}

function cacheFile(baseUrl: string): string {
  const digest = createHash("sha256").update(baseUrl).digest("hex").slice(0, 16);
  return path.join(dataDir(), "models", `${digest}.json`);
}

function normalise(payload: unknown, options: ModelRegistryOptions): ModelInfo[] {
  if (Array.isArray(payload) && payload.every((item) => item && typeof item === "object" && "capabilities" in item)) {
    return payload as ModelInfo[];
  }
  return parseModelsPayload(payload, {
    provider: options.provider,
    source: "network",
    fetchedAt: Date.now(),
  });
}

export class ModelRegistry {
  private options: ModelRegistryOptions;
  private byId = new Map<string, ModelInfo>();
  private loadedAt = 0;
  private loading: Promise<ModelInfo[]> | undefined;
  private source: "cache" | "network" | "empty" = "empty";

  constructor(options: ModelRegistryOptions) {
    this.options = options;
    const cached = this.readCache();
    if (cached) {
      this.setModels(cached.models, "cache");
      this.loadedAt = cached.fetchedAt;
    }
  }

  get baseUrl(): string {
    return this.options.baseUrl;
  }

  get lastSource(): "cache" | "network" | "empty" {
    return this.source;
  }

  get size(): number {
    return this.byId.size;
  }

  list(): ModelInfo[] {
    return [...this.byId.values()];
  }

  get(id: string): ModelInfo | undefined {
    const direct = this.byId.get(id);
    if (direct) return direct;
    // Some endpoints drop the vendor prefix; accept a unique suffix match.
    const matches = [...this.byId.values()].filter((model) => model.id.endsWith(`/${id}`));
    return matches.length === 1 ? matches[0] : undefined;
  }

  setModels(models: ModelInfo[], source: ModelInfo["source"] = "network"): void {
    this.byId.clear();
    for (const model of models) {
      this.byId.set(model.id, { ...model, source: model.source ?? source });
    }
    this.source = source === "cache" ? "cache" : "network";
  }

  contextWindow(id: string): number | undefined {
    return this.get(id)?.contextWindow ?? this.options.fallbackContext;
  }

  pricing(id: string): Pricing | undefined {
    return this.get(id)?.pricing;
  }

  supports(id: string, capability: ModelCapability): boolean {
    return hasCapability(this.get(id), capability);
  }

  maxOutputTokens(id: string): number | undefined {
    return this.get(id)?.maxOutputTokens;
  }

  /** Return cached models when fresh; otherwise fetch. Explicit force bypasses the TTL. */
  async load(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<ModelInfo[]> {
    const fresh = this.loadedAt > 0 && Date.now() - this.loadedAt < TTL_MS;
    if (!options.force && fresh && this.byId.size > 0) return this.list();
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const payload = await this.options.fetch(options.signal);
        const models = normalise(payload, this.options);
        if (models.length > 0) {
          this.setModels(models, "network");
          this.loadedAt = Date.now();
          this.writeCache();
        }
        return this.list();
      } finally {
        this.loading = undefined;
      }
    })();
    return this.loading;
  }

  private readCache(): CachePayload | undefined {
    try {
      const file = cacheFile(this.options.baseUrl);
      if (!existsSync(file)) return undefined;
      const raw = JSON.parse(readFileSync(file, "utf8")) as CachePayload;
      if (
        raw &&
        raw.version === CACHE_VERSION &&
        raw.baseUrl === this.options.baseUrl &&
        Array.isArray(raw.models) &&
        typeof raw.fetchedAt === "number"
      ) {
        return raw;
      }
    } catch {
      // A missing or corrupt cache is a miss.
    }
    return undefined;
  }

  private writeCache(): void {
    try {
      const file = cacheFile(this.options.baseUrl);
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const payload: CachePayload = {
        version: CACHE_VERSION,
        baseUrl: this.options.baseUrl,
        fetchedAt: this.loadedAt,
        models: this.list(),
      };
      writeFileSync(file, JSON.stringify(payload), { mode: 0o600 });
    } catch {
      // Caching is best-effort.
    }
  }
}

/** Compatibility helpers for callers that only need the old shape. */
export function toModelListing(models: ModelInfo[]): Array<{
  id: string;
  name?: string;
  context?: number;
  pricing?: Pricing;
}> {
  return models.map((model) => ({
    id: model.id,
    name: model.name,
    context: model.contextWindow,
    pricing: model.pricing,
  }));
}
