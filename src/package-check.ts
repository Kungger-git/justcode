import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import type { Config } from "./config.ts";

export type PackageEcosystem =
  | "npm"
  | "pypi"
  | "cargo"
  | "go"
  | "gem"
  | "composer"
  | "nuget";

export interface InstallRequest {
  ecosystem: PackageEcosystem;
  name: string;
  spec: string;
  manager: string;
}

export interface PackageCheckResult {
  blocked: boolean;
  text: string;
  warning?: string;
  missing: string[];
  checked: string[];
  undeclared: string[];
}

export interface PackageCheckOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

interface CacheEntry {
  exists: boolean;
  at: number;
}

const DEFAULT_REGISTRIES: Record<PackageEcosystem, string> = {
  npm: "https://registry.npmjs.org",
  pypi: "https://pypi.org",
  cargo: "https://crates.io",
  go: "https://proxy.golang.org",
  gem: "https://rubygems.org",
  composer: "https://repo.packagist.org",
  nuget: "https://api.nuget.org/v3-flatcontainer",
};

const cache = new Map<string, CacheEntry>();

export function clearPackageCache(): void {
  cache.clear();
}

function emptyResult(): PackageCheckResult {
  return { blocked: false, text: "", missing: [], checked: [], undeclared: [] };
}

function splitCommands(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: string | undefined;
  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    if (quote) {
      current += character;
      if (character === "\\" && index + 1 < command.length) {
        current += command[++index];
      } else if (character === quote) {
        quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      current += character;
      continue;
    }
    if (
      character === ";" ||
      (character === "&" && command[index + 1] === "&") ||
      (character === "|" && command[index + 1] === "|")
    ) {
      parts.push(current);
      current = "";
      if (character !== ";") index++;
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

function tokenize(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | undefined;
  const push = () => {
    if (current.length > 0) tokens.push(current);
    current = "";
  };
  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    if (quote) {
      if (character === "\\" && index + 1 < command.length) {
        current += command[++index];
      } else if (character === quote) {
        quote = undefined;
      } else {
        current += character;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      push();
      continue;
    }
    current += character;
  }
  push();
  return tokens;
}

function stripVersion(spec: string, scoped: boolean): string {
  if (scoped) {
    const secondAt = spec.indexOf("@", 1);
    return secondAt === -1 ? spec : spec.slice(0, secondAt);
  }
  const at = spec.indexOf("@");
  return at <= 0 ? spec : spec.slice(0, at);
}

function npmName(spec: string): string {
  const scoped = spec.startsWith("@");
  const withoutExtras = spec.replace(/\[.*$/, "");
  return stripVersion(withoutExtras, scoped);
}

function pythonName(spec: string): string {
  return spec
    .replace(/\[.*$/, "")
    .split(/[<>=!~; ]/)[0]
    .trim();
}

function isLocalSpec(spec: string): boolean {
  return (
    spec === "." ||
    spec === ".." ||
    spec.startsWith("./") ||
    spec.startsWith("../") ||
    spec.startsWith("/") ||
    spec.startsWith("~/") ||
    spec.startsWith("file:") ||
    spec.startsWith("link:") ||
    spec.startsWith("workspace:") ||
    spec.startsWith("git+") ||
    spec.startsWith("http://") ||
    spec.startsWith("https://")
  );
}

function packageArgs(tokens: string[], start: number): string[] {
  const values: string[] = [];
  for (let index = start; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "-e" || token === "--editable" || token === "-r" || token === "--requirement") {
      index++;
      continue;
    }
    if (token.startsWith("-")) continue;
    values.push(token);
  }
  return values;
}

function addRequest(
  requests: InstallRequest[],
  ecosystem: PackageEcosystem,
  manager: string,
  raw: string,
  normalize: (value: string) => string,
): void {
  if (!raw || isLocalSpec(raw)) return;
  const name = normalize(raw);
  if (!name || isLocalSpec(name)) return;
  requests.push({ ecosystem, name, spec: raw, manager });
}

/** Extract package installs from a shell command. */
export function parseInstallCommand(command: string): InstallRequest[] {
  const requests: InstallRequest[] = [];
  for (const segment of splitCommands(command)) {
    let tokens = tokenize(segment);
    while (tokens[0] === "sudo" || tokens[0] === "command") tokens = tokens.slice(1);
    while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] ?? "")) tokens = tokens.slice(1);
    if (tokens.length === 0) continue;

    const [first, second, third] = tokens;
    if (first === "npm" && (second === "install" || second === "i" || second === "add")) {
      for (const raw of packageArgs(tokens, 2)) addRequest(requests, "npm", "npm", raw, npmName);
    } else if (first === "pnpm" && (second === "add" || second === "install")) {
      for (const raw of packageArgs(tokens, 2)) addRequest(requests, "npm", "pnpm", raw, npmName);
    } else if (first === "yarn" && second === "add") {
      for (const raw of packageArgs(tokens, 2)) addRequest(requests, "npm", "yarn", raw, npmName);
    } else if (first === "bun" && (second === "add" || second === "install")) {
      for (const raw of packageArgs(tokens, 2)) addRequest(requests, "npm", "bun", raw, npmName);
    } else if ((first === "pip" || first === "pip3") && second === "install") {
      for (const raw of packageArgs(tokens, 2)) addRequest(requests, "pypi", first, raw, pythonName);
    } else if (
      (first === "python" || first === "python3") &&
      second === "-m" &&
      third === "pip" &&
      tokens[3] === "install"
    ) {
      for (const raw of packageArgs(tokens, 4)) addRequest(requests, "pypi", first, raw, pythonName);
    } else if (first === "uv" && second === "pip" && third === "install") {
      for (const raw of packageArgs(tokens, 3)) addRequest(requests, "pypi", "uv", raw, pythonName);
    } else if (first === "poetry" && second === "add") {
      for (const raw of packageArgs(tokens, 2)) addRequest(requests, "pypi", "poetry", raw, pythonName);
    } else if (first === "cargo" && second === "add") {
      for (const raw of packageArgs(tokens, 2)) {
        addRequest(requests, "cargo", "cargo", raw, (value) => value.split("@")[0]);
      }
    } else if (first === "go" && second === "get") {
      for (const raw of packageArgs(tokens, 2)) {
        addRequest(requests, "go", "go", raw, (value) => value.split("@")[0]);
      }
    } else if (first === "gem" && second === "install") {
      for (const raw of packageArgs(tokens, 2)) {
        addRequest(requests, "gem", "gem", raw, (value) => value.split(":")[0]);
      }
    } else if (first === "composer" && second === "require") {
      for (const raw of packageArgs(tokens, 2)) addRequest(requests, "composer", "composer", raw, (value) => value.split(":")[0]);
    } else if (first === "dotnet" && second === "add" && third === "package") {
      for (const raw of packageArgs(tokens, 3)) addRequest(requests, "nuget", "dotnet", raw, (value) => value.split("@")[0]);
    }
  }

  const seen = new Set<string>();
  return requests.filter((request) => {
    const key = `${request.ecosystem}:${request.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function registryUrl(
  request: InstallRequest,
  config: Config,
): string {
  const base = (config.packageCheck.registries[request.ecosystem] ?? DEFAULT_REGISTRIES[request.ecosystem]).replace(/\/+$/, "");
  switch (request.ecosystem) {
    case "npm":
      return `${base}/${request.name.startsWith("@") ? request.name.replace("/", "%2F") : encodeURIComponent(request.name)}`;
    case "pypi":
      return `${base}/pypi/${encodeURIComponent(request.name)}/json`;
    case "cargo":
      return `${base}/api/v1/crates/${encodeURIComponent(request.name)}`;
    case "go":
      return `${base}/${request.name.replace(/^\/+/, "")}/@v/list`;
    case "gem":
      return `${base}/api/v1/gems/${encodeURIComponent(request.name)}.json`;
    case "composer":
      return `${base}/p2/${request.name}.json`;
    case "nuget":
      return `${base}/${request.name.toLowerCase()}/index.json`;
  }
}

function timeoutSignal(ms: number, signal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Package registry request timed out.")), ms);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

/** Query a registry and cache the result. */
export async function packageExists(
  request: InstallRequest,
  config: Config,
  options: PackageCheckOptions = {},
): Promise<boolean | undefined> {
  const key = `${request.ecosystem}:${request.name}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < config.packageCheck.cacheTtlMs) {
    return cached.exists;
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeout = timeoutSignal(config.packageCheck.timeoutMs, options.signal);
  try {
    const response = await fetchImpl(registryUrl(request, config), {
      signal: timeout.signal,
      headers: { "user-agent": "justcode package check" },
    });
    if (response.status === 404) {
      cache.set(key, { exists: false, at: Date.now() });
      return false;
    }
    if (response.ok) {
      cache.set(key, { exists: true, at: Date.now() });
      return true;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    timeout.cleanup();
  }
}

export async function checkInstallCommand(
  command: string,
  config: Config,
  options: PackageCheckOptions = {},
): Promise<PackageCheckResult> {
  if (!config.packageCheck.enabled) return emptyResult();
  const requests = parseInstallCommand(command);
  if (requests.length === 0) return emptyResult();

  const missing: string[] = [];
  const checked: string[] = [];
  const unknown: string[] = [];
  for (const request of requests) {
    const exists = await packageExists(request, config, options);
    if (exists === true) checked.push(`${request.name} (${request.ecosystem})`);
    else if (exists === false) missing.push(`${request.name} (${request.ecosystem})`);
    else unknown.push(`${request.name} (${request.ecosystem})`);
  }

  const blockedMissing = missing.length > 0 && config.packageCheck.installMode === "block";
  const blockedUnknown = unknown.length > 0 && config.packageCheck.onNetworkError === "block";
  const blocked = blockedMissing || blockedUnknown;
  const lines: string[] = [];
  if (missing.length > 0) {
    lines.push(`Package registry did not find: ${missing.join(", ")}.`);
  }
  if (unknown.length > 0) {
    lines.push(`Could not verify: ${unknown.join(", ")}.`);
  }
  if (blocked) {
    lines.push("The install command was not run.");
  } else if (lines.length > 0) {
    lines.push("Continuing because the package check is advisory.");
  }
  return {
    blocked,
    text: lines.join(" "),
    warning: !blocked && lines.length > 0 ? lines.join(" ") : undefined,
    missing,
    checked,
    undeclared: [],
  };
}

interface ImportRef {
  packageName: string;
  raw: string;
}

function jsPackageRoot(specifier: string): string | undefined {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.includes(":") ||
    specifier.startsWith("node:")
  ) {
    return undefined;
  }
  if (builtinModules.includes(specifier)) return undefined;
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined;
  return parts[0];
}

function extractJsImports(content: string): ImportRef[] {
  const refs: ImportRef[] = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      const root = jsPackageRoot(match[1]);
      if (root) refs.push({ packageName: root, raw: match[1] });
    }
  }
  return refs;
}

const PYTHON_BUILTINS = new Set([
  "abc", "argparse", "asyncio", "base64", "collections", "contextlib", "copy", "csv",
  "dataclasses", "datetime", "decimal", "enum", "functools", "glob", "hashlib", "heapq",
  "html", "http", "importlib", "inspect", "io", "itertools", "json", "logging", "math",
  "multiprocessing", "os", "pathlib", "pickle", "queue", "random", "re", "shutil",
  "signal", "socket", "sqlite3", "ssl", "statistics", "string", "subprocess", "sys",
  "tempfile", "textwrap", "threading", "time", "traceback", "typing", "unittest", "urllib",
  "uuid", "warnings", "weakref", "xml", "zipfile", "zlib",
]);

function extractPythonImports(content: string): ImportRef[] {
  const refs: ImportRef[] = [];
  for (const line of content.split(/\r?\n/)) {
    const from = /^\s*from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(line);
    if (from && !from[1].startsWith(".")) {
      refs.push({ packageName: from[1].split(".")[0], raw: from[1] });
      continue;
    }
    const direct = /^\s*import\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*)/.exec(line);
    if (direct) {
      for (const entry of direct[1].split(",")) {
        const name = entry.trim().split(".")[0];
        if (name) refs.push({ packageName: name, raw: name });
      }
    }
  }
  return refs.filter((ref) => !PYTHON_BUILTINS.has(ref.packageName));
}

