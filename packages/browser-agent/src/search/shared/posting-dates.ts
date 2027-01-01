import { z } from "zod";

export const MS_PER_DAY = 86_400_000;

const MS_PER_HOUR = 3_600_000;

const MS_PER_MINUTE = 60_000;

const MAX_SAFE_DATE_MS = 8_640_000_000_000_000;

/**
 * Parse a standalone published date or relative age string (such as
 * "Posted Today", "Posted 3 Days Ago", "Posted 30+ Days Ago", "4d", "2w",
 * "1mo", "New", or an ISO date) into an ISO-8601 timestamp.
 *
 * Strictly requires short, date-shaped tokens so ordinary listing prose is
 * never misread as a posting date.
 */
export function parseRelativePostingDate(
  rawText: string,
  referenceMs = Date.now(),
): string | null {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 80) return null;

  const normalized = trimmed
    .replace(/^(?:re)?posted\s*(?:on\s*)?:?\s*/iu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized) return null;
  const lower = normalized.toLowerCase();

  if (
    lower === "today" ||
    lower === "just now" ||
    lower === "just posted" ||
    lower === "now" ||
    lower === "new"
  ) {
    return new Date(referenceMs).toISOString();
  }
  if (lower === "yesterday") {
    return new Date(referenceMs - MS_PER_DAY).toISOString();
  }
  if (/^(?:an?\s+)?(?:min(?:ute)?|hr|hour)\s+ago$/iu.test(lower)) {
    return new Date(referenceMs).toISOString();
  }
  if (/^a\s+day\s+ago$/iu.test(lower)) {
    return new Date(referenceMs - MS_PER_DAY).toISOString();
  }
  if (/^a\s+week\s+ago$/iu.test(lower)) {
    return new Date(referenceMs - 7 * MS_PER_DAY).toISOString();
  }
  if (/^a\s+month\s+ago$/iu.test(lower)) {
    return new Date(referenceMs - 30 * MS_PER_DAY).toISOString();
  }
  if (/^a\s+year\s+ago$/iu.test(lower)) {
    return new Date(referenceMs - 365 * MS_PER_DAY).toISOString();
  }

  const relative =
    /^(over\s+|more\s+than\s+|>\s*)?(\d+)(\+)?\s*(minutes?|mins?|m(?!o|th)|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mths?|mos?|mo|years?|yrs?|y)(\+)?(?:\s+ago)?$/iu.exec(
      lower,
    );
  if (relative) {
    const strictlyOlder = Boolean(relative[1] || relative[3] || relative[5]);
    const amount = Number(relative[2]);
    const unit = relative[4] ?? "";
    if (Number.isFinite(amount) && amount >= 0) {
      const duration = /^y/iu.test(unit)
        ? 365 * MS_PER_DAY
        : /^mo|^mth/iu.test(unit)
          ? 30 * MS_PER_DAY
          : /^w/iu.test(unit)
            ? 7 * MS_PER_DAY
            : /^d/iu.test(unit)
              ? MS_PER_DAY
              : /^h/iu.test(unit)
                ? MS_PER_HOUR
                : MS_PER_MINUTE;
      const strictlyOlderSlack = strictlyOlder
        ? duration >= MS_PER_DAY
          ? MS_PER_DAY
          : 1
        : 0;
      const timestamp = referenceMs - amount * duration - strictlyOlderSlack;
      if (
        Number.isFinite(timestamp) &&
        Math.abs(timestamp) <= MAX_SAFE_DATE_MS
      ) {
        return new Date(timestamp).toISOString();
      }
    }
    return null;
  }

  if (
    /^\d{4}-\d{2}-\d{2}(?:[t\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?$/iu.test(
      normalized,
    )
  ) {
    const parsed = Date.parse(normalized);
    if (Number.isFinite(parsed) && Math.abs(parsed) <= MAX_SAFE_DATE_MS) {
      return new Date(parsed).toISOString();
    }
  }

  const monthFirst =
    /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/iu.exec(
      normalized,
    );
  const dayFirst = monthFirst
    ? null
    : /^(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:,?\s+(\d{4}))?$/iu.exec(
        normalized,
      );
  const match = monthFirst ?? dayFirst;
  if (match) {
    const rawMonth = monthFirst ? match[1] : match[2];
    const monthToken = (rawMonth ?? "").slice(0, 3);
    const day = Number(monthFirst ? match[2] : match[1]);
    const explicitYear = match[3] ? Number(match[3]) : null;
    if (day >= 1 && day <= 31) {
      const refYear = new Date(referenceMs).getUTCFullYear();
      const buildDate = (year: number) =>
        Date.parse(`${monthToken} ${day}, ${year} 00:00:00Z`);
      if (explicitYear !== null) {
        const parsed = buildDate(explicitYear);
        if (Number.isFinite(parsed) && Math.abs(parsed) <= MAX_SAFE_DATE_MS) {
          return new Date(parsed).toISOString();
        }
      } else {
        let candidate = buildDate(refYear);
        if (
          Number.isFinite(candidate) &&
          candidate > referenceMs + 7 * MS_PER_DAY
        ) {
          candidate = buildDate(refYear - 1);
        }
        if (
          Number.isFinite(candidate) &&
          Math.abs(candidate) <= MAX_SAFE_DATE_MS
        ) {
          return new Date(candidate).toISOString();
        }
      }
    }
  }

  return null;
}

export function publicationDate(
  value: string | null | undefined,
): string | null {
  const raw = value?.trim();
  if (!raw || !absoluteDate.safeParse(raw).success) return null;
  const time = Date.parse(raw);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

// Date.parse alone supplies missing dates (e.g. the year in "May 2").
// Only complete dates and timestamps belong in the durable publication field.
export const absoluteDate = z.union([
  z.string().date(),
  z.string().datetime({ offset: true }),
]);
