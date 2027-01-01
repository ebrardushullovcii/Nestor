export const MS_PER_DAY = 86_400_000;

function parseObservedPostingDate(
  job: {
    postedAt?: string | null | undefined;
    postedAtText?: string | null | undefined;
    postedText?: string | null | undefined;
  },
  referenceDate: Date,
): Date | null {
  const iso = job.postedAt?.trim();
  if (iso) {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return new Date(parsed);
  }
  const rawText = (job.postedAtText ?? job.postedText ?? "").trim();
  if (!rawText) return null;
  const lower = rawText.toLowerCase();
  if (/\b(?:today|just now|now)\b/iu.test(lower)) return referenceDate;
  if (/\byesterday\b/iu.test(lower))
    return new Date(referenceDate.getTime() - MS_PER_DAY);
  if (/\b(?:an?\s+)?(?:min(?:ute)?|hr|hour)\s+ago\b/iu.test(lower))
    return referenceDate;
  if (/\ba\s+day\s+ago\b/iu.test(lower))
    return new Date(referenceDate.getTime() - MS_PER_DAY);
  if (/\ba\s+week\s+ago\b/iu.test(lower))
    return new Date(referenceDate.getTime() - 7 * MS_PER_DAY);
  if (/\ba\s+month\s+ago\b/iu.test(lower))
    return new Date(referenceDate.getTime() - 30 * MS_PER_DAY);
  if (/\ba\s+year\s+ago\b/iu.test(lower))
    return new Date(referenceDate.getTime() - 365 * MS_PER_DAY);

  const relative =
    /(?:^|[^\d])(over\s+|more\s+than\s+|>\s*)?(\d+)(\+)?\s*(minutes?|mins?|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mths?|mos?|years?|yrs?|y)(\+)?(?:\s+ago)?(?:\b|$)/iu.exec(
      lower,
    );
  if (relative) {
    const strictlyOlder = Boolean(relative[1] || relative[3] || relative[5]);
    const amount = Number(relative[2]);
    const unit = relative[4] ?? "";
    if (Number.isFinite(amount) && amount >= 0) {
      const days = /^y/iu.test(unit)
        ? amount * 365
        : /^mo|^mth/iu.test(unit)
          ? amount * 30
          : /^w/iu.test(unit)
            ? amount * 7
            : /^d/iu.test(unit)
              ? amount
              : 0;
      const timestamp =
        referenceDate.getTime() - days * MS_PER_DAY - (strictlyOlder ? 1 : 0);
      if (Number.isFinite(timestamp)) return new Date(timestamp);
    }
  }
  if (
    /\b\d{4}-\d{2}-\d{2}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/iu.test(
      rawText,
    )
  ) {
    const parsed = Date.parse(rawText);
    if (Number.isFinite(parsed)) return new Date(parsed);
  }
  return null;
}

/**
 * Concise factual summary of observed posting dates on a read page relative to
 * the configured recency window. Pure fact for the model (ADR 0079): never
 * forces a stop or drops results.
 */
export function summarizeObservedPageDates(
  jobs: ReadonlyArray<{
    postedAt?: string | null | undefined;
    postedAtText?: string | null | undefined;
    postedText?: string | null | undefined;
  }>,
  windowDays: number | null,
  referenceDate: Date,
): string | null {
  if (windowDays === null || jobs.length === 0) return null;
  const cutoffMs = referenceDate.getTime() - windowDays * MS_PER_DAY;
  let datedCount = 0;
  let outsideWindowCount = 0;
  let newestMs = -Infinity;
  let oldestMs = Infinity;
  for (const job of jobs) {
    const observed = parseObservedPostingDate(job, referenceDate);
    if (!observed) continue;
    const ms = observed.getTime();
    datedCount += 1;
    if (ms < cutoffMs) outsideWindowCount += 1;
    if (ms > newestMs) newestMs = ms;
    if (ms < oldestMs) oldestMs = ms;
  }
  if (datedCount === 0) return null;
  const newestDate = new Date(newestMs).toISOString().slice(0, 10);
  const oldestDate = new Date(oldestMs).toISOString().slice(0, 10);
  const withinWindowCount = datedCount - outsideWindowCount;
  const range =
    newestDate === oldestDate
      ? newestDate
      : `newest ${newestDate}, oldest ${oldestDate}`;
  return `Observed posting dates on this page: ${datedCount} of ${jobs.length} extracted ${jobs.length === 1 ? "card" : "cards"} dated (${range}); ${outsideWindowCount} outside the ${windowDays}-day window (${withinWindowCount} within).`;
}
