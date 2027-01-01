const FRESH_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

import { type AssistantHandleStore } from "../../turns/tool-kit";

import { type JobSourceProbeResult } from "../../../job-sites/probing/source-probe-evidence";

/** Parses an ISO date/timestamp or relative posting age ("3 days ago", "2mo") into epoch ms. */
function parseObservedPostedAtMs(
  raw: string | null | undefined,
  nowMs: number,
): number | null {
  const text = raw?.trim();
  if (!text) return null;
  const direct = Date.parse(text);
  if (Number.isFinite(direct)) return direct;
  const lower = text.toLowerCase();
  if (lower === "today" || lower === "just now") return nowMs;
  if (lower === "yesterday") return nowMs - DAY_MS;
  const relative = lower.match(
    /(?:^|\b)(\d+)\s*\+?\s*(h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)\b/u,
  );
  if (!relative) return null;
  const count = Number(relative[1]);
  if (!Number.isFinite(count) || count < 0) return null;
  const unit = relative[2]!;
  if (unit.startsWith("h")) return nowMs - count * 3_600_000;
  if (unit.startsWith("d")) return nowMs - count * DAY_MS;
  if (unit.startsWith("w")) return nowMs - count * 7 * DAY_MS;
  if (unit.startsWith("mo")) return nowMs - count * 30 * DAY_MS;
  if (unit.startsWith("y")) return nowMs - count * 365 * DAY_MS;
  return null;
}

interface SourceFreshnessSummary {
  windowDays: number;
  recent7d: number;
  recent30d: number;
  olderThan30d: number;
  expired: number;
  undated: number;
  unsavedRecent30d: number;
  newestPostedAt: string | null;
  oldestPostedAt: string | null;
}

export function sourcePreview(
  {
    sampleJobs,
    sampleJobCount,
    pageLinks,
    pageControls,
    canonicalUrl,
  }: JobSourceProbeResult,
  handles: AssistantHandleStore,
  savedIds: (number | null)[],
  nowMs: number,
) {
  function preview<T>(label: string, items: T[]) {
    const first = items.slice(0, 8);
    const stored = items.length ? handles.put(label, items) : null;
    return {
      first,
      read: stored ? { handle: stored.handle, cursor: 0, limit: 8 } : undefined,
      next:
        stored && items.length > first.length
          ? { handle: stored.handle, cursor: first.length, limit: 10 }
          : null,
    };
  }
  const { rows, listings } = listingPreviews(
    sampleJobs,
    handles,
    savedIds,
    canonicalUrl,
  );
  const jobs = preview(`Listings from ${canonicalUrl}`, listings);
  const unsaved = listings.flatMap(
    ({ title, company, location, postedAt, url, savedJobId, readPosting }) =>
      url && savedJobId === null
        ? [{ title, company, location, postedAt, url, readPosting }]
        : [],
  );
  const readUnsaved = unsaved.length
    ? {
        handle: handles.put(
          `Unsaved posting URLs from ${canonicalUrl}`,
          unsaved,
        ).handle,
        cursor: 0,
        limit: 20,
      }
    : undefined;
  const { freshness, readFreshUnsaved } = summarizeFreshness(
    listings,
    handles,
    { sampleJobCount, canonicalUrl, nowMs },
  );
  const saved = savedIds.filter((id) => id !== null).length;
  const coverage =
    sampleJobCount === null
      ? null
      : {
          saved,
          unsaved: unsaved.length,
          withoutUrl: rows.length - saved - unsaved.length,
        };
  const links = preview(
    `Unverified links from ${canonicalUrl}`,
    pageLinks ?? [],
  );
  const controls = preview(
    `Control labels from ${canonicalUrl}`,
    pageControls ?? [],
  );

  return {
    jobs,
    links,
    controls,
    savedIds,
    coverage,
    freshness,
    readUnsaved,
    readFreshUnsaved,
  };
}

