import { traceEvent, withTraceScope } from "@nestor/core/run-trace";
import { UndatedPaginationCheckpointError } from "../paging/undated-pages";
import {
  DiscoveryPageReadError,
  type SourceInventory,
} from "@nestor/contracts";
import { postingUrlKey } from "../shared/known-postings";
import { mapConcurrent } from "../model/ask-model";
import { type CollectSourceInput, SourceRead, takeBatch } from "./source-read";
import { readIndexPage } from "./read-index-page";
import { readFailure } from "../feeds/feed-values";
import { collectPublicFeed } from "../feeds/collect-public-feed";

/** Goes on in the browser when the pages alone did not cover the source. */
async function continueInBrowser(
  run: SourceRead,
  feedFailure: FeedFailure | null,
  navigateFallback: NonNullable<CollectSourceInput["navigateFallback"]>,
  outsideWindowCount: number,
): Promise<SourceInventory> {
  const { input } = run;
  const fallback = await navigateFallback([...run.visited].at(-1));
  let accessRead: SourceInventory | undefined;
  if (
    run.needsAccess &&
    !fallback.needsYou &&
    !fallback.blockedBy &&
    !fallback.complete &&
    fallback.cards.length
  ) {
    // The entry page may now expose more cards. Its links only describe
    // that view, not the filtered streams or cursors the agent left unread.
    accessRead = await collectSource({
      source: input.source,
      readPage: input.readPage,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.lane ? { lane: input.lane } : {}),
      ...(input.postedWithinCutoffMs !== undefined
        ? { postedWithinCutoffMs: input.postedWithinCutoffMs }
        : {}),
      ...(input.postedWithinDays !== undefined
        ? { postedWithinDays: input.postedWithinDays }
        : {}),
      ...(input.depth ? { depth: input.depth } : {}),
      ...(input.knownUrls ? { knownUrls: input.knownUrls } : {}),
      ...(input.seenUrls ? { seenUrls: input.seenUrls } : {}),
      ...(input.selectDirectories
        ? { selectDirectories: input.selectDirectories }
        : {}),
      ...(input.decideUndatedPagination
        ? { decideUndatedPagination: input.decideUndatedPagination }
        : {}),
      browserAccessAuthorized: true,
    });
    // Prefer the agent's posting facts when the same URL appears in both.
    for (const card of accessRead.cards)
      run.cards.set(postingUrlKey(card.url), card);
    if (accessRead.listsOnlyActiveOpenings) run.sawActiveOpeningsFeed = true;
    if (accessRead.stoppedAtBoundary) run.stoppedAtBoundary = true;
  }
  const fallbackActiveOpenings =
    run.sawActiveOpeningsFeed || fallback.listsOnlyActiveOpenings === true;
  for (const card of fallback.cards) {
    const normalizedCard =
      fallbackActiveOpenings && !card.listsOnlyActiveOpenings
        ? { ...card, listsOnlyActiveOpenings: true }
        : card;
    run.cards.set(postingUrlKey(normalizedCard.url), normalizedCard);
  }
  const totalOutsideWindow =
    outsideWindowCount +
    (fallback.outsideWindowCount ?? 0) +
    (accessRead?.outsideWindowCount ?? 0);
  return {
    cards: [...run.cards.values()],
    lane: "browser",
    pagesRead:
      run.visited.size + fallback.pagesRead + (accessRead?.pagesRead ?? 0),
    complete: fallback.complete,
    ...(!run.cards.size && fallback.emptyConfirmed
      ? { emptyConfirmed: true }
      : {}),
    notes: [
      ...(feedFailure ? [feedFailure.note] : []),
      ...fallback.notes,
      ...(accessRead
        ? [
            `A separate read from the entry page found ${accessRead.cards.length} listing ${accessRead.cards.length === 1 ? "card" : "cards"}. Search coverage remains incomplete.`,
          ]
        : []),
    ],
    ...(fallback.needsYou ? { needsYou: true } : {}),
    ...(fallback.blockedBy ? { blockedBy: fallback.blockedBy } : {}),
    ...(run.resumed || fallback.resumed ? { resumed: true } : {}),
    ...(fallback.cutShort ? { cutShort: true } : {}),
    ...(totalOutsideWindow > 0
      ? { outsideWindowCount: totalOutsideWindow }
      : {}),
    ...(run.stoppedAtBoundary || fallback.stoppedAtBoundary
      ? { stoppedAtBoundary: true }
      : {}),
    ...(fallbackActiveOpenings ? { listsOnlyActiveOpenings: true } : {}),
  };
}