function extractRustImports(content: string): ImportRef[] {
  const refs: ImportRef[] = [];
  for (const match of content.matchAll(/^\s*(?:pub\s+)?use\s+([A-Za-z_]\w*)::/gm)) {
    if (!["crate", "self", "super", "std", "core", "alloc"].includes(match[1])) {
      refs.push({ packageName: match[1], raw: match[1] });
    }
  }
  for (const match of content.matchAll(/^\s*extern\s+crate\s+([A-Za-z_]\w*)/gm)) {
    if (match[1] !== "std") refs.push({ packageName: match[1], raw: match[1] });
  }
  return refs;
}

function extractGoImports(content: string): ImportRef[] {
  const refs: ImportRef[] = [];
  const add = (value: string) => {
    const clean = value.trim().replace(/^[.\w]+\s+/, "").replace(/^"|"$/g, "");
    if (!clean) return;
    const first = clean.split("/")[0];
    if (!first.includes(".")) return;
    refs.push({ packageName: clean, raw: clean });
  };
  for (const match of content.matchAll(/^\s*import\s+\(\s*([\s\S]*?)\s*\)/gm)) {
    for (const line of match[1].split(/\r?\n/)) {
      const quoted = /"([^"]+)"/.exec(line);
      if (quoted) add(quoted[1]);
    }
  }
  for (const match of content.matchAll(/^\s*import\s+(?:[.\w]+\s+)?"([^"]+)"/gm)) {
    add(match[1]);
  }
  return refs;
}

