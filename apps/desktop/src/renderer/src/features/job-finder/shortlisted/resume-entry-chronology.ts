import type { ResumeDraftEntry } from "@nestor/contracts";

const dateRangeMonthNumbers = new Map<string, number>([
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
]);

function normalizeDateRangeSegment(value: string) {
  return value
    .replace(/[()]/g, " ")
    .replace(/\b(?:from|since|through|until|issued|expires|expected)\b/gi, " ")
    .replace(/[,]/g, " ")
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeDateRangeToken(value: string) {
  return normalizeDateRangeSegment(value).toLowerCase();
}

function splitDateRange(value: string): { end: string | null; start: string } {
  const trimmed = value.trim().replace(/\s+/g, " ");
  const spacedSeparatorParts = trimmed
    .split(/\s+(?:-|–|—|to|through|until)\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);

  if (spacedSeparatorParts.length >= 2) {
    return {
      end: spacedSeparatorParts.at(-1) ?? null,
      start: spacedSeparatorParts[0] ?? trimmed,
    };
  }

  const dashSeparatorParts = trimmed
    .split(/\s*(?:–|—)\s*/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (dashSeparatorParts.length >= 2) {
    return {
      end: dashSeparatorParts.at(-1) ?? null,
      start: dashSeparatorParts[0] ?? trimmed,
    };
  }

  const compactPresentMatch =
    /^(?<start>.+?)\s*-\s*(?<end>present|current|now|ongoing)$/i.exec(trimmed);
  if (compactPresentMatch?.groups?.start && compactPresentMatch.groups.end) {
    return {
      end: compactPresentMatch.groups.end,
      start: compactPresentMatch.groups.start,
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
      end: compactMonthRangeMatch.groups.end,
      start: compactMonthRangeMatch.groups.start,
    };
  }

  return { end: null, start: trimmed };
}

function toDateRangeMonthIndex(year: number, month: number) {
  return year * 12 + month;
}

function parseDateRangeSegment(
  value: string | null,
  position: "end" | "single" | "start",
): { isCurrent: boolean; month: number | null; unparseable: boolean } {
  const normalized = normalizeDateRangeSegment(value ?? "");
  if (!normalized) {
    return { isCurrent: false, month: null, unparseable: false };
  }

  if (currentDateRangeEndTokens.has(normalizeDateRangeToken(normalized))) {
    return { isCurrent: true, month: null, unparseable: false };
  }

  const numericMonth = readNumericMonth(normalized);
  if (numericMonth) return numericMonth;

  const monthYear = /^(?<month>[A-Za-z]{3,9})\s+(?<year>\d{4})$/.exec(
    normalized,
  );
  if (monthYear?.groups?.month && monthYear.groups.year) {
    const month =
      dateRangeMonthNumbers.get(monthYear.groups.month.toLowerCase()) ?? null;
    return month !== null
      ? {
          isCurrent: false,
          month: toDateRangeMonthIndex(Number(monthYear.groups.year), month),
          unparseable: false,
        }
      : { isCurrent: false, month: null, unparseable: true };
  }

  const yearOnly = /^(?<year>\d{4})$/.exec(normalized);
  if (yearOnly?.groups?.year) {
    const month = position === "end" || position === "single" ? 11 : 0;
    return {
      isCurrent: false,
      month: toDateRangeMonthIndex(Number(yearOnly.groups.year), month),
      unparseable: false,
    };
  }

  return { isCurrent: false, month: null, unparseable: true };
}

function parseEntryDateRange(value: string | null | undefined) {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return {
      endMonth: null,
      hasParseableDate: false,
      hasUnparseableDateRange: false,
      isCurrent: false,
      startMonth: null,
    };
  }

  const range = splitDateRange(trimmed);
  const startSegment = parseDateRangeSegment(
    range.start,
    range.end ? "start" : "single",
  );
  const endSegment = range.end
    ? parseDateRangeSegment(range.end, "end")
    : startSegment;
  const isCurrent = endSegment.isCurrent;
  const startMonth = startSegment.month;
  const endMonth = isCurrent ? null : endSegment.month;

  return {
    endMonth,
    hasParseableDate: Boolean(
      isCurrent || startMonth !== null || endMonth !== null,
    ),
    hasUnparseableDateRange: Boolean(
      startSegment.unparseable || endSegment.unparseable,
    ),
    isCurrent,
    startMonth,
  };
}

function getEntryTieBreaker(entry: ResumeDraftEntry) {
  return [entry.title, entry.subtitle, entry.location, entry.id]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function compareEntriesNewestFirst(
  left: { entry: ResumeDraftEntry; index: number },
  right: { entry: ResumeDraftEntry; index: number },
) {
  const leftDate = parseStructuredEntryDate(left.entry);
  const rightDate = parseStructuredEntryDate(right.entry);
  const leftConfident =
    leftDate.hasParseableDate && !leftDate.hasUnparseableDateRange;
  const rightConfident =
    rightDate.hasParseableDate && !rightDate.hasUnparseableDateRange;

  if (leftConfident !== rightConfident) {
    return leftConfident ? -1 : 1;
  }

  if (leftDate.isCurrent !== rightDate.isCurrent) {
    return leftDate.isCurrent ? -1 : 1;
  }

  const leftEnd = leftDate.isCurrent
    ? Number.MAX_SAFE_INTEGER
    : (leftDate.endMonth ?? leftDate.startMonth ?? Number.MIN_SAFE_INTEGER);
  const rightEnd = rightDate.isCurrent
    ? Number.MAX_SAFE_INTEGER
    : (rightDate.endMonth ?? rightDate.startMonth ?? Number.MIN_SAFE_INTEGER);

  if (leftEnd !== rightEnd) {
    return rightEnd - leftEnd;
  }

  const leftStart = leftDate.startMonth ?? Number.MIN_SAFE_INTEGER;
  const rightStart = rightDate.startMonth ?? Number.MIN_SAFE_INTEGER;
  if (leftStart !== rightStart) {
    return rightStart - leftStart;
  }

  if (left.entry.sortOrder !== right.entry.sortOrder) {
    return left.entry.sortOrder - right.entry.sortOrder;
  }

  const tieBreaker = getEntryTieBreaker(left.entry).localeCompare(
    getEntryTieBreaker(right.entry),
  );
  return tieBreaker !== 0 ? tieBreaker : left.index - right.index;
}

export function orderResumeEntriesNewestFirst(
  entries: readonly ResumeDraftEntry[],
): ResumeDraftEntry[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort(compareEntriesNewestFirst)
    .map(({ entry }, index) => ({
      ...entry,
      sortOrder: index,
    }));
}

function readNumericMonth(normalized: string) {
  const match =
    /^(?<year>\d{4})-(?<month>\d{1,2})$/.exec(normalized) ??
    /^(?<month>\d{1,2})\/(?<year>\d{4})$/.exec(normalized) ??
    /^(?<day>\d{1,2})\/(?<month>\d{1,2})\/(?<year>\d{4})$/.exec(normalized);
  if (!match?.groups?.year || !match.groups.month) return null;
  const year = Number(match.groups.year);
  const month = Number(match.groups.month) - 1;
  return month >= 0 && month <= 11
    ? {
        isCurrent: false,
        month: toDateRangeMonthIndex(year, month),
        unparseable: false,
      }
    : { isCurrent: false, month: null, unparseable: true };
}

function parseStructuredEntryDate(entry: ResumeDraftEntry) {
  if (
    entry.startDate?.trim() ||
    entry.endDate?.trim() ||
    entry.isCurrent === true
  ) {
    return parseEntryDateRange(
      [entry.startDate, entry.isCurrent === true ? "Present" : entry.endDate]
        .filter((value): value is string => Boolean(value?.trim()))
        .join(" – "),
    );
  }

  return parseEntryDateRange(entry.dateRange);
}
const currentDateRangeEndTokens = new Set([
  "current",
  "now",
  "ongoing",
  "present",
]);
