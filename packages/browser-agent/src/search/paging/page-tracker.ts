import type { ListingCard } from "@nestor/contracts";
import { postingUrlKey } from "../shared/known-postings";
import { MS_PER_DAY, parseRelativePostingDate } from "../shared/posting-dates";

interface PaginationWindowTrackerOptions {
  postedWithinCutoffMs?: number | null;
  postedWithinDays?: number | null;
  depth?: "quick" | "thorough";
  /**
   * True when the feed lists only currently open active requisitions (never a
   * historical archive). Posting date is kept as a factual field without
   * dropping unseen active openings or stopping on a date cutoff.
   */
  listsOnlyActiveOpenings?: boolean;
}

export interface PaginationProgressFact {
  pagesEvaluated: number;
  undatedPagesEvaluated: number;
  consecutiveUndatedPages: number;
  totalUniqueCards: number;
  undatedUniqueCards: number;
  newUniqueOnPage: number;
  alreadySeenOnPage: number;
  consecutiveZeroNetNewPages: number;
  consecutiveAllSeenPages: number;
}

export interface PaginationPageEvaluation {
  /** Cards retained for downstream acceptance (in-window + undated). */
  keepCards: ListingCard[];
  /** Number of dated cards skipped on this page for being strictly older than cutoff. */
  outsideWindowOnPage: number;
  /** Number of distinct listing URLs on this page not observed earlier in this stream. */
  newUniqueOnPage: number;
  /** Number of distinct retained listing URLs on this page already known or seen. */
  alreadySeenOnPage: number;
  /** True when the page lacked enough dated listings to infer chronological order. */
  isUndatedPage: boolean;
  /** Non-null when chronological window, Quick-refresh exhaustion, or a duplicate loop justifies stopping pagination. */
  stopReason: "posted_within" | "already_seen" | "duplicate_loop" | null;
  /** Human-readable collector note explaining why pagination stopped early. */
  stopNote: string | null;
  /** Snapshot of cumulative factual pagination progress in this stream. */
  progress: PaginationProgressFact;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] ?? 0;
  if (sorted.length % 2 === 1) return upper;
  const lower = sorted[mid - 1] ?? upper;
  return (lower + upper) / 2;
}