type FeedFailure = { note: string; transient: boolean };

/** No browser or model for ordinary HTTP lists. An incomplete source explicitly asks for navigation fallback. */
async function collectSourceObserved(
  input: CollectSourceInput,
): Promise<SourceInventory> {
  // Why the provider's public feed could not be used, kept with the outcome.
  let feedFailure: FeedFailure | null = null;
  try {
    const feed =
      input.lane === "browser" || input.pageLog?.links(input.source.url)
        ? null
        : await collectPublicFeed(input);
    if (feed) {
      if (feed.complete && !feed.stoppedAtBoundary)
        input.pageLog?.record(input.source.url, input.source.url, []);
      return feed;
    }
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof UndatedPaginationCheckpointError) throw error;
    // The public board page is the fallback when its feed is unavailable.
    feedFailure = {
      note: `The provider's public job feed for ${input.source.url} could not be read (${readFailure(error)}); the board page was read instead.`,
      transient:
        error instanceof DiscoveryPageReadError &&
        (error.rateLimited || error.status >= 500),
    };
  }
  const run = new SourceRead(input);
  while (run.queue.length) {
    input.signal?.throwIfAborted();
    const entries = takeBatch(run);
    if (!entries.length) break;
    entries.forEach((entry) => run.visited.add(entry.url));
    await mapConcurrent(entries, run.sequential ? 2 : 4, async (entry) => {
      try {
        await readIndexPage(run, entry);
      } catch (error) {
        input.signal?.throwIfAborted();
        if (error instanceof UndatedPaginationCheckpointError) throw error;
        run.complete = false;
        if (
          error instanceof DiscoveryPageReadError &&
          [401, 403].includes(error.status)
        )
          run.needsAccess = true;
        run.notes.push(
          `Could not read ${entry.url}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
  }
  let outsideWindowCount = run.feedOutsideWindow;
  for (const tracker of run.trackers.values()) {
    outsideWindowCount += tracker.outsideWindowCount;
  }
  const covered =
    run.complete &&
    run.recognized &&
    (run.cards.size > 0 ||
      run.emptyConfirmed ||
      run.alreadyRead > 0 ||
      outsideWindowCount > 0);
  if (covered) for (const record of run.bare) record();
  if (!covered && input.navigateFallback)
    return continueInBrowser(
      run,
      feedFailure,
      input.navigateFallback,
      outsideWindowCount,
    );
  if (feedFailure) run.notes.unshift(feedFailure.note);
  run.notes.push(
    `${run.cards.size} listings collected; ${run.visited.size} page ${run.visited.size === 1 ? "address" : "addresses"} attempted${run.alreadyRead ? `, ${run.alreadyRead} of them already read earlier in this search` : ""}; ${covered ? (run.stoppedAtBoundary ? "pagination stopped early" : "all observed pages covered") : "coverage incomplete"}.`,
  );
  return {
    cards: [...run.cards.values()],
    lane: input.lane ?? "http",
    requiresBrowser: !covered,
    pagesRead: run.visited.size,
    complete: covered,
    // A feed the site asked us to slow down on, or that failed on its side,
    // is ours to try again; the board page did not cover for it.
    ...(feedFailure?.transient && !covered ? { cutShort: true } : {}),
    ...(!run.cards.size && run.emptyConfirmed ? { emptyConfirmed: true } : {}),
    ...(run.resumed ? { resumed: true } : {}),
    ...(outsideWindowCount > 0 ? { outsideWindowCount } : {}),
    ...(run.stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
    ...(run.sawActiveOpeningsFeed ? { listsOnlyActiveOpenings: true } : {}),
    notes: run.notes,
  };
}

/** Optional evidence of the source engine's own counts, not a second collector. */
export async function collectSource(
  input: CollectSourceInput,
): Promise<SourceInventory> {
  return withTraceScope(
    { sourceId: input.source.id, sourceUrl: input.source.url },
    async () => {
      try {
        const result = await collectSourceObserved(input);
        traceEvent("search_source_result", {
          sourceId: input.source.id,
          sourceUrl: input.source.url,
          pagesFetched: result.pagesRead,
          listingsRead: result.cards.length,
          complete: result.complete,
          notes: result.notes,
        });
        return result;
      } catch (error) {
        const unwrapped =
          error instanceof UndatedPaginationCheckpointError
            ? error.cause
            : error;
        traceEvent("search_source_error", {
          sourceId: input.source.id,
          sourceUrl: input.source.url,
          error: unwrapped,
        });
        throw unwrapped;
      }
    },
  );
}
