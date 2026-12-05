import type { Config, PermissionRule } from "./config.ts";

export type Decision = "allow" | "ask" | "deny";

/** Approval modes cycled with Shift+Tab in the TUI. */
export type PermissionModeName = "build" | "plan" | "auto";

export interface PermissionTarget {
  value: string;
  /** Shell commands are split so each segment can be checked separately. */
  segments?: string[];
}

const SHELL_SEPARATORS = /(?:&&|\|\||[;|\n])/;
const DANGEROUS = new Set([
  "rm",
  "sudo",
  "su",
  "chmod",
  "chown",
  "mkfs",
  "dd",
  "shutdown",
  "reboot",
  "kill",
  "pkill",
  "killall",
  "git",
  "curl",
  "wget",
  "ssh",
  "scp",
  "docker",
  "kubectl",
]);

/** The string a permission rule matches for a tool call. */
export function permissionTarget(
  toolName: string,
  args?: Record<string, unknown>,
): PermissionTarget | undefined {
  if (!args) return undefined;
  if (toolName === "bash" || toolName === "bash_kill") {
    const command = typeof args.command === "string" ? args.command.trim() : "";
    if (!command) return undefined;
    return {
      value: command,
      segments: command
        .split(SHELL_SEPARATORS)
        .map((segment) => segment.trim())
        .filter(Boolean),
    };
  }
  if (
    toolName === "write" ||
    toolName === "edit" ||
    toolName === "multiedit" ||
    toolName === "read" ||
    toolName === "ls"
  ) {
    const file =
      typeof args.path === "string" ? args.path.trim().replace(/\\/g, "/") : "";
    return file ? { value: file } : undefined;
  }
  if (toolName === "apply_patch") {
    const patch = typeof args.patch === "string" ? args.patch : "";
    const files = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) =>
      match[1].trim().replace(/\\/g, "/"),
    );
    return files.length > 0 ? { value: files.join(","), segments: files } : undefined;
  }
  if (toolName === "webfetch" && typeof args.url === "string") {
    return { value: args.url.trim() };
  }
  if (toolName === "task" && typeof args.description === "string") {
    return { value: args.description.trim() };
  }
  return undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Match a `*`/`?` pattern. Wildcards never cross shell control characters. */
export function matchesPermissionPattern(pattern: string, value: string): boolean {
  if (!pattern.includes("*") && !pattern.includes("?")) return pattern === value;
  const source = pattern
    .split("")
    .map((character) => {
      if (character === "*") return "[^\\n;|&]*";
      if (character === "?") return "[^\\n;|&]";
      return escapeRegExp(character);
    })
    .join("");
  try {
    return new RegExp(`^${source}$`).test(value);
  } catch {
    return false;
  }
}

function safeWildcard(pattern: string, target: PermissionTarget, any = false): boolean {
  const matches = (segment: string): boolean => {
    if (pattern.includes("*") && /[`$()]|>>?|</.test(segment)) return false;
    return matchesPermissionPattern(pattern, segment);
  };
  if (!target.segments || target.segments.length <= 1) {
    return matches(target.value);
  }
  // An allow rule only covers a multi-command line when every segment matches;
  // a deny rule matches as soon as any segment does.
  return any ? target.segments.some(matches) : target.segments.every(matches);
}

function ruleMatches(rule: PermissionRule, target: PermissionTarget | undefined): boolean {
  if (!target) return rule.pattern === undefined;
  if (rule.pattern === undefined) return true;
  return safeWildcard(rule.pattern, target, rule.mode === "deny");
}

function decisionForRules(
  rules: PermissionRule[],
  toolName: string,
  target: PermissionTarget | undefined,
): Decision | undefined {
  const matching = rules.filter(
    (rule) => rule.tool === toolName && ruleMatches(rule, target),
  );
  if (matching.some((rule) => rule.mode === "deny")) return "deny";
  if (matching.some((rule) => rule.mode === "allow")) return "allow";
  if (matching.some((rule) => rule.mode === "ask")) return "ask";
  return undefined;
}

interface SessionAllow {
  tool: string;
  pattern?: string;
}

/** Derive a narrow session rule from the call the user approved. */
export function sessionRuleFor(
  toolName: string,
  args?: Record<string, unknown>,
): SessionAllow {
  if (toolName === "bash") {
    const command = typeof args?.command === "string" ? args.command.trim() : "";
    if (!command) return { tool: toolName };
    if (/(?:&&|\|\||[;|\n])/.test(command) || /[`$()]/.test(command)) {
      return { tool: toolName, pattern: command };
    }
    const words = command.split(/\s+/).filter(Boolean);
    const head = words[0] ?? "";
    if (DANGEROUS.has(pathName(head))) {
      return { tool: toolName, pattern: command };
    }
    let prefix = head;
    const second = words[1];
    if (second && !second.startsWith("-")) prefix = `${head} ${second}`;
    return { tool: toolName, pattern: `${prefix}*` };
  }
  const target = permissionTarget(toolName, args);
  if (
    target &&
    (toolName === "write" ||
      toolName === "edit" ||
      toolName === "multiedit" ||
      toolName === "read" ||
      toolName === "webfetch")
  ) {
    return { tool: toolName, pattern: target.value };
  }
  return { tool: toolName };
}

