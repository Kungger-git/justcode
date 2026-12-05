import type { BudgetManager } from "./budget.ts";
import type { Config, CriticConfig } from "./config.ts";
import { differentModelFamily, sameModelFamily } from "./model-family.ts";
import { callJsonModel, createSideProvider, stringList } from "./side-model.ts";
import type { Provider } from "./provider.ts";

export type CriticSeverity = "low" | "medium" | "high";

export interface CriticFinding {
  severity: CriticSeverity;
  issue: string;
  suggestion: string;
}

export interface CriticResult {
  verdict: "pass" | "revise";
  findings: CriticFinding[];
  raw?: string;
}

export interface PlanCritiqueInput {
  request: string;
  plan: string;
  context?: string;
}

export interface TestCritiqueInput {
  request?: string;
  output: string;
  files: string[];
  failed: boolean;
  context?: string;
}

const SYSTEM_PROMPT = [
  "You are an independent critic reviewing another AI coding assistant.",
  "Be concrete and skeptical, but do not invent problems. Focus on correctness, missing requirements, unsafe assumptions, and missing verification.",
  "Return ONLY a JSON object with this shape:",
  '{"verdict":"pass"|"revise","findings":[{"severity":"low"|"medium"|"high","issue":"...","suggestion":"..."}]}',
  "Use an empty findings array when the work is sound.",
].join("\n");

function normalizeSeverity(value: unknown): CriticSeverity {
  return value === "low" || value === "high" ? value : "medium";
}

function parseResult(raw: Record<string, unknown>, text: string): CriticResult {
  const rawFindings = Array.isArray(raw.findings) ? raw.findings : [];
  const findings: CriticFinding[] = [];
  for (const entry of rawFindings) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const finding = entry as Record<string, unknown>;
    const issue = typeof finding.issue === "string" ? finding.issue.trim() : "";
    if (!issue) continue;
    findings.push({
      severity: normalizeSeverity(finding.severity),
      issue,
      suggestion:
        typeof finding.suggestion === "string" ? finding.suggestion.trim() : "",
    });
  }
  const verdict =
    raw.verdict === "revise" || findings.length > 0 ? "revise" : "pass";
  return { verdict, findings, raw: text };
}

export class Critic {
  private config: Config;
  private critic: CriticConfig;
  private budget?: BudgetManager;
  private onNotice?: (text: string) => void;
  private provider?: Provider;
  private model?: string;
  private warnedFamily = false;

  constructor(
    config: Config,
    budget?: BudgetManager,
    onNotice?: (text: string) => void,
  ) {
    this.config = config;
    this.critic = config.critic;
    this.budget = budget;
    this.onNotice = onNotice;
    if (this.enabled && this.critic.model) {
      this.model = this.critic.model;
      this.provider = createSideProvider(config, this.model, this.critic.profile);
    }
  }

  get enabled(): boolean {
    return this.critic.enabled && Boolean(this.critic.model);
  }

  get activeModel(): string | undefined {
    return this.model;
  }

  /** A critic on the same family is skipped unless explicitly allowed. */
  canReview(activeModel: string): boolean {
    if (!this.enabled) return false;
    if (!this.model) return false;
    if (this.critic.allowSameFamily) return true;
    if (sameModelFamily(activeModel, this.model)) {
      if (!this.warnedFamily) {
        this.warnedFamily = true;
        this.onNotice?.(
          `Critic skipped: ${this.model} is in the same family as ${activeModel}. ` +
            "Set critic.allowSameFamily to override.",
        );
      }
      return false;
    }
    return differentModelFamily(activeModel, this.model);
  }

  handles(checkpoint: "plan" | "tests"): boolean {
    return this.enabled && this.critic.on.includes(checkpoint);
  }

  shouldBlock(result: CriticResult | undefined): boolean {
    if (!result || this.critic.blockSeverity === "none") return false;
    if (this.critic.blockSeverity === "high") {
      return result.findings.some((finding) => finding.severity === "high");
    }
    return result.findings.some(
      (finding) => finding.severity === "medium" || finding.severity === "high",
    );
  }

  format(kind: "plan" | "tests", result: CriticResult): string {
    const heading =
      kind === "plan"
        ? "[Critic review of the plan]"
        : "[Critic review of the test checkpoint]";
    if (result.findings.length === 0) return `${heading}\nNo blocking issues found.`;
    return [
      heading,
      ...result.findings.map(
        (finding) =>
          `- ${finding.severity.toUpperCase()}: ${finding.issue}` +
          (finding.suggestion ? `\n  Suggested fix: ${finding.suggestion}` : ""),
      ),
    ].join("\n");
  }

  async reviewPlan(
    input: PlanCritiqueInput,
    activeModel: string,
    signal?: AbortSignal,
  ): Promise<CriticResult | undefined> {
    if (!this.handles("plan") || !this.canReview(activeModel)) return undefined;
    return this.review(
      "plan",
      [
        "Checkpoint: plan review.",
        `User request:\n${input.request}`,
        input.context ? `Repository context:\n${input.context}` : "",
        `Proposed plan:\n${input.plan}`,
        "Check that the plan directly satisfies the request and that verification is included.",
      ]
        .filter(Boolean)
        .join("\n\n"),
      signal,
    );
  }

  async reviewTests(
    input: TestCritiqueInput,
    activeModel: string,
    signal?: AbortSignal,
  ): Promise<CriticResult | undefined> {
    if (!this.handles("tests") || !this.canReview(activeModel)) return undefined;
    if (this.critic.tests === "failures" && !input.failed) return undefined;
    return this.review(
      "tests",
      [
        "Checkpoint: test review.",
        input.request ? `User request:\n${input.request}` : "",
        `Changed files:\n${input.files.length > 0 ? input.files.join("\n") : "(none reported)"}`,
        `Test result: ${input.failed ? "FAILED" : "passed"}`,
        `Test output:\n${input.output}`,
        input.context ? `Context:\n${input.context}` : "",
        "Check whether the tests actually verify the requested behavior and whether the failures point to a real defect.",
      ]
        .filter(Boolean)
        .join("\n\n"),
      signal,
    );
  }

  private async review(
    kind: "plan" | "tests",
    user: string,
    signal?: AbortSignal,
  ): Promise<CriticResult | undefined> {
    if (!this.provider || !this.model) return undefined;
    try {
      const raw = await callJsonModel({
        provider: this.provider,
        model: this.model,
        system: SYSTEM_PROMPT,
        user,
        maxTokens: Math.min(this.config.maxTokens, 2_000),
        timeoutMs: this.critic.timeoutMs,
        signal,
        budget: this.budget,
        purpose: `critic ${kind}`,
      });
      const result = parseResult(raw, JSON.stringify(raw));
      const summary = stringList(
        Array.isArray(raw.findings)
          ? (raw.findings as unknown[]).map((entry) =>
              entry && typeof entry === "object"
                ? (entry as Record<string, unknown>).issue
                : undefined,
            )
          : [],
      );
      if (summary.length > 0) {
        this.onNotice?.(`Critic (${kind}) found ${summary.length} issue${summary.length === 1 ? "" : "s"}.`);
      }
      return result;
    } catch (error) {
      this.onNotice?.(
        `Critic (${kind}) could not run: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }
}
