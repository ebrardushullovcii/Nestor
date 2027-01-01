import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
} from "@nestor/ai-providers";
import type { ListingCard, ReadListingResult } from "@nestor/contracts";
import { yieldToEventLoop } from "@nestor/core";
import { traceEvent } from "@nestor/core/run-trace";
import { partitionBrowserReadCards } from "../known-postings/known-postings";
import type {
  CountPreviouslySaved,
  FinishRead,
  NoteMissingSource,
  PipelineInput,
  PipelineStore,
} from "./pipeline-context";
import type { createPipelineReadRequeue } from "./pipeline-read-requeue";
import { type SourceWork } from "../run/source-work";

type ReadInput = Pick<
  PipelineInput,
  | "deps"
  | "signal"
  | "context"
  | "sources"
  | "searchId"
  | "browser"
  | "write"
  | "settled"
>;
type ReadEffects = {
  countPreviouslySaved: CountPreviouslySaved;
  noteMissingSource: NoteMissingSource;
  finishRead: FinishRead;
  queueIndex: (card: ListingCard, url: string) => void;
};
type SplitRateLimited = ReturnType<
  typeof createPipelineReadRequeue
>["splitRateLimited"];

export function createPipelineListingReads(
  input: ReadInput,
  durable: PipelineStore,
  effects: ReadEffects,
  splitRateLimited: SplitRateLimited,
) {
  const { deps, signal, context } = input;
  const browser = createBrowserListingReads(
    input,
    durable,
    effects,
    splitRateLimited,
  );
  const readDone = createHttpReadSettlement(input, durable, effects, {
    splitRateLimited,
    browser,
  });
  const readRelated = async (relatedCards: readonly ListingCard[]) => {
    // Each finished group is kept as soon as it is read; a restart reads
    // only what had not finished.
    const handled = new Set<ListingCard>();
    let streamed = Promise.resolve();
    const keep = (cards: readonly ListingCard[], result: ReadListingResult) => {
      const own = relatedCards.filter(
        (card) =>
          !handled.has(card) &&
          cards.some(
            (read) => read.url === card.url && read.sourceId === card.sourceId,
          ),
      );
      for (const card of own) handled.add(card);
      // Many sites finish together; each save starts in a turn of its own.
      streamed = streamed
        .then(yieldToEventLoop)
        .then(() => readDone(own, result));
      return streamed;
    };
    let result: ReadListingResult;
    try {
      result = await deps.engine.readListings({
        cards: relatedCards,
        context,
        signal,
        lane: "http",
        onRead: keep,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (getRejectedModelRequest(error) || getAiProviderAccessFailure(error))
        throw error;
      const reason = error instanceof Error ? error.message : String(error);
      const rest = relatedCards.filter((card) => !handled.has(card));
      result = {
        jobs: [],
        failures: rest.map((card) => ({
          url: card.url,
          reason,
          requiresBrowser: true,
        })),
      };
      await keep(rest, result);
    }
    await streamed;
    // A reader that does not hand groups over returns them all at once.
    if (handled.size === 0) await keep(relatedCards, result);
  };

  return { readInBrowser: browser.readInBrowser, readRelated };
}

function createBrowserListingReads(
  input: Omit<ReadInput, "sources">,
  durable: PipelineStore,
  effects: ReadEffects,
  splitRateLimited: SplitRateLimited,
) {
  const { deps, context, signal } = input;
  const { countPreviouslySaved, finishRead, queueIndex } = effects;
  const skipKnownBrowserReads = createKnownBrowserReadFilter(
    input,
    durable,
    countPreviouslySaved,
  );
  const readInBrowser = (
    source: SourceWork,
    group: readonly ListingCard[],
    alreadyChecked = false,
  ) => {
    const queuedCards = alreadyChecked
      ? [...group]
      : skipKnownBrowserReads(source, group, "before_browser_queue");
    if (queuedCards.length === 0) return;
    input.browser(
      source,
      async (browserSignal) => {
        signal.throwIfAborted();
        browserSignal.throwIfAborted();
        const toRead = skipKnownBrowserReads(
          source,
          queuedCards,
          "before_browser_read",
        );
        if (toRead.length === 0) return;
        // Each listing is kept as soon as its browser read ends, so a
        // restart does not lose the reads a long group had finished.
        const handled = new Set<ListingCard>();
        const keep = (
          cards: readonly ListingCard[],
          result: ReadListingResult,
        ) => {
          signal.throwIfAborted();
          browserSignal.throwIfAborted();
          const own = toRead.filter(
            (card) =>
              !handled.has(card) &&
              cards.some(
                (read) =>
                  read.url === card.url && read.sourceId === card.sourceId,
              ),
          );
          for (const card of own) handled.add(card);
          const { requeuedUrls, settledFailures } = splitRateLimited(
            own,
            result,
            "browser",
          );
          const indexes = new Map(
            result.indexes?.map(({ requestedUrl, indexUrl }) => [
              requestedUrl,
              indexUrl,
            ]),
          );
          finishRead(
            own.filter(
              (card) => !indexes.has(card.url) && !requeuedUrls.has(card.url),
            ),
            {
              ...result,
              failures: settledFailures,
            },
          );
          for (const card of own) {
            const indexUrl = indexes.get(card.url);
            if (indexUrl && !requeuedUrls.has(card.url))
              queueIndex(card, indexUrl);
          }
        };
        let result: ReadListingResult;
        try {
          result = await deps.engine.readListings({
            cards: toRead,
            context,
            signal: browserSignal,
            lane: "browser",
            onRead: (cards, read) => {
              keep(cards, read);
              return Promise.resolve();
            },
          });
        } catch (error) {
          signal.throwIfAborted();
          if (
            getRejectedModelRequest(error) ||
            getAiProviderAccessFailure(error)
          )
            throw error;
          const rest = toRead.filter((card) => !handled.has(card));
          result = {
            jobs: [],
            failures: rest.map((card) => ({
              url: card.url,
              reason: error instanceof Error ? error.message : String(error),
            })),
          };
          keep(rest, result);
        }
        // A reader that does not hand listings over returns them all.
        if (handled.size === 0) keep(toRead, result);
      },
      "read",
    );
  };
  return { skipKnownBrowserReads, readInBrowser };
}

function createHttpReadSettlement(
  input: Pick<ReadInput, "sources" | "searchId" | "signal">,
  durable: PipelineStore,
  effects: Pick<ReadEffects, "noteMissingSource" | "finishRead" | "queueIndex">,
  reads: {
    splitRateLimited: SplitRateLimited;
    browser: ReturnType<typeof createBrowserListingReads>;
  },
) {
  const { signal, sources } = input;
  const { noteMissingSource, finishRead, queueIndex } = effects;
  const { splitRateLimited, browser } = reads;
  const { skipKnownBrowserReads, readInBrowser } = browser;
  const readDone = (
    relatedCards: readonly ListingCard[],
    result: ReadListingResult,
  ) => {
    signal.throwIfAborted();
    if (!relatedCards.length) return;
    const { requeuedUrls, settledFailures } = splitRateLimited(
      relatedCards,
      result,
      "http",
    );
    const deferredUrls = new Set(
      settledFailures
        .filter((failure) => failure.requiresBrowser)
        .map((failure) => failure.url),
    );
    const indexUrls = new Map(
      result.indexes?.map(({ requestedUrl, indexUrl }) => [
        requestedUrl,
        indexUrl,
      ]),
    );
    const fastCards = relatedCards.filter(
      (card) =>
        !requeuedUrls.has(card.url) &&
        !deferredUrls.has(card.url) &&
        !indexUrls.has(card.url),
    );
    finishRead(fastCards, {
      jobs: result.jobs,
      failures: settledFailures.filter(
        (failure) => !deferredUrls.has(failure.url),
      ),
      ...(result.closed ? { closed: result.closed } : {}),
    });
    // The reader found an index, not a vacancy: collect its postings
    // through the source's inventory path instead of a vacancy read.
    for (const card of relatedCards) {
      const indexUrl = indexUrls.get(card.url);
      if (
        indexUrl &&
        !deferredUrls.has(card.url) &&
        !requeuedUrls.has(card.url)
      )
        queueIndex(card, indexUrl);
    }
    const deferred = new Map<string, ListingCard[]>();
    for (const card of relatedCards)
      if (deferredUrls.has(card.url)) {
        const group = deferred.get(card.sourceId) ?? [];
        group.push(card);
        deferred.set(card.sourceId, group);
      }
    for (const [id, group] of deferred) {
      const source = sources.get(id);
      if (!source) {
        noteMissingSource("defer_browser_reads", id, group.length, {
          cards: group,
        });
        continue;
      }
      const toDefer = skipKnownBrowserReads(source, group, "before_defer");
      if (toDefer.length === 0) continue;
      durable.deferBrowserReads(input.searchId, toDefer);
      readInBrowser(source, toDefer, true);
    }
  };
  return readDone;
}

function createKnownBrowserReadFilter(
  input: Pick<ReadInput, "deps" | "searchId" | "write" | "settled">,
  durable: PipelineStore,
  countPreviouslySaved: CountPreviouslySaved,
) {
  const { deps } = input;
  const skipKnownBrowserReads = (
    source: SourceWork,
    group: readonly ListingCard[],
    stage: "before_defer" | "before_browser_queue" | "before_browser_read",
  ): ListingCard[] => {
    if (group.length === 0) return [];
    const { read, skipped } = partitionBrowserReadCards(deps.store, group);
    if (skipped.length === 0) return read;
    let lockedCount = 0;
    let unchangedV3Count = 0;
    let unchangedBrowserCardCount = 0;
    for (const item of skipped) {
      if (item.reason === "locked_stage_or_application") lockedCount += 1;
      else if (item.reason === "unchanged_browser_card")
        unchangedBrowserCardCount += 1;
      else unchangedV3Count += 1;
    }
    deps.store.transaction(() => {
      durable.acknowledgeCards(
        input.searchId,
        skipped.map(({ card }) => ({ card, outcome: "seen" as const })),
      );
      countPreviouslySaved(
        skipped
          .filter((item) => item.foundBy !== input.searchId)
          .map((item) => item.jobId),
      );
      source.processed += skipped.length;
      source.row.seen += skipped.length;
      source.row.related = Math.max(0, source.row.related - skipped.length);
      input.write(source);
      durable.put(input.searchId, source.row);
      input.settled(source);
    });
    traceEvent("search_browser_read_skipped_known", {
      searchId: input.searchId,
      sourceId: source.target.id,
      stage,
      count: skipped.length,
      lockedCount,
      unchangedV3Count,
      unchangedBrowserCardCount,
      urls: skipped.slice(0, 10).map((item) => item.card.url),
    });
    return read;
  };
  return skipKnownBrowserReads;
}
