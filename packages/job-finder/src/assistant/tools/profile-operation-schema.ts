import { NonEmptyStringSchema } from "@nestor/contracts";

export const ProfileToolId = NonEmptyStringSchema.max(200);

import { z } from "zod";

/** Retired answer-bank operations are rejected by parseOperations; omit them from the model's schema. */
const RETIRED_PROFILE_OPERATIONS = new Set([
  "replace_answer_bank_fields",
  "upsert_reusable_answer",
  "remove_reusable_answer",
]);

/** Profile > Preferences labels for the search-preference fields people name. */
const PREFERENCE_LABELS: Record<string, string> = {
  targetRoles: "Target roles (whole list).",
  locations: "Locations to search (whole list).",
  excludedLocations: "Excluded locations: places to leave out (whole list).",
  workModes: "Work modes.",
  jobFamilies: "Related role areas (whole list).",
  seniorityLevels: "Seniority levels.",
  targetIndustries: "Industries.",
  targetCompanyStages: "Company stages.",
  companyBlacklist: "Companies to avoid.",
  companyWhitelist: "Preferred companies.",
  salaryCurrency: "ISO pay currency (e.g. EUR, USD).",
  minimumSalaryUsd:
    "Min yearly pay in salaryCurrency (null clears); use replace_compensation_preferences_fields.",
  targetSalaryUsd:
    "Target yearly pay in salaryCurrency (null clears); use replace_compensation_preferences_fields.",
};

const PREFERENCE_ORDER = Object.keys(PREFERENCE_LABELS);

function preferenceRank(key: string): number {
  const rank = PREFERENCE_ORDER.indexOf(key);
  return rank < 0 ? PREFERENCE_ORDER.length : rank;
}

/** Keep the model's field names and types tied to the canonical contracts. */
export function profileOperationJsonSchema(
  schema: z.ZodType<unknown>,
): Record<string, unknown> {
  if (schema instanceof z.ZodOptional)
    return profileOperationJsonSchema(schema.unwrap() as z.ZodType<unknown>);
  if (schema instanceof z.ZodDefault)
    return profileOperationJsonSchema(
      schema.removeDefault() as z.ZodType<unknown>,
    );
  if (schema instanceof z.ZodEffects)
    return profileOperationJsonSchema(schema.innerType() as z.ZodType<unknown>);
  if (schema instanceof z.ZodNullable) {
    const inner = profileOperationJsonSchema(
      schema.unwrap() as z.ZodType<unknown>,
    );
    if (
      typeof inner.type === "string" &&
      !("anyOf" in inner) &&
      !("const" in inner) &&
      !("enum" in inner)
    ) {
      return { ...inner, type: [inner.type, "null"] };
    }
    return {
      anyOf: [inner, { type: "null" }],
    };
  }
  if (schema instanceof z.ZodObject) {
    // Job sites have their own commands; edit_profile refuses `discovery`,
    // so its large nested shape is not offered as an editable field.
    const entries = Object.entries(
      schema.shape as Record<string, z.ZodType<unknown>>,
    ).filter(([key]) => key !== "discovery");
    // Search preferences list the fields people name first, under the
    // labels they see in Profile > Preferences. In the 2026-12-14 whole-hunt
    // run the model sent only the last fields of the old alphabetical list
    // three times, leaving Locations and Excluded locations unsaved.
    const preferences = entries.some(([key]) => key === "excludedLocations");
    const shape = Object.fromEntries(
      preferences
        ? [...entries].sort(
            ([left], [right]) => preferenceRank(left) - preferenceRank(right),
          )
        : entries,
    );
    return {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(shape).map(([key, field]) => [
          key,
          {
            ...profileOperationJsonSchema(field),
            ...(key === "employmentTypes" || key === "employmentType"
              ? {
                  description:
                    "Full-time, Part-time, Contract, Internship, Temporary (not snake_case), or custom.",
                }
              : preferences && PREFERENCE_LABELS[key]
                ? { description: PREFERENCE_LABELS[key] }
                : {}),
          },
        ]),
      ),
      required: Object.entries(shape)
        .filter(([, field]) => !field.isOptional())
        .map(([key]) => key),
      additionalProperties: false,
    };
  }
  if (schema instanceof z.ZodArray)
    return {
      type: "array",
      items: profileOperationJsonSchema(schema.element as z.ZodType<unknown>),
    };
  if (schema instanceof z.ZodDiscriminatedUnion || schema instanceof z.ZodUnion)
    return {
      anyOf: (schema.options as z.ZodType<unknown>[])
        .map(profileOperationJsonSchema)
        .filter((option) => {
          const op = (option.properties as Record<string, unknown> | undefined)
            ?.operation as { const?: unknown } | undefined;
          return !(
            typeof op?.const === "string" &&
            RETIRED_PROFILE_OPERATIONS.has(op.const)
          );
        }),
    };
  if (schema instanceof z.ZodEnum)
    return { type: "string", enum: schema.options };
  if (schema instanceof z.ZodLiteral) return { const: schema.value };
  if (schema instanceof z.ZodString) return { type: "string" };
  if (schema instanceof z.ZodNumber) return { type: "number" };
  if (schema instanceof z.ZodBoolean) return { type: "boolean" };
  if (schema instanceof z.ZodNull) return { type: "null" };
  throw new Error(
    `Unsupported profile operation schema: ${schema.constructor.name}`,
  );
}

/** Contract parsing supplies defaults and refinements, but strips extra keys. */
export function unknownProfileFields(
  schema: z.ZodType<unknown>,
  value: unknown,
  location: string,
): string[] {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable)
    return value === undefined || value === null
      ? []
      : unknownProfileFields(
          schema.unwrap() as z.ZodType<unknown>,
          value,
          location,
        );
  if (schema instanceof z.ZodDefault)
    return unknownProfileFields(
      schema.removeDefault() as z.ZodType<unknown>,
      value,
      location,
    );
  if (schema instanceof z.ZodEffects)
    return unknownProfileFields(
      schema.innerType() as z.ZodType<unknown>,
      value,
      location,
    );
  if (
    schema instanceof z.ZodDiscriminatedUnion &&
    value !== null &&
    typeof value === "object"
  ) {
    const discriminator = (value as Record<string, unknown>)[
      schema.discriminator as string
    ];
    const matching =
      typeof discriminator === "string"
        ? schema.optionsMap.get(discriminator)
        : undefined;
    return matching ? unknownProfileFields(matching, value, location) : [];
  }
  if (schema instanceof z.ZodUnion) {
    const options = schema.options as z.ZodType<unknown>[];
    const matching = options.find((option) => option.safeParse(value).success);
    return matching ? unknownProfileFields(matching, value, location) : [];
  }
  if (schema instanceof z.ZodArray && Array.isArray(value))
    return value.flatMap((entry, index) =>
      unknownProfileFields(
        schema.element as z.ZodType<unknown>,
        entry,
        `${location}[${index}]`,
      ),
    );
  if (
    schema instanceof z.ZodObject &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    const shape = schema.shape as Record<string, z.ZodType<unknown>>;
    return Object.entries(value).flatMap(([key, entry]) =>
      Object.hasOwn(shape, key)
        ? unknownProfileFields(shape[key]!, entry, `${location}.${key}`)
        : [
            `${location}.${key}: Unknown field. Allowed fields: ${Object.keys(shape).join(", ")}.`,
          ],
    );
  }
  return [];
}
