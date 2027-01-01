import type { z } from "zod";
import {
  ProfileEditConflictError,
  type AppCommandDefinition,
} from "@nestor/contracts";
import { zodToJsonSchema } from "zod-to-json-schema";

import type {
  AssistantToolContext,
  AssistantToolDefinition,
  AssistantToolGroup,
  AssistantToolResult,
} from "../turns/tool-kit";
import { AssistantToolError } from "../turns/tool-kit";

type Catalog = Record<string, AppCommandDefinition>;

const HOST_MANAGED_PROFILE_COMMANDS = new Set([
  "patch_profile",
  "patch_profile_goals",
  "commit_profile_edits",
  "put_profile_draft",
  "upsert_profile_record",
  "remove_profile_record",
  "set_work_permissions",
]);

const HOST_MANAGED_SCHEMA_PROPERTIES = new Set([
  "expected",
  "expectedLists",
  "expectedRecords",
  "expectedWorkPermissions",
]);

const STRIPPED_SCHEMA_KEYS = new Set([
  "$schema",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "default",
]);

function isPlainNullSchema(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return keys.length === 1 && record.type === "null";
}

function isSimplePrimitiveSchema(
  value: unknown,
): value is Record<string, unknown> & { type: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.type === "string" &&
    ["string", "number", "integer", "boolean"].includes(record.type) &&
    !("enum" in record) &&
    !("const" in record) &&
    !("anyOf" in record) &&
    !("oneOf" in record) &&
    !("allOf" in record) &&
    !("pattern" in record)
  );
}

/**
 * Strips runtime-only Zod metadata (lengths/defaults) and collapses verbose
 * nullable primitive `anyOf` wrappers into compact `type: [T, "null"]` while
 * preserving strict objects, enums, unions, descriptions and numeric bounds.
 * Zod remains the exact runtime validator.
 */
function compactJsonSchemaNode(
  value: unknown,
  omitProperties?: ReadonlySet<string>,
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => compactJsonSchemaNode(entry, omitProperties));
  }
  if (!value || typeof value !== "object") return value;
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(input)) {
    if (STRIPPED_SCHEMA_KEYS.has(key)) continue;
    if (
      key === "properties" &&
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry)
    ) {
      const nextProps: Record<string, unknown> = {};
      for (const [propName, propSchema] of Object.entries(
        entry as Record<string, unknown>,
      )) {
        if (omitProperties?.has(propName)) continue;
        nextProps[propName] = compactJsonSchemaNode(propSchema, omitProperties);
      }
      out.properties = nextProps;
      continue;
    }
    if (key === "required" && Array.isArray(entry)) {
      const filtered = omitProperties
        ? entry.filter(
            (name): name is string =>
              typeof name === "string" && !omitProperties.has(name),
          )
        : entry;
      if (filtered.length > 0) out.required = filtered;
      continue;
    }
    out[key] = compactJsonSchemaNode(entry, omitProperties);
  }
  return compactNullablePrimitive(out);
}

/** An embedded tool schema needs no dialect declaration. Keep all of its
 * validation keywords, including closed objects and nullable enums. */
export function assistantToolParameters(
  input: z.ZodType<unknown, z.ZodTypeDef, unknown>,
  options?: { omitProperties?: ReadonlySet<string> },
): AssistantToolDefinition["parameters"] {
  const derived = compactJsonSchemaNode(
    zodToJsonSchema(input, {
      $refStrategy: "none",
    }),
    options?.omitProperties,
  ) as Record<string, unknown>;
  return {
    ...derived,
    type: "object",
    properties: (derived.properties ?? {}) as Record<string, unknown>,
  };
}

/** Schemas and descriptions come from the commands the screens call. */
export function assistantCommandTools<
  C extends Catalog,
  O extends { [K in keyof C]: unknown },
>(
  catalog: C,
  run: <K extends keyof C & string>(
    name: K,
    input: z.input<C[K]["input"]>,
  ) => O[K] | Promise<O[K]>,
  options: {
    group:
      | AssistantToolGroup
      | ((name: keyof C & string) => AssistantToolGroup);
    beforeRun?: (
      name: keyof C & string,
      input: unknown,
      context: AssistantToolContext,
    ) => void;
    replaces?: Partial<Record<keyof C, readonly string[]>>;
    before?: {
      [K in keyof C]?: (
        input: z.output<C[K]["input"]>,
        context: AssistantToolContext,
      ) => void | Promise<void>;
    };
    results?: {
      [K in keyof C]?: (
        value: O[K],
        input: z.output<C[K]["input"]>,
        context: AssistantToolContext,
      ) => AssistantToolResult | Promise<AssistantToolResult>;
    };
  },
): AssistantToolDefinition[] {
  const create = <K extends keyof C & string>(
    name: K,
  ): AssistantToolDefinition => {
    const command = catalog[name]!;
    return {
      name,
      ...(options.replaces?.[name] ? { replaces: options.replaces[name] } : {}),
      group:
        typeof options.group === "function"
          ? options.group(name)
          : options.group,
      description: command.description,
      input: command.input,
      parameters: assistantToolParameters(
        command.input,
        HOST_MANAGED_PROFILE_COMMANDS.has(name)
          ? { omitProperties: HOST_MANAGED_SCHEMA_PROPERTIES }
          : undefined,
      ),
      effect: command.effect,
      label: () => name.replaceAll("_", " "),
      async execute(input: unknown, context) {
        context.session.assertCurrent();
        const parsed = command.input.parse(input);
        options.beforeRun?.(name, parsed, context);
        await options.before?.[name]?.(
          parsed as z.output<C[K]["input"]>,
          context,
        );
        context.session.assertCurrent();
        let result: O[K];
        try {
          result = await run(name, parsed as z.input<C[K]["input"]>);
        } catch (error) {
          if (error instanceof ProfileEditConflictError)
            throw new AssistantToolError("conflict", error.message);
          throw error;
        }
        return (
          options.results?.[name]?.(
            result,
            parsed as z.output<C[K]["input"]>,
            context,
          ) ?? {
            summary: `Completed: ${name.replaceAll("_", " ")}.`,
            data: result,
          }
        );
      },
    };
  };
  return Object.keys(catalog)
    .filter((name) => !catalog[name]!.rendererOnly)
    .map(create);
}

function compactNullablePrimitive(out: Record<string, unknown>) {
  if (Array.isArray(out.anyOf) && out.anyOf.length === 2) {
    const first: unknown = out.anyOf[0];
    const second: unknown = out.anyOf[1];
    const primitive = isPlainNullSchema(first)
      ? isSimplePrimitiveSchema(second)
        ? second
        : null
      : isPlainNullSchema(second)
        ? isSimplePrimitiveSchema(first)
          ? first
          : null
        : null;
    if (primitive) {
      const rest = { ...out };
      delete rest.anyOf;
      return {
        ...rest,
        ...primitive,
        type: [primitive.type, "null"],
        ...(typeof rest.description === "string" && !primitive.description
          ? { description: rest.description }
          : {}),
      };
    }
  }
  return out;
}
