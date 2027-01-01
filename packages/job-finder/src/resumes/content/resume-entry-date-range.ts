import type { ResumeDraftEntry, ResumeDraftSection } from "@nestor/contracts";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

const orderedSectionKinds = new Set<ResumeDraftSection["kind"]>([
  "experience",
  "projects",
  "education",
  "certifications",
]);

export function sectionSupportsDeterministicEntryOrdering(
  section: Pick<ResumeDraftSection, "entries" | "kind">,
): boolean {
  return orderedSectionKinds.has(section.kind) && section.entries.length > 0;
}

const currentEndTokens = new Set(["present", "current", "now", "ongoing"]);
const monthNumbers: Map<string, number> = new Map([
  ["jan", 0],
  ["january", 0],
  ["feb", 1],
  ["february", 1],
  ["mar", 2],
  ["march", 2],
  ["apr", 3],
  ["april", 3],
  ["may", 4],
  ["jun", 5],
  ["june", 5],
  ["jul", 6],
  ["july", 6],
  ["aug", 7],
  ["august", 7],
  ["sep", 8],
  ["sept", 8],
  ["september", 8],
  ["oct", 9],
  ["october", 9],
  ["nov", 10],
  ["november", 10],
  ["dec", 11],
  ["december", 11],
] as const);

export interface ParsedResumeEntryDateRange {
  endBeforeStart: boolean;
  endMonth: number | null;
  hasFutureDate: boolean;
  hasMissingDateRange: boolean;
  hasParseableDate: boolean;
  hasUnparseableDateRange: boolean;
  isCurrent: boolean;
  startMonth: number | null;
  /** The boundary names only a year, so it covers the whole year. */
  startYearOnly: boolean;
  endYearOnly: boolean;
}

interface ParsedDateSegment {
  isCurrent: boolean;
  month: number | null;
  unparseable: boolean;
  yearOnly?: boolean;
}

function toMonthIndex(year: number, month: number): number {
  return year * 12 + month;
}

export function getCurrentMonthIndex(now = new Date()): number {
  return toMonthIndex(now.getUTCFullYear(), now.getUTCMonth());
}

