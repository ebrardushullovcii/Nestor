import type { CandidateProfile } from "@nestor/contracts";

const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const monthByName: Record<string, number> = {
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

function formatMonthYear(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return null;
  }

  if (/^\d{4}$/.test(trimmed)) {
    return trimmed;
  }

  if (/^present$/i.test(trimmed)) {
    return "Present";
  }

  const yearMonthMatch = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(trimmed);
  const monthYearSlashMatch = /^(\d{1,2})\/(\d{4})$/.exec(trimmed);
  const namedMonthMatch = /^([a-zA-Z]+)\.?\s+(\d{4})$/.exec(trimmed);

  if (yearMonthMatch) {
    const month = monthNames[Number(yearMonthMatch[2]) - 1];
    return month ? `${month} ${yearMonthMatch[1]}` : null;
  }

  if (monthYearSlashMatch) {
    const month = monthNames[Number(monthYearSlashMatch[1]) - 1];
    return month ? `${month} ${monthYearSlashMatch[2]}` : null;
  }

  if (namedMonthMatch) {
    const monthName = namedMonthMatch[1];
    const monthNumber = monthName ? monthByName[monthName.toLowerCase()] : null;
    const month = monthNumber ? monthNames[monthNumber - 1] : null;
    return month ? `${month} ${namedMonthMatch[2]}` : null;
  }

  return null;
}

export function formatDateRange(
  start: string | null | undefined,
  end: string | null | undefined,
): string | null {
  return (
    [formatMonthYear(start), formatMonthYear(end)]
      .filter(Boolean)
      .join(" – ") || null
  );
}

function parseChronologyMonth(value: string | null | undefined): number | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return null;
  }

  if (/^(present|current|now)$/i.test(trimmed)) {
    return Number.MAX_SAFE_INTEGER;
  }

  const monthYearSlashMatch = /^(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (monthYearSlashMatch) {
    const month = Number(monthYearSlashMatch[1]);
    return month >= 1 && month <= 12
      ? Number(monthYearSlashMatch[2]) * 12 + month
      : null;
  }

  const namedMonthMatch = /^([A-Za-z]+)\.?\s+(\d{4})$/i.exec(trimmed);
  if (namedMonthMatch) {
    const monthName = namedMonthMatch[1]?.toLowerCase() ?? "";
    const month = monthByName[monthName] ?? null;
    return month && month >= 1 && month <= 12
      ? Number(namedMonthMatch[2]) * 12 + month
      : null;
  }

  const yearMonthMatch = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(trimmed);
  if (yearMonthMatch) {
    const month = Number(yearMonthMatch[2]);
    return month >= 1 && month <= 12
      ? Number(yearMonthMatch[1]) * 12 + month
      : null;
  }

  const yearMatch = /^(\d{4})$/.exec(trimmed);
  if (yearMatch) {
    return Number(yearMatch[1]) * 12 + 1;
  }

  return null;
}

export function compareExperienceReverseChronology(
  left: CandidateProfile["experiences"][number],
  right: CandidateProfile["experiences"][number],
): number {
  const leftMonth =
    (left.isCurrent
      ? Number.MAX_SAFE_INTEGER
      : parseChronologyMonth(left.endDate)) ??
    parseChronologyMonth(left.startDate) ??
    Number.MIN_SAFE_INTEGER;
  const rightMonth =
    (right.isCurrent
      ? Number.MAX_SAFE_INTEGER
      : parseChronologyMonth(right.endDate)) ??
    parseChronologyMonth(right.startDate) ??
    Number.MIN_SAFE_INTEGER;

  if (rightMonth !== leftMonth) {
    return rightMonth - leftMonth;
  }

  const leftStart =
    parseChronologyMonth(left.startDate) ?? Number.MIN_SAFE_INTEGER;
  const rightStart =
    parseChronologyMonth(right.startDate) ?? Number.MIN_SAFE_INTEGER;
  if (rightStart !== leftStart) {
    return rightStart - leftStart;
  }

  return `${left.companyName ?? ""}\u0000${left.title}\u0000${left.id}`.localeCompare(
    `${right.companyName ?? ""}\u0000${right.title}\u0000${right.id}`,
  );
}