function pathName(command: string): string {
  const parts = command.split(/[\\/]/);
  return parts[parts.length - 1] ?? command;
}

export function describeSessionRule(rule: SessionAllow): string {
  return rule.pattern === undefined ? rule.tool : `${rule.tool}(${rule.pattern})`;
}

export class PermissionManager {
  private config: Config;
  private planMode: boolean;
  private autoMode = false;
  private sessionAllowed: SessionAllow[] = [];

  constructor(config: Config, planMode: boolean, mode?: PermissionModeName) {
    this.config = config;
    this.planMode = planMode && mode !== "auto";
    this.autoMode = mode === "auto";
  }

  setPlanMode(planMode: boolean): void {
    this.planMode = planMode;
    if (planMode) this.autoMode = false;
  }

  isPlanMode(): boolean {
    return this.planMode;
  }

  isAutoMode(): boolean {
    return this.autoMode;
  }

  setAutoMode(auto: boolean): void {
    this.autoMode = auto;
    if (auto) this.planMode = false;
  }

  mode(): PermissionModeName {
    if (this.planMode) return "plan";
    if (this.autoMode) return "auto";
    return "build";
  }

  /** Switch modes by name. Returns false for an unknown mode. */
  setMode(mode: string): boolean {
    const normalized = mode.trim().toLowerCase().replace(/[_\s-]/g, "");
    if (normalized === "plan") {
      this.setPlanMode(true);
      return true;
    }
    if (normalized === "auto" || normalized === "autoapprove" || normalized === "autoapproval") {
      this.setAutoMode(true);
      return true;
    }
    if (
      normalized === "build" ||
      normalized === "default" ||
      normalized === "normal" ||
      normalized === "ask"
    ) {
      this.setAutoMode(false);
      this.setPlanMode(false);
      return true;
    }
    return false;
  }

  decide(
    toolName: string,
    readOnly: boolean,
    planSafe = false,
    args?: Record<string, unknown>,
  ): Decision {
    if (this.planMode && !readOnly && !planSafe) return "deny";
    const target = permissionTarget(toolName, args);
    const rules: PermissionRule[] = [
      ...this.config.permissionRules,
      ...this.sessionAllowed.map((rule) => ({
        tool: rule.tool,
        pattern: rule.pattern,
        mode: "allow" as const,
      })),
    ];
    const ruled = decisionForRules(rules, toolName, target);
    if (ruled === "deny") return "deny";
    if (ruled === "allow") return "allow";
    if (this.config.yolo) return "allow";
    const configured = this.config.permissions[toolName];
    if (configured === "deny") return "deny";
    if (configured === "allow") return "allow";
    if (ruled === "ask") return "ask";
    if (configured) return configured;
    // Read-only tools are safe to run without prompting. This includes MCP
    // tools annotated readOnly and the lazily activated tool_search helper.
    return readOnly ? "allow" : "ask";
  }

  /** Remember the approved action for the rest of this session. */
  allowForSession(toolName: string, args?: Record<string, unknown>): SessionAllow {
    const rule = sessionRuleFor(toolName, args);
    const duplicate = this.sessionAllowed.some(
      (existing) => existing.tool === rule.tool && existing.pattern === rule.pattern,
    );
    if (!duplicate) this.sessionAllowed.push(rule);
    return rule;
  }

  sessionRules(): SessionAllow[] {
    return [...this.sessionAllowed];
  }

  clearSessionRules(): void {
    this.sessionAllowed = [];
  }
}
