import { SCENARIOS } from "./scenarios";
import type { Scenario } from "./types";

export function matchScenario(input: string): Scenario {
  const q = input.toLowerCase();
  let best: { scenario: Scenario; score: number } | null = null;

  for (const scenario of SCENARIOS) {
    for (const keyword of scenario.keywords) {
      if (!q.includes(keyword)) continue;
      const score = keyword.length;
      if (!best || score > best.score) best = { scenario, score };
    }
  }

  return best?.scenario ?? SCENARIOS[SCENARIOS.length - 1];
}
