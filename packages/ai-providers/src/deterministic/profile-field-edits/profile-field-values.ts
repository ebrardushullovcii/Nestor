import { normalizeFactText } from "../profile-edit-assistance/profile-edit-review";
import { trimNonEmptyString } from "../profile-edit-assistance/profile-contact-editing";
import type { ProfileCopilotPatchGroup } from "@nestor/contracts";
import type { ReviseCandidateProfileInput } from "../../shared";

function uniqueNonEmpty(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const trimmed = value.trim();
    const normalized = normalizeFactText(trimmed);

    if (!trimmed || seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    result.push(trimmed);
  }

  return result;
}

function parseStringList(detail: string): string[] {
  return uniqueNonEmpty(
    detail
      .replace(/\s+and\s+/gi, ",")
      .split(/[\n,;|]/)
      .map((value) => value.trim()),
  );
}

function requestLooksLikeClear(normalizedRequest: string): boolean {
  return /\b(clear|delete|remove|erase|reset|blank|empty)\b/.test(
    normalizedRequest,
  );
}

export function parseNullableText(
  detail: string | null,
  normalizedRequest: string,
): string | null | undefined {
  if (requestLooksLikeClear(normalizedRequest)) {
    return null;
  }

  if (!detail) {
    return undefined;
  }

  return trimNonEmptyString(detail) ?? null;
}

export function parseRequiredText(detail: string | null): string | undefined {
  if (!detail) {
    return undefined;
  }

  return trimNonEmptyString(detail) ?? undefined;
}

export function parseNullableList(
  detail: string | null,
  normalizedRequest: string,
): string[] | undefined {
  if (requestLooksLikeClear(normalizedRequest)) {
    return [];
  }

  if (!detail) {
    return undefined;
  }

  return parseStringList(detail);
}

export function parseNullableBoolean(
  detail: string | null,
  normalizedRequest: string,
): boolean | null | undefined {
  if (requestLooksLikeClear(normalizedRequest)) {
    return null;
  }

  const normalized = normalizeFactText(detail ?? normalizedRequest);

  if (!normalized) {
    return undefined;
  }

  if (
    /\b(yes|true|required|need|needs|willing|available|open|enabled|enable)\b/.test(
      normalized,
    )
  ) {
    return true;
  }

  if (/\b(no|false|not|dont|don't|disabled|disable|none)\b/.test(normalized)) {
    return false;
  }

  return undefined;
}

export function parseNullableInteger(
  detail: string | null,
  normalizedRequest: string,
): number | null | undefined {
  if (requestLooksLikeClear(normalizedRequest)) {
    return null;
  }

  const source = detail ?? normalizedRequest;
  const match = source.match(/\b(\d{1,6})\b/);
  const value = Number(match?.[1] ?? Number.NaN);

  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

export function parseSalaryCurrency(
  detail: string | null,
  normalizedRequest: string,
): string | null | undefined {
  if (requestLooksLikeClear(normalizedRequest)) {
    return null;
  }

  const normalized = normalizeFactText(detail ?? normalizedRequest);
  const currencyCode = normalized.match(
    /\b(usd|eur|gbp|chf|cad|aud|nzd|jpy|cny|inr|sek|nok|dkk|pln|czk|huf|ron|bgn|try|all|mkd|rsd|bam)\b/i,
  )?.[1];

  if (currencyCode) {
    return currencyCode.toUpperCase();
  }

  const currencyNames: ReadonlyArray<readonly [RegExp, string]> = [
    [/\beuros?\b/i, "EUR"],
    [/\b(?:us )?dollars?\b/i, "USD"],
    [/\b(?:british )?pounds?\b|\bsterling\b/i, "GBP"],
    [/\bswiss francs?\b/i, "CHF"],
  ];
  const namedCurrency = currencyNames.find(([pattern]) =>
    pattern.test(detail ?? normalizedRequest),
  );

  return namedCurrency?.[1];
}

export function parseTailoringMode(
  detail: string | null,
  normalizedRequest: string,
): "conservative" | "balanced" | "aggressive" | undefined {
  const normalized = normalizeFactText(detail ?? normalizedRequest);

  if (normalized.includes("conservative") || normalized.includes("light")) {
    return "conservative";
  }

  if (normalized.includes("balanced") || normalized.includes("tailored")) {
    return "balanced";
  }

  if (normalized.includes("aggressive")) {
    return "aggressive";
  }

  return undefined;
}

export function parseApprovalMode(
  detail: string | null,
  normalizedRequest: string,
):
  | "draft_only"
  | "review_before_submit"
  | "one_click_approve"
  | "full_auto"
  | undefined {
  const normalized = normalizeFactText(detail ?? normalizedRequest);

  if (normalized.includes("draft only")) {
    return "draft_only";
  }

  if (
    normalized.includes("review before submit") ||
    normalized.includes("review before sending")
  ) {
    return "review_before_submit";
  }

  if (
    normalized.includes("one click approve") ||
    normalized.includes("one-click approve")
  ) {
    return "one_click_approve";
  }

  if (
    normalized.includes("full auto") ||
    normalized.includes("fully automatic")
  ) {
    return "full_auto";
  }

  return undefined;
}

function normalizeComparableEntry(value: unknown): unknown {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value == null
  ) {
    return normalizeFactText(value);
  }

  return value;
}

function normalizeComparableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeComparableEntry(entry));
  }

  if (typeof value === "string") {
    return normalizeFactText(value);
  }

  return value;
}

export function valuesMatch(
  currentValue: unknown,
  nextValue: unknown,
): boolean {
  return (
    JSON.stringify(normalizeComparableValue(currentValue)) ===
    JSON.stringify(normalizeComparableValue(nextValue))
  );
}

export type PatchApplyMode = ProfileCopilotPatchGroup["applyMode"];

export type PatchOperationName =
  | "replace_identity_fields"
  | "replace_work_eligibility_fields"
  | "replace_professional_summary_fields"
  | "replace_narrative_fields"
  | "replace_application_identity_fields"
  | "replace_skill_group_fields"
  | "replace_profile_list_fields"
  | "replace_search_preferences_fields";

export type ReviewDomain =
  | "identity"
  | "work_eligibility"
  | "professional_summary"
  | "narrative"
  | "search_preferences"
  | null;

export interface FieldDescriptor<TValue> {
  aliases: readonly string[];
  applyMode: PatchApplyMode;
  key: string;
  matchesRequest?: (normalizedRequest: string) => boolean;
  operation: PatchOperationName;
  reviewDomain: ReviewDomain;
  title: string;
  parseValue: (
    detail: string | null,
    normalizedRequest: string,
  ) => TValue | undefined;
  readCurrentValue: (input: ReviseCandidateProfileInput) => TValue;
}
