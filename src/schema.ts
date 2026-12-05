/**
 * Small JSON Schema validator for tool arguments.
 *
 * Tool schemas in justcode use a deliberately small subset of JSON Schema.
 * This validator covers that subset and reports paths so a model can repair
 * its own call without guessing which field was wrong.
 */

type Schema = Record<string, unknown>;

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function matchesType(value: unknown, type: string): boolean {
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeOf(value) === type;
}

function schemaTypes(schema: Schema): string[] | undefined {
  const type = schema.type;
  if (typeof type === "string") return [type];
  if (Array.isArray(type) && type.every((entry) => typeof entry === "string")) {
    return type as string[];
  }
  return undefined;
}

function validate(
  value: unknown,
  schema: Schema,
  path: string,
  issues: string[],
  depth: number,
): void {
  if (depth > 20) return;

  if (schema.anyOf !== undefined || schema.oneOf !== undefined) {
    const branches = (schema.anyOf ?? schema.oneOf) as unknown;
    if (Array.isArray(branches) && branches.length > 0) {
      const results = branches.map((branch) => {
        const branchIssues: string[] = [];
        if (branch && typeof branch === "object" && !Array.isArray(branch)) {
          validate(value, branch as Schema, path, branchIssues, depth + 1);
        }
        return branchIssues;
      });
      const ok = schema.oneOf
        ? results.filter((entry) => entry.length === 0).length === 1
        : results.some((entry) => entry.length === 0);
      if (!ok) {
        issues.push(`${path || "arguments"} does not match any allowed schema`);
      }
      return;
    }
  }

  if (schema.allOf !== undefined && Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      if (branch && typeof branch === "object" && !Array.isArray(branch)) {
        validate(value, branch as Schema, path, issues, depth + 1);
      }
    }
  }

  const types = schemaTypes(schema);
  if (types && types.length > 0 && !types.some((type) => matchesType(value, type))) {
    issues.push(`${path || "arguments"} must be ${types.join(" or ")}`);
    return;
  }

  if (schema.const !== undefined && value !== schema.const) {
    issues.push(`${path || "arguments"} must equal ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => Object.is(entry, value))) {
    issues.push(`${path || "arguments"} must be one of ${schema.enum.map((entry) => JSON.stringify(entry)).join(", ")}`);
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      issues.push(`${path || "arguments"} must be at least ${schema.minLength} characters`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      issues.push(`${path || "arguments"} must be at most ${schema.maxLength} characters`);
    }
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(value)) {
          issues.push(`${path || "arguments"} does not match ${schema.pattern}`);
        }
      } catch {
        // An invalid schema pattern should not fail the tool call.
      }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      issues.push(`${path || "arguments"} must be at least ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      issues.push(`${path || "arguments"} must be at most ${schema.maximum}`);
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      issues.push(`${path || "arguments"} must be greater than ${schema.exclusiveMinimum}`);
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      issues.push(`${path || "arguments"} must be less than ${schema.exclusiveMaximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      issues.push(`${path || "arguments"} must contain at least ${schema.minItems} items`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      issues.push(`${path || "arguments"} must contain at most ${schema.maxItems} items`);
    }
    if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
      value.forEach((entry, index) => {
        validate(entry, schema.items as Schema, `${path}[${index}]`, issues, depth + 1);
      });
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const properties =
      schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, unknown>)
        : {};
    const required = Array.isArray(schema.required)
      ? schema.required.filter((entry): entry is string => typeof entry === "string")
      : [];
    for (const key of required) {
      if (!(key in record)) {
        issues.push(`${path ? `${path}.` : ""}${key} is required`);
      }
    }
    for (const [key, entry] of Object.entries(record)) {
      const child = properties[key];
      const childPath = path ? `${path}.${key}` : key;
      if (child && typeof child === "object" && !Array.isArray(child)) {
        validate(entry, child as Schema, childPath, issues, depth + 1);
      } else if (schema.additionalProperties === false) {
        issues.push(`${childPath} is not allowed`);
      } else if (
        schema.additionalProperties &&
        typeof schema.additionalProperties === "object" &&
        !Array.isArray(schema.additionalProperties)
      ) {
        validate(entry, schema.additionalProperties as Schema, childPath, issues, depth + 1);
      }
    }
  }
}

/** Return human-readable validation issues; an empty array means valid. */
export function validateValue(value: unknown, schema: Record<string, unknown>): string[] {
  const issues: string[] = [];
  validate(value, schema, "", issues, 0);
  return issues;
}

export function validateToolArguments(
  args: unknown,
  schema: Record<string, unknown> | undefined,
): string[] {
  if (!schema) return [];
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return ["arguments must be a JSON object"];
  }
  return validateValue(args, schema);
}
