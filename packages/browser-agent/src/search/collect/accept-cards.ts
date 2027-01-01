import type { createPaginationWindowTracker } from "../pagination-exhaustion";
import {
  invokeUndatedPaginationCheck,
  UNDATED_PAGINATION_CHECK_CADENCE,
} from "../undated-pagination-decision";
import type { ListingCard } from "@nestor/contracts";
import { postingUrlKey } from "../known-listings";
import type { IndexPage } from "./source-read";
import {
  type CollectSourceInput,
  trackerFor,
  leaveUnfinished,
  closeIndexPage,
} from "./source-read";

/** Which of these a Quick search already has or has already judged. */
async function lookupSeen(
  input: CollectSourceInput,
  pageCards: ListingCard[],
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

/**
 * A single-response declared feed (JSON/RSS/Atom) can list only its
 * newest entries, so normally the page still needs a browser read —
 * unless the feed already crossed the requested date window (at least
 * 3 out-of-window entries with the trailing 3 dated entries all older
 * than postedWithinCutoffMs) or hit a quick already-seen boundary.
 */
function feedCrossedDateWindow(
  index: IndexPage,
  pageCards: ListingCard[],
  outsideWindowOnPage: number,
): boolean {
  const cutoff = index.run.input.postedWithinCutoffMs;
  if (
    index.listsOnlyActiveOpenings ||
    typeof cutoff !== "number" ||
    !Number.isFinite(cutoff) ||
    outsideWindowOnPage < 3
  )
    return false;
  const datedTail = pageCards
    .map((card) => Date.parse(card.postedAt ?? ""))
    .filter((ms) => Number.isFinite(ms))
    .slice(-3);
  return datedTail.length === 3 && datedTail.every((ms) => ms < cutoff);
}

type PageEvaluation = ReturnType<
  ReturnType<typeof createPaginationWindowTracker>["evaluatePage"]
>;

/** Asks the model whether to keep paging through cards without dates. Returns why it stops. */
async function undatedStopNote(
  index: IndexPage,
  pageCards: ListingCard[],
  evaluation: PageEvaluation,
): Promise<string | null> {
  const { run, page, parsed } = index;
  const undatedPages = evaluation.progress.consecutiveUndatedPages;
  if (
    !evaluation.isUndatedPage ||
    !parsed.next.length ||
    !run.input.decideUndatedPagination ||
    undatedPages < UNDATED_PAGINATION_CHECK_CADENCE ||
    undatedPages % UNDATED_PAGINATION_CHECK_CADENCE !== 0
  )
    return null;
  const decision = await invokeUndatedPaginationCheck(
    run.input.decideUndatedPagination,
    {
      progress: evaluation.progress,
      latestPageCards: pageCards.slice(0, 30).map((card) => ({
        title: card.title,
        ...(card.locationHint ? { location: card.locationHint } : {}),
      })),
      currentUrl: page.finalUrl,
      nextUrls: parsed.next,
    },
  );
  return decision && !decision.continue
    ? `Stopped undated pagination after ${evaluation.progress.undatedPagesEvaluated} undated pages (${evaluation.progress.undatedUniqueCards} undated cards scanned): ${decision.reason}`
    : null;
}

/** Keeps the page's cards and decides whether its stream goes on. */
export async function acceptCards(
  index: IndexPage,
  pageCards: ListingCard[],
  usedOwnFeed: boolean,
) {
  const { run, page, parsed, streamKey } = index;
  const { input } = run;
  run.recognized = true;
  if (parsed.needsInteraction)
    leaveUnfinished(
      index,
      `More listings at ${page.finalUrl} need browser interaction.`,
    );
  const seen = await lookupSeen(input, pageCards);
  const evaluation = trackerFor(
    run,
    streamKey,
    index.listsOnlyActiveOpenings,
  ).evaluatePage(pageCards, seen);
  let stop = evaluation.stopReason !== null;
  let stopNote = stop ? evaluation.stopNote : null;
  if (usedOwnFeed && !stop) {
    const outside = evaluation.outsideWindowOnPage;
    if (feedCrossedDateWindow(index, pageCards, outside)) {
      run.stoppedAtBoundary = true;
      run.notes.push(
        `Declared feed reached ${outside} entries older than the ${input.postedWithinDays ?? "requested"}-day window; remaining archive entries skipped.`,
      );
    } else leaveUnfinished(index);
  }
  const fresh: ListingCard[] = [];
  for (const card of evaluation.keepCards) {
    const key = postingUrlKey(card.url);
    if (!run.cards.has(key)) fresh.push(card);
    run.cards.set(key, card);
  }
  // Let the navigation model finish deciding cards on an incomplete
  // page before those same cards can enter detail-read work.
  if ((index.finished || !input.navigateFallback) && fresh.length > 0)
    await input.onPage?.(fresh);
  if (!stop) {
    const undatedStop = await undatedStopNote(index, pageCards, evaluation);
    if (undatedStop) {
      stop = true;
      stopNote = undatedStop;
    }
  }
  if (stop) {
    run.stoppedAtBoundary = true;
    if (stopNote) run.notes.push(stopNote);
    // Drop any remaining queued pages belonging to this same pagination stream
    // in this run, while recording the real forward links in pageLog so a
    // later Thorough run reusing pageLog can still continue past this page.
    for (let i = run.queue.length - 1; i >= 0; i--) {
      if (run.queue[i]?.streamKey === streamKey) run.queue.splice(i, 1);
    }
  }
  // Its cards are accepted: a restart continues after this page.
  closeIndexPage(index, parsed.next, !stop);
}
