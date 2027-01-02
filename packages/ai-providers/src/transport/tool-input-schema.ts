import type Anthropic from "@anthropic-ai/sdk";
import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import { isRecord } from "../messages-protocol/messages-content";

const toolInputSchemaCache = new WeakMap<
  object,
  Anthropic.Beta.Messages.BetaTool.InputSchema
>();

const transformedJsonSchemaCache = new WeakMap<
  object,
  ReturnType<typeof transformJSONSchema>
>();

export function cachedTransformJSONSchema(
  schema: Record<string, unknown>,
): ReturnType<typeof transformJSONSchema> {
  const cached = transformedJsonSchemaCache.get(schema);
  if (cached) return cached;
  const transformed = transformJSONSchema(schema);
  transformedJsonSchemaCache.set(schema, transformed);
  return transformed;
}

const SCHEMA_COMBINATORS = ["allOf", "anyOf", "oneOf"] as const;

function mergeProperty(left: unknown, right: unknown): unknown {
  if (left === undefined) return right;
  if (JSON.stringify(left) === JSON.stringify(right)) return left;
  return { anyOf: [left, right] };
}

/**
 * A tool's input schema as every model API reads it. The Messages API rejects
 * `allOf`, `anyOf` and `oneOf` at the top level, and other routes show the
 * model a tool with no typed fields, so it sent a list of ids as text. The
 * app's tools use them for conditional requirements (pointer: drag needs endX and
 * endY) and for alternative argument shapes. They become one object schema
 * holding every alternative's properties, required where every alternative
 * requires them, and the original rule is stated in the schema description.
 * The model's input keeps the app's own object shape, and the tool still
 * validates it and answers with its error when a rule is broken.
 */
export function toolInputSchema(
  parameters: unknown,
): Anthropic.Beta.Messages.BetaTool.InputSchema {
  if (!isRecord(parameters)) return { type: "object", properties: {} };
  const cached = toolInputSchemaCache.get(parameters);
  if (cached) return cached;
  if (!SCHEMA_COMBINATORS.some((key) => key in parameters)) {
    const result = parameters as Anthropic.Beta.Messages.BetaTool.InputSchema;
    toolInputSchemaCache.set(parameters, result);
    return result;
  }
  const { allOf, anyOf, oneOf, ...rest } = parameters;
  const properties: Record<string, unknown> = isRecord(rest.properties)
    ? { ...rest.properties }
    : {};
  const required = new Set(
    Array.isArray(rest.required)
      ? rest.required.filter((key): key is string => typeof key === "string")
      : [],
  );
  const addProperties = (entry: Record<string, unknown>) => {
    if (isRecord(entry.properties))
      for (const [key, value] of Object.entries(entry.properties))
        properties[key] = mergeProperty(properties[key], value);
  };
  const requiredOf = (entry: Record<string, unknown>) =>
    Array.isArray(entry.required)
      ? entry.required.filter((key): key is string => typeof key === "string")
      : [];
  // Every allOf entry applies; an unconditional one is merged in whole.
  for (const entry of Array.isArray(allOf) ? allOf : []) {
    if (!isRecord(entry) || "if" in entry || "not" in entry) continue;
    addProperties(entry);
    for (const key of requiredOf(entry)) required.add(key);
  }
  // One alternative applies: offer every alternative's properties, and
  // require only what all of them require.
  for (const alternatives of [anyOf, oneOf]) {
    if (!Array.isArray(alternatives) || alternatives.length === 0) continue;
    const entries = alternatives.filter(isRecord);
    for (const entry of entries) addProperties(entry);
    const shared = entries
      .map((entry) => new Set(requiredOf(entry)))
      .reduce<Set<string> | null>(
        (common, next) =>
          common === null
            ? next
            : new Set([...common].filter((key) => next.has(key))),
        null,
      );
    for (const key of shared ?? []) required.add(key);
  }
  const rule = Object.fromEntries(
    (
      [
        ["allOf", allOf],
        ["anyOf", anyOf],
        ["oneOf", oneOf],
      ] as const
    ).filter(([, value]) => value !== undefined),
  );
  const description = [
    typeof rest.description === "string" ? rest.description : "",
    `The input must also satisfy this JSON Schema rule: ${JSON.stringify(rule)}`,
  ]
    .filter(Boolean)
    .join("\n");
  const result = {
    ...rest,
    type: "object",
    properties,
    ...(required.size > 0 ? { required: [...required] } : {}),
    description,
  } as Anthropic.Beta.Messages.BetaTool.InputSchema;
  toolInputSchemaCache.set(parameters, result);
  return result;
}
