import type { ListingCard } from "@nestor/contracts";
import { postingUrlKey } from "./known-listings";

const MS_PER_DAY = 86_400_000;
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
  const activeOnly = options.listsOnlyActiveOpenings === true;
  const cutoffMs =
    !activeOnly &&
    typeof options.postedWithinCutoffMs === "number" &&
    Number.isFinite(options.postedWithinCutoffMs)
      ? options.postedWithinCutoffMs
      : null;
  // Active-openings catalogs walk provider pagination to exhaustion and rely
  // on persisted deduplication to skip downstream work; keep Quick seen-page
  // early stops for chronological aggregators.
  const quick = !activeOnly && options.depth === "quick";
  const windowLabel =
    options.postedWithinDays === 7
      ? "7-day"
      : options.postedWithinDays === 30
        ? "30-day"
        : "date";

  const countedOutsideUrls = new Set<string>();
  const seenUrlsInStream = new Set<string>();
  const undatedUrlsInStream = new Set<string>();
  let pagesEvaluated = 0;
  let undatedPagesEvaluated = 0;
  let consecutiveUndatedPages = 0;
  let consecutiveZeroNetNewPages = 0;
  let lastNewUniqueOnPage = 0;
  let lastAlreadySeenOnPage = 0;
  let sawInWindowPage = false;
  let sawStrictlyOlderPage = false;
  let previousMedianMs: number | null = null;
  let consecutiveAllExpiredPages = 0;
  let consecutiveMostlyExpiredPages = 0;
  let consecutiveAllSeenChronologicalPages = 0;
  let consecutiveAllSeenUndatedPages = 0;
  let chronologicalDatedPages = 0;

  const progressSnapshot = (): PaginationProgressFact => ({
    pagesEvaluated,
    undatedPagesEvaluated,
    consecutiveUndatedPages,
    totalUniqueCards: seenUrlsInStream.size,
    undatedUniqueCards: undatedUrlsInStream.size,
    newUniqueOnPage: lastNewUniqueOnPage,
    alreadySeenOnPage: lastAlreadySeenOnPage,
    consecutiveZeroNetNewPages,
    consecutiveAllSeenPages: Math.max(
      consecutiveAllSeenChronologicalPages,
      consecutiveAllSeenUndatedPages,
    ),
  });

  return {
    get outsideWindowCount(): number {
      return countedOutsideUrls.size;
    },
    snapshot(): PaginationProgressFact {
      return progressSnapshot();
    },
    evaluatePage(
      pageCards: readonly ListingCard[],
      knownUrls?: ReadonlySet<string>,
    ): PaginationPageEvaluation {
      const keepCards: ListingCard[] = [];
      const datedTimes: number[] = [];
      let outsideWindowOnPage = 0;
      let inWindowDated = 0;
      let newUniqueOnPage = 0;
      const seenOnPage = new Set<string>();

      for (const card of pageCards) {
        const key = postingUrlKey(card.url);
        if (!seenOnPage.has(key) && !seenUrlsInStream.has(key)) {
          seenUrlsInStream.add(key);
          newUniqueOnPage++;
        }
        const postedMs = cardPostedMs(card);
        if (postedMs !== null) {
          undatedUrlsInStream.delete(key);
          if (!seenOnPage.has(key)) datedTimes.push(postedMs);
          if (cutoffMs !== null && postedMs < cutoffMs) {
            if (!seenOnPage.has(key)) {
              outsideWindowOnPage++;
              countedOutsideUrls.add(key);
            }
            seenOnPage.add(key);
            continue;
          }
          if (!seenOnPage.has(key)) inWindowDated++;
          countedOutsideUrls.delete(key);
        } else {
          undatedUrlsInStream.add(key);
          countedOutsideUrls.delete(key);
        }
        seenOnPage.add(key);
        keepCards.push(card);
      }

      const distinctCardsOnPage = seenOnPage.size;
      lastNewUniqueOnPage = newUniqueOnPage;

      let alreadySeenOnPage = 0;
      let allKeepCardsKnown = false;
      if (knownUrls && keepCards.length > 0) {
        const normalizedKnown = new Set([...knownUrls].map(postingUrlKey));
        const distinctKeepKeys = new Set(
          keepCards.map((card) => postingUrlKey(card.url)),
        );
        for (const key of distinctKeepKeys) {
          if (normalizedKnown.has(key)) alreadySeenOnPage++;
        }
        allKeepCardsKnown =
          distinctKeepKeys.size > 0 &&
          alreadySeenOnPage === distinctKeepKeys.size;
      }
      lastAlreadySeenOnPage = alreadySeenOnPage;

      if (distinctCardsOnPage === 0) {
        consecutiveAllExpiredPages = 0;
        consecutiveMostlyExpiredPages = 0;
        consecutiveAllSeenChronologicalPages = 0;
        consecutiveAllSeenUndatedPages = 0;
        return {
          keepCards,
          outsideWindowOnPage,
          newUniqueOnPage,
          alreadySeenOnPage,
          isUndatedPage: false,
          stopReason: null,
          stopNote: null,
          progress: progressSnapshot(),
        };
      }

      pagesEvaluated++;
      if (newUniqueOnPage === 0) {
        consecutiveZeroNetNewPages++;
      } else {
        consecutiveZeroNetNewPages = 0;
      }

      const minDatedForChronology = Math.min(2, distinctCardsOnPage);
      const isUndatedPage =
        datedTimes.length < minDatedForChronology ||
        datedTimes.length * 2 < distinctCardsOnPage;
      if (isUndatedPage) {
        // Undated or sparsely dated page (e.g. a single dated pin among undated rows):
        // do not infer chronological order, but still track duplicate loops and
        // Quick-mode consecutive already-seen exhaustion across undated pages.
        undatedPagesEvaluated++;
        consecutiveUndatedPages++;
        consecutiveAllExpiredPages = 0;
        consecutiveMostlyExpiredPages = 0;
        consecutiveAllSeenChronologicalPages = 0;

        if (consecutiveZeroNetNewPages >= 2) {
          return {
            keepCards,
            outsideWindowOnPage,
            newUniqueOnPage,
            alreadySeenOnPage,
            isUndatedPage: true,
            stopReason: "duplicate_loop",
            stopNote: `Stopped pagination after ${consecutiveZeroNetNewPages} consecutive pages returned zero new unique listing URLs (${seenUrlsInStream.size} unique listings collected).`,
            progress: progressSnapshot(),
          };
        }

        if (quick && knownUrls && keepCards.length > 0 && allKeepCardsKnown) {
          consecutiveAllSeenUndatedPages++;
          if (consecutiveAllSeenUndatedPages >= 3) {
            return {
              keepCards,
              outsideWindowOnPage,
              newUniqueOnPage,
              alreadySeenOnPage,
              isUndatedPage: true,
              stopReason: "already_seen",
              stopNote: `Stopped Quick refresh after ${consecutiveAllSeenUndatedPages} consecutive undated pages of already-seen listings; run a Thorough search to scan deeper pages.`,
              progress: progressSnapshot(),
            };
          }
        } else {
          consecutiveAllSeenUndatedPages = 0;
        }

        return {
          keepCards,
          outsideWindowOnPage,
          newUniqueOnPage,
          alreadySeenOnPage,
          isUndatedPage: true,
          stopReason: null,
          stopNote: null,
          progress: progressSnapshot(),
        };
      }

      consecutiveUndatedPages = 0;
      consecutiveAllSeenUndatedPages = 0;
      const pageMedianMs = median(datedTimes);
      // Allow 1-day slack for timezone/relative-rounding jitter once we have
      // observed in-window pages; before seeing any in-window page, require
      // strictly non-increasing medians so oldest-first boards are never cut short.
      const slackMs = sawInWindowPage ? MS_PER_DAY : 0;
      const nonIncreasing =
        previousMedianMs === null || pageMedianMs <= previousMedianMs + slackMs;
      if (previousMedianMs !== null && pageMedianMs < previousMedianMs) {
        sawStrictlyOlderPage = true;
      }
      if (nonIncreasing) {
        chronologicalDatedPages++;
      } else {
        // Dates moved meaningfully newer than the prior page -> not sorted newest-first.
        chronologicalDatedPages = 1;
        sawStrictlyOlderPage = false;
        consecutiveAllExpiredPages = 0;
        consecutiveMostlyExpiredPages = 0;
        consecutiveAllSeenChronologicalPages = 0;
      }
      previousMedianMs = pageMedianMs;
      const provenNewestFirst = sawInWindowPage || sawStrictlyOlderPage;

      if (cutoffMs !== null) {
        if (pageMedianMs >= cutoffMs && inWindowDated > 0) {
          sawInWindowPage = true;
        }
        if (inWindowDated === 0 && nonIncreasing) {
          consecutiveAllExpiredPages++;
          consecutiveMostlyExpiredPages++;
        } else if (
          sawInWindowPage &&
          nonIncreasing &&
          datedTimes.length >= 10 &&
          pageMedianMs < cutoffMs &&
          outsideWindowOnPage / datedTimes.length >= 0.9
        ) {
          consecutiveAllExpiredPages = 0;
          consecutiveMostlyExpiredPages++;
        } else {
          consecutiveAllExpiredPages = 0;
          consecutiveMostlyExpiredPages = 0;
        }

        if (
          provenNewestFirst &&
          (consecutiveAllExpiredPages >= 2 ||
            consecutiveMostlyExpiredPages >= 3)
        ) {
          const runLength = Math.max(
            consecutiveAllExpiredPages,
            consecutiveMostlyExpiredPages,
          );
          return {
            keepCards,
            outsideWindowOnPage,
            newUniqueOnPage,
            alreadySeenOnPage,
            isUndatedPage: false,
            stopReason: "posted_within",
            stopNote: `Stopped pagination after ${runLength} consecutive chronological pages fell past the ${windowLabel} filter (${countedOutsideUrls.size} older listings skipped).`,
            progress: progressSnapshot(),
          };
        }
      }

      if (quick && knownUrls && keepCards.length > 0 && nonIncreasing) {
        if (allKeepCardsKnown) {
          consecutiveAllSeenChronologicalPages++;
          if (
            provenNewestFirst &&
            chronologicalDatedPages >= 2 &&
            consecutiveAllSeenChronologicalPages >= 2
          ) {
            return {
              keepCards,
              outsideWindowOnPage,
              newUniqueOnPage,
              alreadySeenOnPage,
              isUndatedPage: false,
              stopReason: "already_seen",
              stopNote:
                "Stopped Quick refresh after 2 consecutive chronological pages of already-seen listings; run a Thorough search to scan older pages.",
              progress: progressSnapshot(),
            };
          }
        } else {
          consecutiveAllSeenChronologicalPages = 0;
        }
      } else {
        consecutiveAllSeenChronologicalPages = 0;
      }

      if (consecutiveZeroNetNewPages >= 2) {
        return {
          keepCards,
          outsideWindowOnPage,
          newUniqueOnPage,
          alreadySeenOnPage,
          isUndatedPage: false,
          stopReason: "duplicate_loop",
          stopNote: `Stopped pagination after ${consecutiveZeroNetNewPages} consecutive pages returned zero new unique listing URLs (${seenUrlsInStream.size} unique listings collected).`,
          progress: progressSnapshot(),
        };
      }

      return {
        keepCards,
        outsideWindowOnPage,
        newUniqueOnPage,
        alreadySeenOnPage,
        isUndatedPage: false,
        stopReason: null,
        stopNote: null,
        progress: progressSnapshot(),
      };
    },
  };
}
