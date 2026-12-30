import type { ResumeDraftEntry, ResumeDraft } from "@nestor/contracts";

/**
 * A degree that ends after today is still under way: "Expected May 2027"
 * says so where a bare future date reads as a mistake.
 */
export function formatEducationDateRange(
  start: string | null | undefined,
  end: string | null | undefined,
  now = new Date(),
): string | null {
  const range = formatDateRange(start, end);
  const endMatch = /^(\d{4})(?:-(\d{2}))?/u.exec(end?.trim() ?? "");
  if (!range || !endMatch) return range;
  const year = Number(endMatch[1]);
  const month = Number(endMatch[2] ?? 12);
  const endsLater =
    year > now.getFullYear() ||
    (year === now.getFullYear() && month > now.getMonth() + 1);
  if (!endsLater) return range;
  const parts = range.split(" – ");
  parts[parts.length - 1] = `Expected ${parts.at(-1)}`;
  return parts.join(" – ");
}

export function formatDateRange(
  start: string | null | undefined,
  end: string | null | undefined,
  isCurrent?: boolean,
): string | null {
  const formatMonthYear = (value: string | null | undefined): string | null => {
    const trimmed = value?.trim() ?? "";
    if (!trimmed) {
      return null;
    }

    if (/^(present|current)$/i.test(trimmed)) {
      return "Present";
    }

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

    const yearMonthMatch = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(trimmed);
    const monthYearSlashMatch = /^(\d{1,2})\/(\d{4})$/.exec(trimmed);
    const dayMonthYearSlashMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(
      trimmed,
    );
    const namedMonthMatch = /^([a-zA-Z]+)\.?\s+(\d{4})$/.exec(trimmed);

    if (/^\d{4}$/.test(trimmed)) {
      return trimmed;
    }

    const formatByMonth = (monthNumber: number, year: string) => {
      const month = monthNames[monthNumber - 1];
      return month ? `${month} ${year}` : null;
    };

    if (yearMonthMatch) {
      return formatByMonth(Number(yearMonthMatch[2]), yearMonthMatch[1] ?? "");
    }

    if (monthYearSlashMatch) {
      return formatByMonth(
        Number(monthYearSlashMatch[1]),
        monthYearSlashMatch[2] ?? "",
      );
    }

    if (dayMonthYearSlashMatch) {
      const firstToken = dayMonthYearSlashMatch[1] ?? "";
      const secondToken = dayMonthYearSlashMatch[2] ?? "";
      const firstGroup = Number(firstToken);
      const secondGroup = Number(secondToken);
      const month = resolveSlashDateMonth(
        firstToken,
        secondToken,
        firstGroup,
        secondGroup,
      );
      return formatByMonth(month, dayMonthYearSlashMatch[3] ?? "");
    }

    if (namedMonthMatch) {
      const month =
        monthByName[namedMonthMatch[1]?.toLowerCase() ?? ""] ?? null;
      return month ? formatByMonth(month, namedMonthMatch[2] ?? "") : trimmed;
    }

    return trimmed;
  };

  const from = formatMonthYear(start);
  const to = isCurrent ? "Present" : formatMonthYear(end);

  if (from && to) {
    return `${from} – ${to}`;
  }

  return from ?? to ?? null;
}

function parseResumeDatePart(value: string | null | undefined): string | null {
  const normalized = formatDateRange(value, null);
  const trimmed = normalized?.trim() ?? "";

  if (!trimmed) {
    return null;
  }

  return /^(?:[A-Z][a-z]{2}\s+\d{4}|\d{4}|Present)$/.test(trimmed)
    ? trimmed
    : null;
}

function isPlausibleResumeDateRange(value: string | null | undefined): boolean {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return false;
  }

  const parts = trimmed.split(/\s*[–—]\s*|\s+-\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return Boolean(
      parseResumeDatePart(parts[0]) && parseResumeDatePart(parts[1]),
    );
  }

  return Boolean(parseResumeDatePart(trimmed));
}

export function parseResumeDateRange(value: string | null | undefined): {
  endDate: string | null;
  isCurrent: boolean;
  startDate: string | null;
} {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return { endDate: null, isCurrent: false, startDate: null };
  }

  const parts = trimmed.split(/\s*[–—]\s*|\s+-\s+/).filter(Boolean);
  const startPart = parts[0] ?? trimmed;
  const endPart = parts.length >= 2 ? (parts.at(-1) ?? null) : null;
  const endIsCurrent = Boolean(
    endPart && /^(present|current)$/i.test(endPart.trim()),
  );

  return {
    startDate: parseResumeDatePart(startPart),
    endDate: endIsCurrent ? null : parseResumeDatePart(endPart),
    isCurrent: endIsCurrent,
  };
}

export function formatEntryDateRange(
  entry: ResumeDraftEntry,
  draft: ResumeDraft,
): string | null {
  // Preserve a deliberately written or translated range. Imported ranges
  // still get the usual month formatting from their structured endpoints.
  if (
    entry.dateRange &&
    (draft.writtenLanguage ||
      entry.sourceRefs.some(
        (ref) =>
          ref.sourceId === `draft:${draft.id}:field:${entry.id}:dateRange`,
      ))
  )
    return entry.dateRange;
  const formatted =
    entry.entryType === "education" && !entry.isCurrent
      ? formatEducationDateRange(entry.startDate, entry.endDate)
      : formatDateRange(entry.startDate, entry.endDate, entry.isCurrent);
  return formatted ?? entry.dateRange;
}

export function selectCanonicalDateRange(input: {
  profileDateRange: string | null;
  generatedDateRange: string | null | undefined;
}): string | null {
  if (input.profileDateRange) {
    return input.profileDateRange;
  }

  return isPlausibleResumeDateRange(input.generatedDateRange)
    ? (input.generatedDateRange?.trim() ?? null)
    : null;
}

function resolveSlashDateMonth(
  firstToken: string,
  secondToken: string,
  firstGroup: number,
  secondGroup: number,
) {
  return firstGroup > 12
    ? secondGroup
    : secondGroup > 12
      ? firstGroup
      : firstToken.length === 2 && secondToken.length === 2
        ? secondGroup
        : firstGroup;
}