function listingPreviews(
  sampleJobs: JobSourceProbeResult["sampleJobs"],
  handles: AssistantHandleStore,
  savedIds: (number | null)[],
  canonicalUrl: string | null,
) {
  // Assign detail cursors in the original order before projecting a subset.
  const rows = sampleJobs.map((job, index) => ({
    ...job,
    savedJobId: savedIds[index]!,
  }));
  const postings = rows.some((job) => job.description || job.pageContext)
    ? handles.put(`Postings from ${canonicalUrl}`, rows)
    : null;
  const listings = rows.map(({ description, ...listing }, cursor) => ({
    ...listing,
    ...((description || listing.pageContext) && postings
      ? { readPosting: { handle: postings.handle, cursor, limit: 1 } }
      : {}),
  }));

  return { rows, listings };
}
function summarizeFreshness(
  listings: ReturnType<typeof listingPreviews>["listings"],
  handles: AssistantHandleStore,
  {
    sampleJobCount,
    canonicalUrl,
    nowMs,
  }: {
    sampleJobCount: number | null;
    canonicalUrl: string | null;
    nowMs: number;
  },
) {
  let recent7d = 0;
  let recent30d = 0;
  let olderThan30d = 0;
  let expired = 0;
  let undated = 0;
  let newestMs: number | null = null;
  let newestPostedAt: string | null = null;
  let oldestMs: number | null = null;
  let oldestPostedAt: string | null = null;
  const freshUnsavedScored: {
    postedMs: number;
    entry: {
      title: string;
      company: string | null;
      location: string | null;
      postedAt: string | null | undefined;
      url: string;
      readPosting?: { handle: string; cursor: number; limit: number };
    };
  }[] = [];
  for (const listing of listings) {
    const validThroughMs = listing.validThrough
      ? Date.parse(listing.validThrough)
      : Number.NaN;
    if (Number.isFinite(validThroughMs) && validThroughMs < nowMs) {
      expired += 1;
      continue;
    }
    const postedMs = parseObservedPostedAtMs(listing.postedAt, nowMs);
    if (postedMs === null) {
      undated += 1;
      continue;
    }
    const ageMs = nowMs - postedMs;
    if (ageMs <= 7 * DAY_MS) recent7d += 1;
    if (ageMs <= FRESH_WINDOW_DAYS * DAY_MS) {
      recent30d += 1;
      if (listing.url && listing.savedJobId === null) {
        freshUnsavedScored.push({
          postedMs,
          entry: {
            title: listing.title,
            company: listing.company,
            location: listing.location,
            postedAt: listing.postedAt,
            url: listing.url,
            ...(listing.readPosting
              ? { readPosting: listing.readPosting }
              : {}),
          },
        });
      }
    } else {
      olderThan30d += 1;
    }
    const label = listing.postedAt ?? new Date(postedMs).toISOString();
    if (newestMs === null || postedMs > newestMs) {
      newestMs = postedMs;
      newestPostedAt = label;
    }
    if (oldestMs === null || postedMs < oldestMs) {
      oldestMs = postedMs;
      oldestPostedAt = label;
    }
  }
  freshUnsavedScored.sort((left, right) => right.postedMs - left.postedMs);
  const readFreshUnsaved = freshUnsavedScored.length
    ? {
        handle: handles.put(
          `Fresh unsaved postings (<=${FRESH_WINDOW_DAYS}d) from ${canonicalUrl}`,
          freshUnsavedScored.map((item) => item.entry),
        ).handle,
        cursor: 0,
        limit: 20,
      }
    : undefined;
  const freshness: SourceFreshnessSummary | null =
    sampleJobCount === null
      ? null
      : {
          windowDays: FRESH_WINDOW_DAYS,
          recent7d,
          recent30d,
          olderThan30d,
          expired,
          undated,
          unsavedRecent30d: freshUnsavedScored.length,
          newestPostedAt,
          oldestPostedAt,
        };

  return { freshness, readFreshUnsaved };
}
