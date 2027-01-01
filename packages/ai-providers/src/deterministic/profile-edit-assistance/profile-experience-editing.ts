import type { ReviseCandidateProfileInput } from "../../shared";

import { normalizeFactText } from "./profile-edit-review";
import {
  trimNonEmptyString,
  looksLikeExplicitAnswer,
} from "./profile-contact-editing";

export function normalizeCompanyName(value: string | null | undefined): string {
  return normalizeFactText(value).replace(/[^a-z0-9]/g, "");
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Matches a compacted name (see normalizeCompanyName) inside free text with
 * whole-word boundaries on both ends. Internal separators stay flexible so
 * "NorthLane" matches "north lane" and "Meta, Inc." matches "meta inc",
 * but a short name can never match as a substring of a longer word: "Meta"
 * does not match "metadata" because there is no word boundary inside it.
 */
function compactNameMatchesText(text: string, compactName: string): boolean {
  if (!text || !compactName) {
    return false;
  }

  const pattern = new RegExp(
    `\\b${[...compactName].map((char) => escapeRegExpLiteral(char)).join("[^a-z0-9]*")}\\b`,
    "i",
  );

  return pattern.test(text);
}

export function parseIsoLikeMonth(
  value: string | null | undefined,
): number | null {
  const normalized = normalizeFactText(value);

  if (!normalized) {
    return null;
  }

  if (normalized === "present" || normalized === "current") {
    return null;
  }

  const isoMatch = normalized.match(/^(\d{4})-(\d{2})/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);

    if (Number.isFinite(year) && Number.isFinite(month)) {
      return year * 12 + month;
    }
  }

  const monthYearMatch = normalized.match(
    /^(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)\s+(\d{4})$/,
  );
  if (!monthYearMatch) {
    return null;
  }

  const monthNumberByName: Record<string, number> = {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    april: 4,
    may: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    august: 8,
    sep: 9,
    sept: 9,
    september: 9,
    oct: 10,
    october: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12,
  };

  const month = monthNumberByName[monthYearMatch[1] ?? ""];
  const year = Number(monthYearMatch[2]);

  if (!month || !Number.isFinite(year)) {
    return null;
  }

  return year * 12 + month;
}

export function formatDurationMonths(totalMonths: number): string {
  if (totalMonths <= 0) {
    return "less than a month";
  }

  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;
  const parts: string[] = [];

  if (years > 0) {
    parts.push(`${years} year${years === 1 ? "" : "s"}`);
  }

  if (months > 0) {
    parts.push(`${months} month${months === 1 ? "" : "s"}`);
  }

  return parts.join(" and ");
}

export function buildDateRangeLabel(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  isCurrent: boolean,
): string {
  const startLabel = trimNonEmptyString(startDate) ?? "an unknown start";
  const endLabel = isCurrent
    ? "present"
    : (trimNonEmptyString(endDate) ?? "an unknown end");
  return `${startLabel} to ${endLabel}`;
}

export function findMentionedExperience(input: ReviseCandidateProfileInput) {
  return (
    input.profile.experiences.find((experience) => {
      const company = normalizeCompanyName(experience.companyName);
      const title = normalizeCompanyName(experience.title);
      return Boolean(
        (company && compactNameMatchesText(input.request, company)) ||
        (title && compactNameMatchesText(input.request, title)),
      );
    }) ?? null
  );
}

export function extractTrailingInteger(request: string): number | null {
  const match = request.match(/(\d{1,2})(?:\+)?(?:[.!?])?\s*$/);
  const value = Number(match?.[1] ?? Number.NaN);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

export function detectRequestedYearsExperience(request: string): number | null {
  const numberWords: Record<string, number> = {
    zero: 0,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    thirteen: 13,
    fourteen: 14,
    fifteen: 15,
    sixteen: 16,
    seventeen: 17,
    eighteen: 18,
    nineteen: 19,
    twenty: 20,
  };
  const normalized = request.toLowerCase();

  if (
    !/\b(years?\s+of\s+experience|years?\s+experience|yoe|experience)\b/.test(
      normalized,
    )
  ) {
    return null;
  }

  const correctedRange = normalized.match(
    /\bfrom\s+(\d{1,2}|[a-z]+)\s+years?(?:\s+of\s+experience)?\s+to\s+(\d{1,2}|[a-z]+)\b/,
  );
  if (correctedRange) {
    const rawNext = correctedRange[2] ?? "";
    const next = /^\d{1,2}$/u.test(rawNext)
      ? Number(rawNext)
      : numberWords[rawNext];
    if (Number.isInteger(next) && next !== undefined) {
      return next;
    }
  }

  const trailingInteger = extractTrailingInteger(request);

  if (!looksLikeExplicitAnswer(request) && trailingInteger === null) {
    return null;
  }

  const patterns = [
    /:\s*(\d{1,2})(?:\+)?\s*$/i,
    /\b(?:experience|years?(?:\s+of\s+experience)?)(?:\s+to\s+be|\s+as|\s+at|\s+is|\s+should\s+be)?\s+(\d{1,2})(?:\+)?(?:\s+years?)?(?:\b|$)/i,
    /\bto\s+(?:only\s+)?(\d{1,2})(?:\+)?(?:\s+years?(?:\s+of\s+experience)?)?(?:[.!?])?\s*$/i,
    /\bshould be\s+(?:only\s+)?(\d{1,2})(?:\+)?(?:\s+years?(?:\s+of\s+experience)?)?(?:[.!?])?\s*$/i,
    /\bas\s+(?:only\s+)?(\d{1,2})(?:\+)?(?:\s+years?(?:\s+of\s+experience)?)?(?:[.!?])?\s*$/i,
  ] as const;

  for (const pattern of patterns) {
    const match = request.match(pattern);
    const value = Number(match?.[1] ?? Number.NaN);

    if (Number.isInteger(value) && value >= 0) {
      return value;
    }
  }

  return trailingInteger;
}
