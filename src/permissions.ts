import type { Config } from "./config.ts";

export type Decision = "allow" | "ask" | "deny";

/** Broad approval presets cycled with Shift+Tab in the TUI. */
export type PermissionModeName = "default" | "acceptEdits" | "plan";

const FILE_WRITE_TOOLS = new Set(["write", "edit", "multiedit"]);

export class PermissionManager {
  private config: Config;
  private planMode: boolean;
  private acceptEdits: boolean;
  private sessionAllowed = new Set<string>();

  constructor(config: Config, planMode: boolean, acceptEdits = false) {
    this.config = config;
    this.planMode = planMode;
    this.acceptEdits = !planMode && acceptEdits;
  }

  setPlanMode(planMode: boolean): void {
    this.planMode = planMode;
    if (planMode) this.acceptEdits = false;
  }

  isPlanMode(): boolean {
    return this.planMode;
  }

  setAcceptEdits(acceptEdits: boolean): void {
    this.acceptEdits = acceptEdits;
    if (acceptEdits) this.planMode = false;
  }

  isAcceptEdits(): boolean {
    return this.acceptEdits;
  }

  mode(): PermissionModeName {
    if (this.planMode) return "plan";
    if (this.acceptEdits) return "acceptEdits";
    return "default";
  }

  /** Switch modes by name. Returns false for an unknown mode. */
  setMode(mode: string): boolean {
    const normalized = mode.trim().toLowerCase().replace(/[_\s-]/g, "");
    if (normalized === "plan") {
      this.setPlanMode(true);
      return true;
    }
    if (normalized === "acceptedits" || normalized === "accept") {
      this.setAcceptEdits(true);
      return true;
    }
    if (normalized === "default" || normalized === "normal" || normalized === "ask") {
      this.setPlanMode(false);
      this.setAcceptEdits(false);
      return true;
    }
    return false;
  }

  decide(toolName: string, readOnly: boolean): Decision {
    if (this.planMode && !readOnly) return "deny";
    if (this.sessionAllowed.has(toolName)) return "allow";
    if (this.config.yolo) return "allow";
    if (this.acceptEdits && FILE_WRITE_TOOLS.has(toolName)) return "allow";
    return this.config.permissions[toolName] ?? "ask";
  }

  allowForSession(toolName: string): void {
    this.sessionAllowed.add(toolName);
  }
}
