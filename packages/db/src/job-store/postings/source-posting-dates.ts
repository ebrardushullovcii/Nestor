import type { SourcePostingDate } from "@nestor/contracts";

const SOURCE_KIND_PRIORITY: Record<SourcePostingDate["sourceKind"], number> = {
  employer_ats: 3,
  employer_direct: 2,
  board: 1,
};

export function toValidMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function classifyPostingDateSource(input: {
  url: string;
  company: string;
  atsProvider?: string | null | undefined;
  isEmployerOrAtsUrl: (url: string, company: string) => boolean;
}): SourcePostingDate["sourceKind"] {
  if (input.atsProvider?.trim()) return "employer_ats";
  if (input.isEmployerOrAtsUrl(input.url, input.company)) {
    return "employer_direct";
  }
  return "board";
}

export function extractSourcePostingDatesFromJob(input: {
  url: string;
  company: string;
  sourceId: string;
  sourceLabel: string;
  postedAt: string | null;
  facts?:
    | {
        atsProvider?: string | null | undefined;
        employerPosting?:
          | { pageUrl: string; postedAt?: string | undefined }
          | undefined;
        sourcePostingDates?: readonly SourcePostingDate[] | undefined;
      }
    | undefined;
  isEmployerOrAtsUrl: (url: string, company: string) => boolean;
}): SourcePostingDate[] {
  const entries: SourcePostingDate[] = [];
  if (input.facts?.sourcePostingDates?.length) {
    for (const item of input.facts.sourcePostingDates) {
      const ms = toValidMs(item.postedAt);
      if (ms > 0) {
        entries.push({ ...item, postedAt: new Date(ms).toISOString() });
      }
    }
  }
  const employerPostedMs = toValidMs(input.facts?.employerPosting?.postedAt);
  if (employerPostedMs > 0 && input.facts?.employerPosting) {
    entries.push({
      sourceKind: "employer_ats",
      sourceId: input.facts.atsProvider?.trim() || input.sourceId,
      sourceLabel: input.facts.atsProvider?.trim() || input.sourceLabel,
      url: input.facts.employerPosting.pageUrl,
      postedAt: new Date(employerPostedMs).toISOString(),
    });
  }
  const ownMs = toValidMs(input.postedAt);
  if (ownMs > 0) {
    entries.push({
      sourceKind: classifyPostingDateSource({
        url: input.url,
        company: input.company,
        atsProvider: input.facts?.atsProvider,
        isEmployerOrAtsUrl: input.isEmployerOrAtsUrl,
      }),
      sourceId: input.sourceId,
      sourceLabel: input.sourceLabel,
      url: input.url,
      postedAt: new Date(ownMs).toISOString(),
    });
  }
  return entries;
}

export function mergeSourcePostingDates(input: {
  existing: readonly SourcePostingDate[];
  incoming: readonly SourcePostingDate[];
  normalizeUrl: (url: string) => string;
  now: number;
  repostMinAdvanceMs: number;
  repostMaxFutureSkewMs: number;
}): SourcePostingDate[] {
  const byKey = new Map<string, SourcePostingDate>();
  const keyOf = (entry: SourcePostingDate) =>
    `${entry.sourceKind}|${input.normalizeUrl(entry.url)}`;

  for (const entry of input.existing) {
    const ms = toValidMs(entry.postedAt);
    if (ms <= 0) continue;
    byKey.set(keyOf(entry), {
      ...entry,
      postedAt: new Date(ms).toISOString(),
    });
  }

  for (const entry of input.incoming) {
    const incomingMs = toValidMs(entry.postedAt);
    if (incomingMs <= 0) continue;
    const normalizedEntry: SourcePostingDate = {
      ...entry,
      postedAt: new Date(incomingMs).toISOString(),
    };
    const key = keyOf(normalizedEntry);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, normalizedEntry);
      continue;
    }
    const prevMs = toValidMs(prev.postedAt);
    // Advance an existing same-source sighting's date only on a genuine
    // multi-week repost (ignoring ±1–2 day relative-age clock jitter).
    if (
      prevMs <= 0 ||
      (incomingMs > prevMs + input.repostMinAdvanceMs &&
        incomingMs <= input.now + input.repostMaxFutureSkewMs)
    ) {
      byKey.set(key, normalizedEntry);
    }
  }

  return [...byKey.values()].sort((left, right) => {
    const rankDiff =
      SOURCE_KIND_PRIORITY[right.sourceKind] -
      SOURCE_KIND_PRIORITY[left.sourceKind];
    if (rankDiff !== 0) return rankDiff;
    const leftUrl = input.normalizeUrl(left.url);
    const rightUrl = input.normalizeUrl(right.url);
    if (leftUrl !== rightUrl) return leftUrl < rightUrl ? -1 : 1;
    return left.postedAt < right.postedAt
      ? -1
      : left.postedAt > right.postedAt
        ? 1
        : 0;
  });
}

/**
 * Selects the authoritative `posted_at` timestamp (epoch ms) from per-source
 * dates: employer ATS dates strictly beat direct career page dates, which beat
 * third-party job board dates, regardless of ingest order.
 */
export function selectAuthoritativePostedAtMs(
  dates: readonly SourcePostingDate[],
): number {
  let bestPriority = 0;
  let bestMs = 0;
  for (const entry of dates) {
    const ms = toValidMs(entry.postedAt);
    if (ms <= 0) continue;
    const priority = SOURCE_KIND_PRIORITY[entry.sourceKind];
    if (priority > bestPriority || (priority === bestPriority && ms > bestMs)) {
      bestPriority = priority;
      bestMs = ms;
    }
  }
  return bestMs;
}
