import {
  alreadySeen,
  undatedPagesStop,
  type PageEvaluation,
} from "../paging/page-window";
import type { ListingCard } from "@nestor/contracts";
import { postingUrlKey } from "../shared/known-postings";
import type { IndexPage } from "./source-read";
import { trackerFor, leaveUnfinished, closeIndexPage } from "./source-read";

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

/** Why paging through cards without dates stops here, when the model says so. */
async function undatedStopNote(
  index: IndexPage,
  pageCards: ListingCard[],
  evaluation: PageEvaluation,
): Promise<string | null> {
  const { run, page, parsed } = index;
  const stop = await undatedPagesStop(
    run.input,
    evaluation,
    pageCards,
    page.finalUrl,
    parsed.next,
  );
  return stop
    ? `Stopped undated pagination after ${evaluation.progress.undatedPagesEvaluated} undated pages (${evaluation.progress.undatedUniqueCards} undated cards scanned): ${stop.reason}`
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
  const seen = await alreadySeen(input, pageCards);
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
