import type { Config, Pricing } from "./config.ts";
import type { ModelListing, Provider } from "./provider.ts";

/**
 * Resolves token pricing for the active model.
 *
 * Precedence: an explicit `config.pricing` always wins. Otherwise the
 * endpoint's `/models` response is cached in memory and consulted.
 */
export class PricingResolver {
  private config: Config;
  private provider: Provider;
  private cache = new Map<string, Pricing>();
  private loaded = false;
  private loading: Promise<void> | undefined;

  constructor(config: Config, provider: Provider) {
    this.config = config;
    this.provider = provider;
  }

  /** Synchronous lookup for display paths that must not block a turn. */
  cached(model: string): Pricing | undefined {
    return this.config.pricing ?? this.cache.get(model);
  }

  setModels(models: ModelListing[]): void {
    for (const model of models) {
      if (model.pricing) this.cache.set(model.id, model.pricing);
    }
    this.loaded = true;
  }

  async load(signal?: AbortSignal): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) {
      this.loading = this.fetchModels(signal).finally(() => {
        this.loading = undefined;
      });
    }
    await this.loading;
  }

  async resolve(model: string, signal?: AbortSignal): Promise<Pricing | undefined> {
    if (this.config.pricing) return this.config.pricing;
    if (!this.cache.has(model)) await this.load(signal);
    return this.cache.get(model);
  }

  private async fetchModels(signal?: AbortSignal): Promise<void> {
    try {
      const models = await this.provider.listModels(signal);
      this.setModels(models);
    } catch {
      // Pricing is optional. Leave the resolver unloaded so a later call can retry.
    }
  }
}