export function extractImports(file: string, content: string): ImportRef[] {
  const extension = path.extname(file).toLowerCase();
  let refs: ImportRef[] = [];
  if ([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts"].includes(extension)) {
    refs = extractJsImports(content);
  } else if (extension === ".py") {
    refs = extractPythonImports(content);
  } else if (extension === ".rs") {
    refs = extractRustImports(content);
  } else if (extension === ".go") {
    refs = extractGoImports(content);
  }
  const seen = new Set<string>();
  return refs.filter((ref) => {
    if (seen.has(ref.packageName)) return false;
    seen.add(ref.packageName);
    return true;
  });
}

function readIfPresent(file: string): string | undefined {
  try {
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

function normalizePackageName(value: string): string {
  return value.toLowerCase().replace(/_/g, "-");
}

function declaredJs(cwd: string, name: string): boolean {
  const text = readIfPresent(path.join(cwd, "package.json"));
  if (!text) return false;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      const deps = parsed[field];
      if (deps && typeof deps === "object" && !Array.isArray(deps) && name in (deps as Record<string, unknown>)) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

function declaredPython(cwd: string, name: string): boolean {
  const wanted = normalizePackageName(name);
  const files = ["pyproject.toml", "requirements.txt", "requirements-dev.txt", "setup.py", "setup.cfg", "Pipfile"];
  for (const file of files) {
    const text = readIfPresent(path.join(cwd, file));
    if (!text) continue;
    for (const line of text.split(/\r?\n/)) {
      const candidate = line.trim().replace(/^["']|["'],?$/g, "");
      if (!candidate || candidate.startsWith("#")) continue;
      const parsed = pythonName(candidate);
      if (parsed && normalizePackageName(parsed) === wanted) return true;
    }
  }
  return false;
}

function cargoSections(text: string): string[] {
  const sections: string[] = [];
  let current = "";
  let inDeps = false;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]/.exec(line);
    if (header) {
      if (inDeps) sections.push(current);
      current = "";
      inDeps = /dependencies$/.test(header[1].trim());
      continue;
    }
    if (inDeps) current += `${line}\n`;
  }
  if (inDeps) sections.push(current);
  return sections;
}

function declaredRust(cwd: string, name: string): boolean {
  const text = readIfPresent(path.join(cwd, "Cargo.toml"));
  if (!text) return false;
  const wanted = name.replace(/-/g, "_");
  for (const section of cargoSections(text)) {
    for (const line of section.split(/\r?\n/)) {
      const match = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (match && match[1].replace(/-/g, "_") === wanted) return true;
    }
  }
  return false;
}

function goModule(cwd: string): string | undefined {
  const text = readIfPresent(path.join(cwd, "go.mod"));
  const match = text ? /^\s*module\s+(\S+)/m.exec(text) : null;
  return match?.[1];
}

function declaredGo(cwd: string, name: string): boolean {
  const text = readIfPresent(path.join(cwd, "go.mod"));
  if (!text) return false;
  return new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+v`, "m").test(text);
}

function localModule(cwd: string, name: string): boolean {
  return (
    existsSync(path.join(cwd, "node_modules", name, "package.json")) ||
    existsSync(path.join(cwd, `${name}.py`)) ||
    existsSync(path.join(cwd, name, "__init__.py")) ||
    existsSync(path.join(cwd, "src", `${name}.rs`)) ||
    existsSync(path.join(cwd, name))
  );
}

function ecosystemForFile(file: string): PackageEcosystem | undefined {
  const extension = path.extname(file).toLowerCase();
  if ([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts"].includes(extension)) return "npm";
  if (extension === ".py") return "pypi";
  if (extension === ".rs") return "cargo";
  if (extension === ".go") return "go";
  return undefined;
}

function declared(cwd: string, ecosystem: PackageEcosystem, name: string): boolean {
  switch (ecosystem) {
    case "npm":
      return declaredJs(cwd, name);
    case "pypi":
      return declaredPython(cwd, name);
    case "cargo":
      return declaredRust(cwd, name);
    case "go":
      return declaredGo(cwd, name);
    default:
      return false;
  }
}

async function importStatus(
  cwd: string,
  ecosystem: PackageEcosystem,
  name: string,
  config: Config,
  options: PackageCheckOptions,
): Promise<"declared" | "installed" | "undeclared" | "missing" | "unknown" | "skip"> {
  if (ecosystem === "go") {
    const module = goModule(cwd);
    if (module && name.startsWith(module)) return "skip";
  }
  if (localModule(cwd, name)) return "installed";
  if (declared(cwd, ecosystem, name)) return "declared";
  const exists = await packageExists({ ecosystem, name, spec: name, manager: "import" }, config, options);
  if (exists === true) return "undeclared";
  if (exists === false) return "missing";
  return "unknown";
}

/** Check imports newly added by an edit against manifests and registries. */
export async function checkImports(
  file: string,
  previous: string,
  next: string,
  config: Config,
  cwd: string,
  options: PackageCheckOptions = {},
): Promise<PackageCheckResult> {
  if (!config.packageCheck.enabled) return emptyResult();
  const ecosystem = ecosystemForFile(file);
  if (!ecosystem) return emptyResult();
  const before = new Set(extractImports(file, previous).map((ref) => ref.packageName));
  const added = extractImports(file, next).filter((ref) => !before.has(ref.packageName));
  if (added.length === 0) return emptyResult();

  const missing: string[] = [];
  const undeclared: string[] = [];
  const unknown: string[] = [];
  const checked: string[] = [];
  for (const ref of added) {
    const status = await importStatus(cwd, ecosystem, ref.packageName, config, options);
    if (status === "missing") missing.push(`${ref.packageName} (${ecosystem})`);
    else if (status === "undeclared") undeclared.push(`${ref.packageName} (${ecosystem})`);
    else if (status === "unknown") unknown.push(`${ref.packageName} (${ecosystem})`);
    else if (status !== "skip") checked.push(`${ref.packageName} (${ecosystem})`);
  }

  const blockedMissing = missing.length > 0 && config.packageCheck.importMode === "block";
  const blockedUnknown = unknown.length > 0 && config.packageCheck.onNetworkError === "block";
  const blocked = blockedMissing || blockedUnknown;
  const lines: string[] = [];
  if (missing.length > 0) {
    lines.push(`Imports that do not exist in the registry: ${missing.join(", ")}.`);
  }
  if (undeclared.length > 0) {
    lines.push(`Packages that exist but are not declared in the manifest: ${undeclared.join(", ")}.`);
  }
  if (unknown.length > 0) {
    lines.push(`Could not verify: ${unknown.join(", ")}.`);
  }
  if (blocked) {
    lines.push("The edit was not written.");
  } else if (lines.length > 0) {
    lines.push("Continuing because the import check is advisory.");
  }
  return {
    blocked,
    text: lines.join(" "),
    warning: !blocked && lines.length > 0 ? lines.join(" ") : undefined,
    missing,
    checked,
    undeclared,
  };
}