function normalizeDateSegment(value: string): string {
  return value
    .replace(/[()]/g, " ")
    .replace(/\b(?:from|since|through|until|issued|expires|expected)\b/gi, " ")
    .replace(/[,]/g, " ")
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitDateRange(value: string): { end: string | null; start: string } {
  const trimmed = value.trim().replace(/\s+/g, " ");
  const spacedSeparatorParts = trimmed
    .split(/\s+(?:-|–|—|to|through|until)\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);

  if (spacedSeparatorParts.length >= 2) {
    return {
      start: spacedSeparatorParts[0] ?? trimmed,
      end: spacedSeparatorParts.at(-1) ?? null,
    };
  }

  const dashSeparatorParts = trimmed
    .split(/\s*(?:–|—)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (dashSeparatorParts.length >= 2) {
    return {
      start: dashSeparatorParts[0] ?? trimmed,
      end: dashSeparatorParts.at(-1) ?? null,
    };
  }

  const compactPresentMatch =
    /^(?<start>.+?)\s*-\s*(?<end>present|current|now|ongoing)$/i.exec(trimmed);
  if (compactPresentMatch?.groups?.start && compactPresentMatch.groups.end) {
    return {
      start: compactPresentMatch.groups.start,
      end: compactPresentMatch.groups.end,
    };
  }

  const compactMonthRangeMatch =
    /^(?<start>(?:\d{1,2}\/\d{1,2}\/\d{4}|[A-Za-z]{3,9}\.?\s+\d{4}|\d{1,2}\/\d{4}|\d{4}))\s*-\s*(?<end>(?:\d{1,2}\/\d{1,2}\/\d{4}|[A-Za-z]{3,9}\.?\s+\d{4}|\d{1,2}\/\d{4}|\d{4}))$/i.exec(
      trimmed,
    );
  if (
    compactMonthRangeMatch?.groups?.start &&
    compactMonthRangeMatch.groups.end
  ) {
    return {
      start: compactMonthRangeMatch.groups.start,
      end: compactMonthRangeMatch.groups.end,
    };
  }

  return { start: trimmed, end: null };
}

function parseDateSegment(
  value: string | null,
  position: "end" | "single" | "start",
): ParsedDateSegment {
  const normalized = normalizeDateSegment(value ?? "");
  if (!normalized) {
    return { isCurrent: false, month: null, unparseable: false };
  }

  if (currentEndTokens.has(normalizeText(normalized))) {
    return { isCurrent: true, month: null, unparseable: false };
  }

  return (
    parseIsoDate(normalized) ??
    parseSlashDate(normalized) ??
    parseNamedDate(normalized, position)
  );
}

function parseIsoDate(normalized: string): ParsedDateSegment | undefined {
  const isoDate = /^(?<year>\d{4})-(?<month>\d{1,2})-(?<day>\d{1,2})$/.exec(
    normalized,
  );
  if (isoDate?.groups?.year && isoDate.groups.month) {
    const year = Number(isoDate.groups.year);
    const month = Number(isoDate.groups.month) - 1;
    return month >= 0 && month <= 11
      ? {
          isCurrent: false,
          month: toMonthIndex(year, month),
          unparseable: false,
        }
      : { isCurrent: false, month: null, unparseable: true };
  }

  const isoMonth = /^(?<year>\d{4})-(?<month>\d{1,2})$/.exec(normalized);
  if (isoMonth?.groups?.year && isoMonth.groups.month) {
    const year = Number(isoMonth.groups.year);
    const month = Number(isoMonth.groups.month) - 1;
    return month >= 0 && month <= 11
      ? {
          isCurrent: false,
          month: toMonthIndex(year, month),
          unparseable: false,
        }
      : { isCurrent: false, month: null, unparseable: true };
  }
}

function parseSlashDate(normalized: string): ParsedDateSegment | undefined {
  const slashMonth = /^(?<month>\d{1,2})\/(?<year>\d{4})$/.exec(normalized);
  if (slashMonth?.groups?.year && slashMonth.groups.month) {
    const year = Number(slashMonth.groups.year);
    const month = Number(slashMonth.groups.month) - 1;
    return month >= 0 && month <= 11
      ? {
          isCurrent: false,
          month: toMonthIndex(year, month),
          unparseable: false,
        }
      : { isCurrent: false, month: null, unparseable: true };
  }

  const slashDayMonthYear =
    /^(?<day>\d{1,2})\/(?<month>\d{1,2})\/(?<year>\d{4})$/.exec(normalized);
  if (slashDayMonthYear?.groups?.year && slashDayMonthYear.groups.month) {
    const year = Number(slashDayMonthYear.groups.year);
    const month = Number(slashDayMonthYear.groups.month) - 1;
    return month >= 0 && month <= 11
      ? {
          isCurrent: false,
          month: toMonthIndex(year, month),
          unparseable: false,
        }
      : { isCurrent: false, month: null, unparseable: true };
  }
}

function parseNamedDate(
  normalized: string,
  position: "end" | "single" | "start",
): ParsedDateSegment {
  const monthYear = /^(?<month>[A-Za-z]{3,9})\s+(?<year>\d{4})$/.exec(
    normalized,
  );
  if (monthYear?.groups?.month && monthYear.groups.year) {
    const month =
      monthNumbers.get(monthYear.groups.month.toLowerCase()) ?? null;
    return month !== null
      ? {
          isCurrent: false,
          month: toMonthIndex(Number(monthYear.groups.year), month),
          unparseable: false,
        }
      : { isCurrent: false, month: null, unparseable: true };
  }

  const yearOnly = /^(?<year>\d{4})$/.exec(normalized);
  if (yearOnly?.groups?.year) {
    const month = position === "end" || position === "single" ? 11 : 0;
    return {
      isCurrent: false,
      month: toMonthIndex(Number(yearOnly.groups.year), month),
      unparseable: false,
      yearOnly: true,
    };
  }

  return { isCurrent: false, month: null, unparseable: true };
}

export function parseResumeEntryDateRange(
  valueOrEntry:
    | string
    | Pick<
        ResumeDraftEntry,
        "dateRange" | "endDate" | "isCurrent" | "startDate"
      >
    | null
    | undefined,
  now = new Date(),
): ParsedResumeEntryDateRange {
  const trimmed = describeDateRangeInput(valueOrEntry);
  if (!trimmed) {
    return {
      endBeforeStart: false,
      endMonth: null,
      hasFutureDate: false,
      hasMissingDateRange: true,
      hasParseableDate: false,
      hasUnparseableDateRange: false,
      isCurrent: false,
      startMonth: null,
      startYearOnly: false,
      endYearOnly: false,
    };
  }

  const range = splitDateRange(trimmed);
  const startSegment = parseDateSegment(
    range.start,
    range.end ? "start" : "single",
  );
  const endSegment = range.end
    ? parseDateSegment(range.end, "end")
    : startSegment;
  const isCurrent = Boolean(endSegment.isCurrent);
  const startMonth = startSegment.month;
  const endMonth = isCurrent ? null : endSegment.month;
  const hasParseableDate = Boolean(
    isCurrent || startMonth !== null || endMonth !== null,
  );
  const hasUnparseableDateRange = Boolean(
    startSegment.unparseable || endSegment.unparseable,
  );
  const currentMonth = getCurrentMonthIndex(now);
  const futureMonths = [startMonth, endMonth].filter(
    (month, index): month is number =>
      month !== null &&
      ((index === 0 ? startSegment.yearOnly : endSegment.yearOnly)
        ? Math.floor(month / 12) > Math.floor(currentMonth / 12)
        : month > currentMonth),
  );

  return {
    endBeforeStart: Boolean(
      startMonth !== null && endMonth !== null && endMonth < startMonth,
    ),
    endMonth,
    hasFutureDate: futureMonths.length > 0,
    hasMissingDateRange: false,
    hasParseableDate,
    hasUnparseableDateRange,
    isCurrent,
    startMonth,
    startYearOnly: startSegment.yearOnly === true,
    endYearOnly: !isCurrent && endSegment.yearOnly === true,
  };
}

function describeDateRangeInput(
  valueOrEntry: Parameters<typeof parseResumeEntryDateRange>[0],
): string {
  const structuredEntry =
    typeof valueOrEntry === "object" && valueOrEntry !== null
      ? valueOrEntry
      : null;
  const structuredHasAnyDate = Boolean(
    structuredEntry?.startDate?.trim() || structuredEntry?.endDate?.trim(),
  );
  const trimmed = structuredHasAnyDate
    ? [
        structuredEntry?.startDate,
        structuredEntry?.isCurrent ? "Present" : structuredEntry?.endDate,
      ]
        .filter((value): value is string => Boolean(value?.trim()))
        .join(" – ")
    : typeof valueOrEntry === "string"
      ? valueOrEntry.trim()
      : (structuredEntry?.dateRange?.trim() ?? "");
  return trimmed;
}
