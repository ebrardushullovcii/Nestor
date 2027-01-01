import type { ListingCard } from "@nestor/contracts";
import {
  createPaginationWindowTracker,
  type PaginationProgressFact,
} from "./page-tracker";
import {
  invokeUndatedPaginationCheck,
  UNDATED_PAGINATION_CHECK_CADENCE,
  type UndatedPaginationDecision,
  type UndatedPaginationPageSample,
} from "./undated-pages";

/** What decides how far a list is read: the age limit, the depth, and what is already known. */
export interface PageWindowInput {
  /** Active postedWithin cutoff timestamp (ms since epoch), or null for any age. */
  postedWithinCutoffMs?: number | null;
  /** Number of days represented by postedWithinCutoffMs (7 or 30), for notes. */
  postedWithinDays?: number | null;
  /** Quick searches may stop chronological feeds after consecutive all-seen pages. */
  depth?: "quick" | "thorough";
  /** Already-saved listing URLs in the job store (for Quick already-seen exhaustion). */
  knownUrls?: (
    urls: readonly string[],
  ) => readonly string[] | Promise<readonly string[]>;
  /** Already-screened listing URLs for the current goals (for Quick already-seen exhaustion). */
  seenUrls?: (
    cards: readonly ListingCard[],
  ) => readonly string[] | Promise<readonly string[]>;
  /** Model-led continuation checkpoint for undated paginated feeds (ADR 0079: no hardcoded cap). */
  decideUndatedPagination?: (checkpoint: {
    progress: PaginationProgressFact;
    latestPageCards: readonly UndatedPaginationPageSample[];
    currentUrl: string;
    nextUrls: readonly string[];
  }) => Promise<UndatedPaginationDecision | null>;
}

type PageTracker = ReturnType<typeof createPaginationWindowTracker>;
export type PageEvaluation = ReturnType<PageTracker["evaluatePage"]>;

/** Follows one list page by page and says when it has gone far enough. */
export function trackPages(
  input: PageWindowInput,
  listsOnlyActiveOpenings: boolean,
): PageTracker {
  return createPaginationWindowTracker({
    ...(input.postedWithinCutoffMs !== undefined
      ? { postedWithinCutoffMs: input.postedWithinCutoffMs }
      : {}),
    ...(input.postedWithinDays !== undefined
      ? { postedWithinDays: input.postedWithinDays }
      : {}),
    ...(input.depth ? { depth: input.depth } : {}),
    ...(listsOnlyActiveOpenings ? { listsOnlyActiveOpenings: true } : {}),
  });
}

/** Which of these a Quick search already has or has already judged. */
export async function alreadySeen(
  input: PageWindowInput,
  pageCards: readonly ListingCard[],
): Promise<Set<string> | undefined> {
  if (
    input.depth !== "quick" ||
    !(input.knownUrls || input.seenUrls) ||
    !pageCards.length
  )
    return undefined;
  const pageUrls = pageCards.map((card) => card.url);
  const [known, seen] = await Promise.all([
    input.knownUrls ? input.knownUrls(pageUrls) : [],
    input.seenUrls ? input.seenUrls(pageCards) : [],
  ]);
  return new Set([...known, ...seen]);
}

/** Asks the model now and then whether to keep paging through cards without dates. Answers only when it stops. */
export async function undatedPagesStop(
  input: PageWindowInput,
  evaluation: PageEvaluation,
  pageCards: readonly ListingCard[],
  currentUrl: string,
  nextUrls: readonly string[],
): Promise<{ reason: string } | null> {
  const undatedPages = evaluation.progress.consecutiveUndatedPages;
  if (
    !evaluation.isUndatedPage ||
    !nextUrls.length ||
    !input.decideUndatedPagination ||
    undatedPages < UNDATED_PAGINATION_CHECK_CADENCE ||
    undatedPages % UNDATED_PAGINATION_CHECK_CADENCE !== 0
  )
    return null;
  const decision = await invokeUndatedPaginationCheck(
    input.decideUndatedPagination,
    {
      progress: evaluation.progress,
      latestPageCards: pageCards.slice(0, 30).map((card) => ({
        title: card.title,
        ...(card.locationHint ? { location: card.locationHint } : {}),
      })),
      currentUrl,
      nextUrls,
    },
  );
  return decision && !decision.continue ? { reason: decision.reason } : null;
}
