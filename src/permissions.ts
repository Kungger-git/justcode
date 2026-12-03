import type { Config } from "./config.ts";

export type Decision = "allow" | "ask" | "deny";

/** Approval presets cycled with Shift+Tab in the TUI. */
export type PermissionModeName = "build" | "plan";

export class PermissionManager {
  private config: Config;
  private planMode: boolean;
  private sessionAllowed = new Set<string>();

  constructor(config: Config, planMode: boolean) {
    this.config = config;
    this.planMode = planMode;
  }

  setPlanMode(planMode: boolean): void {
    this.planMode = planMode;
  }

  isPlanMode(): boolean {
    return this.planMode;
  }

  mode(): PermissionModeName {
    return this.planMode ? "plan" : "build";
  }

  /** Switch modes by name. Returns false for an unknown mode. */
  setMode(mode: string): boolean {
    const normalized = mode.trim().toLowerCase().replace(/[_\s-]/g, "");
    if (normalized === "plan") {
      this.setPlanMode(true);
      return true;
    }
    if (
      normalized === "build" ||
      normalized === "default" ||
      normalized === "normal" ||
      normalized === "ask"
    ) {
      this.setPlanMode(false);
      return true;
    }
    return false;
  }

  decide(toolName: string, readOnly: boolean, planSafe = false): Decision {
    if (this.planMode && !readOnly && !planSafe) return "deny";
    if (this.sessionAllowed.has(toolName)) return "allow";
    if (this.config.yolo) return "allow";
    return this.config.permissions[toolName] ?? "ask";
  }

  allowForSession(toolName: string): void {
    this.sessionAllowed.add(toolName);
  }
}