function cardPostedMs(card: ListingCard): number | null {
  // Relative labels can inform pagination without becoming published timestamps.
  const raw =
    card.postedAt ??
    card.providerFacts?.postedAt ??
    (card.postedAtText && card.postedAtObservedAt
      ? parseRelativePostingDate(
          card.postedAtText,
          Date.parse(card.postedAtObservedAt),
        )
      : null);
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** One list being followed: which listings it showed and how its recent pages looked. */
class PageTrack {
  readonly cutoffMs: number | null;
  readonly quick: boolean;
  readonly windowLabel: string;
  readonly countedOutsideUrls = new Set<string>();
  readonly seenUrls = new Set<string>();
  readonly undatedUrls = new Set<string>();
  pagesEvaluated = 0;
  undatedPagesEvaluated = 0;
  consecutiveUndatedPages = 0;
  consecutiveZeroNetNewPages = 0;
  lastNewUniqueOnPage = 0;
  lastAlreadySeenOnPage = 0;
  sawInWindowPage = false;
  sawStrictlyOlderPage = false;
  previousMedianMs: number | null = null;
  consecutiveAllExpiredPages = 0;
  consecutiveMostlyExpiredPages = 0;
  consecutiveAllSeenChronologicalPages = 0;
  consecutiveAllSeenUndatedPages = 0;
  chronologicalDatedPages = 0;

  constructor(options: PaginationWindowTrackerOptions) {
    const activeOnly = options.listsOnlyActiveOpenings === true;
    this.cutoffMs =
      !activeOnly &&
      typeof options.postedWithinCutoffMs === "number" &&
      Number.isFinite(options.postedWithinCutoffMs)
        ? options.postedWithinCutoffMs
        : null;
    // Active-openings catalogs walk provider pagination to exhaustion and rely
    // on persisted deduplication to skip downstream work; keep Quick seen-page
    // early stops for chronological aggregators.
    this.quick = !activeOnly && options.depth === "quick";
    this.windowLabel =
      options.postedWithinDays === 7
        ? "7-day"
        : options.postedWithinDays === 30
          ? "30-day"
          : "date";
  }
}

/** One page's listings, sorted by what they say about the list's age. */
interface PageFacts {
  keepCards: ListingCard[];
  datedTimes: number[];
  outsideWindowOnPage: number;
  inWindowDated: number;
  newUniqueOnPage: number;
  alreadySeenOnPage: number;
  distinctCards: number;
  /** A Quick search already has every listing this page would add. */
  allKeptKnown: boolean;
}

interface PageStop {
  reason: NonNullable<PaginationPageEvaluation["stopReason"]>;
  note: string;
}

function progressOf(track: PageTrack): PaginationProgressFact {
  return {
    pagesEvaluated: track.pagesEvaluated,
    undatedPagesEvaluated: track.undatedPagesEvaluated,
    consecutiveUndatedPages: track.consecutiveUndatedPages,
    totalUniqueCards: track.seenUrls.size,
    undatedUniqueCards: track.undatedUrls.size,
    newUniqueOnPage: track.lastNewUniqueOnPage,
    alreadySeenOnPage: track.lastAlreadySeenOnPage,
    consecutiveZeroNetNewPages: track.consecutiveZeroNetNewPages,
    consecutiveAllSeenPages: Math.max(
      track.consecutiveAllSeenChronologicalPages,
      track.consecutiveAllSeenUndatedPages,
    ),
  };
}

function readPage(
  track: PageTrack,
  pageCards: readonly ListingCard[],
  knownUrls: ReadonlySet<string> | undefined,
): PageFacts {
  const keepCards: ListingCard[] = [];
  const datedTimes: number[] = [];
  let outsideWindowOnPage = 0;
  let inWindowDated = 0;
  let newUniqueOnPage = 0;
  const seenOnPage = new Set<string>();
  for (const card of pageCards) {
    const key = postingUrlKey(card.url);
    const first = !seenOnPage.has(key);
    seenOnPage.add(key);
    if (first && !track.seenUrls.has(key)) {
      track.seenUrls.add(key);
      newUniqueOnPage++;
    }
    const postedMs = cardPostedMs(card);
    if (postedMs === null) {
      track.undatedUrls.add(key);
    } else {
      track.undatedUrls.delete(key);
      if (first) datedTimes.push(postedMs);
      if (track.cutoffMs !== null && postedMs < track.cutoffMs) {
        if (first) {
          outsideWindowOnPage++;
          track.countedOutsideUrls.add(key);
        }
        continue;
      }
      if (first) inWindowDated++;
    }
    track.countedOutsideUrls.delete(key);
    keepCards.push(card);
  }
  let alreadySeenOnPage = 0;
  let allKeptKnown = false;
  if (knownUrls && keepCards.length > 0) {
    const known = new Set([...knownUrls].map(postingUrlKey));
    const kept = new Set(keepCards.map((card) => postingUrlKey(card.url)));
    for (const key of kept) if (known.has(key)) alreadySeenOnPage++;
    allKeptKnown = track.quick && alreadySeenOnPage === kept.size;
  }
  track.lastNewUniqueOnPage = newUniqueOnPage;
  track.lastAlreadySeenOnPage = alreadySeenOnPage;
  return {
    keepCards,
    datedTimes,
    outsideWindowOnPage,
    inWindowDated,
    newUniqueOnPage,
    alreadySeenOnPage,
    distinctCards: seenOnPage.size,
    allKeptKnown,
  };
}

function duplicateLoop(track: PageTrack): PageStop | null {
  return track.consecutiveZeroNetNewPages >= 2
    ? {
        reason: "duplicate_loop",
        note: `Stopped pagination after ${track.consecutiveZeroNetNewPages} consecutive pages returned zero new unique listing URLs (${track.seenUrls.size} unique listings collected).`,
      }
    : null;
}

/**
 * Undated or sparsely dated page (e.g. a single dated pin among undated rows):
 * do not infer chronological order, but still track duplicate loops and
 * Quick-mode consecutive already-seen exhaustion across undated pages.
 */
function followUndatedPage(track: PageTrack, page: PageFacts): PageStop | null {
  track.undatedPagesEvaluated++;
  track.consecutiveUndatedPages++;
  track.consecutiveAllExpiredPages = 0;
  track.consecutiveMostlyExpiredPages = 0;
  track.consecutiveAllSeenChronologicalPages = 0;
  const loop = duplicateLoop(track);
  if (loop) return loop;
  if (!page.allKeptKnown) {
    track.consecutiveAllSeenUndatedPages = 0;
    return null;
  }
  track.consecutiveAllSeenUndatedPages++;
  return track.consecutiveAllSeenUndatedPages >= 3
    ? {
        reason: "already_seen",
        note: `Stopped Quick refresh after ${track.consecutiveAllSeenUndatedPages} consecutive undated pages of already-seen listings; run a Thorough search to scan deeper pages.`,
      }
    : null;
}

function followDatedPage(track: PageTrack, page: PageFacts): PageStop | null {
  track.consecutiveUndatedPages = 0;
  track.consecutiveAllSeenUndatedPages = 0;
  const pageMedianMs = median(page.datedTimes);
  // Allow 1-day slack for timezone/relative-rounding jitter once we have
  // observed in-window pages; before seeing any in-window page, require
  // strictly non-increasing medians so oldest-first boards are never cut short.
  const slackMs = track.sawInWindowPage ? MS_PER_DAY : 0;
  const previous = track.previousMedianMs;
  const nonIncreasing = previous === null || pageMedianMs <= previous + slackMs;
  if (previous !== null && pageMedianMs < previous)
    track.sawStrictlyOlderPage = true;
  if (nonIncreasing) {
    track.chronologicalDatedPages++;
  } else {
    // Dates moved meaningfully newer than the prior page -> not sorted newest-first.
    track.chronologicalDatedPages = 1;
    track.sawStrictlyOlderPage = false;
    track.consecutiveAllExpiredPages = 0;
    track.consecutiveMostlyExpiredPages = 0;
    track.consecutiveAllSeenChronologicalPages = 0;
  }
  track.previousMedianMs = pageMedianMs;
  const provenNewestFirst = track.sawInWindowPage || track.sawStrictlyOlderPage;
  return (
    pastTheWindow(track, page, {
      pageMedianMs,
      nonIncreasing,
      provenNewestFirst,
    }) ??
    allSeenInOrder(track, page, { nonIncreasing, provenNewestFirst }) ??
    duplicateLoop(track)
  );
}

function pastTheWindow(
  track: PageTrack,
  page: PageFacts,
  order: {
    pageMedianMs: number;
    nonIncreasing: boolean;
    provenNewestFirst: boolean;
  },
): PageStop | null {
  const { cutoffMs } = track;
  if (cutoffMs === null) return null;
  const { pageMedianMs, nonIncreasing, provenNewestFirst } = order;
  if (pageMedianMs >= cutoffMs && page.inWindowDated > 0)
    track.sawInWindowPage = true;
  if (page.inWindowDated === 0 && nonIncreasing) {
    track.consecutiveAllExpiredPages++;
    track.consecutiveMostlyExpiredPages++;
  } else if (
    track.sawInWindowPage &&
    nonIncreasing &&
    page.datedTimes.length >= 10 &&
    pageMedianMs < cutoffMs &&
    page.outsideWindowOnPage / page.datedTimes.length >= 0.9
  ) {
    track.consecutiveAllExpiredPages = 0;
    track.consecutiveMostlyExpiredPages++;
  } else {
    track.consecutiveAllExpiredPages = 0;
    track.consecutiveMostlyExpiredPages = 0;
  }
  if (
    !provenNewestFirst ||
    (track.consecutiveAllExpiredPages < 2 &&
      track.consecutiveMostlyExpiredPages < 3)
  )
    return null;
  const runLength = Math.max(
    track.consecutiveAllExpiredPages,
    track.consecutiveMostlyExpiredPages,
  );
  return {
    reason: "posted_within",
    note: `Stopped pagination after ${runLength} consecutive chronological pages fell past the ${track.windowLabel} filter (${track.countedOutsideUrls.size} older listings skipped).`,
  };
}

function allSeenInOrder(
  track: PageTrack,
  page: PageFacts,
  order: { nonIncreasing: boolean; provenNewestFirst: boolean },
): PageStop | null {
  if (!page.allKeptKnown || !order.nonIncreasing) {
    track.consecutiveAllSeenChronologicalPages = 0;
    return null;
  }
  track.consecutiveAllSeenChronologicalPages++;
  return order.provenNewestFirst &&
    track.chronologicalDatedPages >= 2 &&
    track.consecutiveAllSeenChronologicalPages >= 2
    ? {
        reason: "already_seen",
        note: "Stopped Quick refresh after 2 consecutive chronological pages of already-seen listings; run a Thorough search to scan older pages.",
      }
    : null;
}

function evaluatePage(
  track: PageTrack,
  pageCards: readonly ListingCard[],
  knownUrls?: ReadonlySet<string>,
): PaginationPageEvaluation {
  const page = readPage(track, pageCards, knownUrls);
  let isUndatedPage = false;
  let stop: PageStop | null = null;
  if (page.distinctCards === 0) {
    track.consecutiveAllExpiredPages = 0;
    track.consecutiveMostlyExpiredPages = 0;
    track.consecutiveAllSeenChronologicalPages = 0;
    track.consecutiveAllSeenUndatedPages = 0;
  } else {
    track.pagesEvaluated++;
    track.consecutiveZeroNetNewPages =
      page.newUniqueOnPage === 0 ? track.consecutiveZeroNetNewPages + 1 : 0;
    isUndatedPage =
      page.datedTimes.length < Math.min(2, page.distinctCards) ||
      page.datedTimes.length * 2 < page.distinctCards;
    stop = isUndatedPage
      ? followUndatedPage(track, page)
      : followDatedPage(track, page);
  }
  return {
    keepCards: page.keepCards,
    outsideWindowOnPage: page.outsideWindowOnPage,
    newUniqueOnPage: page.newUniqueOnPage,
    alreadySeenOnPage: page.alreadySeenOnPage,
    isUndatedPage,
    stopReason: stop?.reason ?? null,
    stopNote: stop?.note ?? null,
    progress: progressOf(track),
  };
}

/**
 * Pure source-generic tracker for feed/pagination exhaustion and factual
 * pagination progress (ADR 0079: zero hardcoded page or card caps).
 *
 * Uses only observed posting dates, in-run unique URL dedup, and already-known
 * / seen-cursor facts:
 * - Filters strictly dated out-of-window cards so stale archives do not flood
 *   durable queues, while always keeping undated cards.
 * - Stops chronological newest-first pagination after consecutive pages fall
 *   past `postedWithinCutoffMs` (2 consecutive 100%-expired pages, or 3
 *   consecutive >=90%-expired pages once earlier pages proved newest-first
 *   order and medians stay below cutoff — tolerating rare pinned/bumped cards).
 * - Stops repeated-card / duplicate pagination loops after 2 consecutive
 *   non-empty pages produce zero net-new unique listing URLs in the stream.
 * - In Quick mode (`depth === "quick"`), stops after 2 consecutive dated
 *   chronological pages OR 3 consecutive undated/sparsely-dated pages whose
 *   retained listings are 100% already known/seen for the current search goals.
 */
export function createPaginationWindowTracker(
  options: PaginationWindowTrackerOptions,
) {
  const track = new PageTrack(options);
  return {
    get outsideWindowCount(): number {
      return track.countedOutsideUrls.size;
    },
    snapshot: (): PaginationProgressFact => progressOf(track),
    evaluatePage: (
      pageCards: readonly ListingCard[],
      knownUrls?: ReadonlySet<string>,
    ): PaginationPageEvaluation => evaluatePage(track, pageCards, knownUrls),
  };
}
