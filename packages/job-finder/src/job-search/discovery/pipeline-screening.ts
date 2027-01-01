import type { ListingCard } from "@nestor/contracts";
import { yieldToEventLoop } from "@nestor/core";
import {
  filterUnchangedBrowserRefreshUrls,
  postingNumberKnownCards,
} from "../known-postings/known-postings";
import type {
  CountPreviouslySaved,
  ListingReadQueue,
  NoteMissingSource,
  PipelineInput,
  PipelineStore,
} from "./pipeline-context";
import { settledState, type SourceWork } from "../run/source-work";
import type { JobSearchRunnerDeps } from "./job-search-runner-contracts";

export function createPipelineScreening(
  input: Pick<
    PipelineInput,
    | "deps"
    | "signal"
    | "context"
    | "settings"
    | "sources"
    | "searchId"
    | "write"
    | "settled"
  >,
  queue: { durable: PipelineStore; queueReads: ListingReadQueue },
  reads: {
    readInBrowser: (source: SourceWork, group: readonly ListingCard[]) => void;
    readRelated: (cards: readonly ListingCard[]) => Promise<void>;
  },
  sightings: {
    noteMissingSource: NoteMissingSource;
    countPreviouslySaved: CountPreviouslySaved;
    cutoff: number | null;
  },
) {
  const { deps, signal, context, settings, sources } = input;
  const { durable, queueReads } = queue;
  const { noteMissingSource } = sightings;
  const { readRelated } = reads;
  const prepare = createWavePreparation(
    input,
    durable,
    reads.readInBrowser,
    sightings,
  );
  const recordScreening = createWaveSettlement(input, durable, sightings);
  // Many sites finish together. Each heavy step starts in a turn of its own,
  // so the app can answer the person between them.
  const nextTurn = async () => {
    await yieldToEventLoop();
    signal.throwIfAborted();
  };
  return async (incomingCards: ListingCard[]) => {
    await nextTurn();
    const knownListings = deps.store.knownListingsByUrl(
      incomingCards.map((card) => card.url),
    );
    // A retitled address of a saved posting carries the board's posting
    // number: a sent or kept posting is known before it is screened again.
    const numberKnown = postingNumberKnownCards(
      deps.store,
      incomingCards.filter((card) => !knownListings.has(card.url)),
    );

    await nextTurn();
    const { cards, prepared } = prepare(incomingCards);
    if (!cards.length) return;
    const refreshUrls = filterUnchangedBrowserRefreshUrls(
      deps.store,
      cards,
      prepared.refreshUrls,
    );
    const touched = new Set(cards.map((card) => card.sourceId));
    for (const id of touched) {
      const source = sources.get(id);
      if (!source) {
        noteMissingSource("wave_touched", id, 1);
        continue;
      }
      if (!settledState(source.row.state)) {
        source.row.state = "searching";
        source.row.phase = "screening";
      }
      input.write(source);
    }
    const emitted = new Set<string>();
    // Hand each proven match to its source's read queue as soon as it is
    // decided; screening goes on without waiting for the read. The final
    // result may repeat these streamed matches.
    const readNewRelated = (
      relatedCards: readonly ListingCard[],
      account = true,
    ): Promise<void> => {
      const fresh = relatedCards.filter(
        (card) => !emitted.has(`${card.sourceId}\n${card.url}`),
      );
      const runnable: ListingCard[] = [];
      const missingRelated = new Map<string, ListingCard[]>();
      for (const card of fresh) {
        emitted.add(`${card.sourceId}\n${card.url}`);
        const source = sources.get(card.sourceId);
        if (!source) {
          const group = missingRelated.get(card.sourceId) ?? [];
          group.push(card);
          missingRelated.set(card.sourceId, group);
          continue;
        }
        runnable.push(card);
        if (account) {
          source.screened++;
          source.row.related++;
          input.write(source);
        }
      }
      for (const [id, group] of missingRelated) {
        noteMissingSource("stream_related", id, group.length, { cards: group });
      }
      if (runnable.length) queueReads(runnable, readRelated);
      return Promise.resolve();
    };
    const known = new Set<string>();
    const rememberedUnrelated = new Set<string>();
    const screened = await deps.engine.screenCards({
      onRelated: readNewRelated,
      cards,
      context,
      settings,
      signal,
      knownUrls: (urls) => {
        const matched = [
          ...deps.store.findKnownUrls(urls),
          ...urls.filter((url) => numberKnown.get(url)?.locked),
        ];
        for (const url of matched) known.add(url);
        return matched;
      },
      refreshUrls,
      seenCards: (cards, key) => {
        const matched = deps.store.lookupSeenCards(cards, key);
        for (const card of matched) {
          if (card.verdict === "unrelated") rememberedUnrelated.add(card.url);
        }
        return matched;
      },
      // Kept as each batch decides, so a restart does not screen them again.
      onSeen: (seen) => deps.store.rememberSeenCards(seen),
    });
    await nextTurn();
    recordScreening(
      cards,
      screened,
      { known, rememberedUnrelated, emitted, touched },
      { knownListings, numberKnown },
    );
    await readNewRelated(screened.related, false);
  };
}

function createWavePreparation(
  input: Pick<
    PipelineInput,
    "deps" | "sources" | "searchId" | "write" | "settled"
  >,
  durable: PipelineStore,
  readInBrowser: (source: SourceWork, group: readonly ListingCard[]) => void,
  sightings: { noteMissingSource: NoteMissingSource; cutoff: number | null },
) {
  const { deps, sources } = input;
  const { noteMissingSource, cutoff } = sightings;
  const withinWindow = (incomingCards: readonly ListingCard[]) => {
    const inWindow: ListingCard[] = [];
    const excluded: ListingCard[] = [];
    for (const card of incomingCards) {
      // An undated card may be a repeat or an updated posting. Only the
      // date in this inventory can put the card outside the search window.
      const observed = Date.parse(
        card.postedAt ?? card.providerFacts?.postedAt ?? "",
      );
      if (
        !card.listsOnlyActiveOpenings &&
        cutoff !== null &&
        observed < cutoff &&
        sources.has(card.sourceId)
      ) {
        excluded.push(card);
      } else {
        inWindow.push(card);
      }
    }
    if (excluded.length) {
      deps.store.transaction(() =>
        durable.acknowledgeCards(
          input.searchId,
          excluded.map((card) => ({ card, outcome: "outside_window" })),
        ),
      );
      for (const card of excluded) {
        const source = sources.get(card.sourceId)!;
        source.browserReads.delete(card.url);
        source.screened++;
        source.processed++;
        source.row.outsideWindow = (source.row.outsideWindow ?? 0) + 1;
      }
      for (const id of new Set(excluded.map((card) => card.sourceId))) {
        const source = sources.get(id)!;
        input.write(source);
        input.settled(source);
      }
    }

    return inWindow;
  };
  const prepareWave = (inWindow: ListingCard[]) => {
    const prepared = deps.store.prepareListingCards(inWindow);
    const cards: ListingCard[] = [];
    const deferred: ListingCard[] = [];
    const missingPrepared = new Map<string, ListingCard[]>();
    for (const card of prepared.cards) {
      const source = sources.get(card.sourceId);
      if (!source) {
        const group = missingPrepared.get(card.sourceId) ?? [];
        group.push(card);
        missingPrepared.set(card.sourceId, group);
        continue;
      }
      if (!card.searchRejection && source.browserReads.has(card.url)) {
        source.browserReads.delete(card.url);
        source.screened++;
        source.row.related++;
        deferred.push(card);
      } else cards.push(card);
    }
    for (const [id, group] of missingPrepared) {
      noteMissingSource("wave_prepare", id, group.length, { cards: group });
    }
    // Waves normally contain one source; group safely when resuming queued browser reads.
    if (deferred.length) {
      const deferredBySource = new Map<string, ListingCard[]>();
      for (const card of deferred) {
        const group = deferredBySource.get(card.sourceId) ?? [];
        group.push(card);
        deferredBySource.set(card.sourceId, group);
      }
      for (const [id, group] of deferredBySource) {
        const source = sources.get(id);
        if (source) readInBrowser(source, group);
        else
          noteMissingSource("wave_deferred_browser", id, group.length, {
            cards: group,
          });
      }
    }

    return { cards, prepared };
  };
  return (incomingCards: readonly ListingCard[]) =>
    prepareWave(withinWindow(incomingCards));
}

type WaveReview = {
  known: Set<string>;
  rememberedUnrelated: Set<string>;
  emitted: Set<string>;
  touched: Set<string>;
};
type KnownJobs = {
  knownListings: ReturnType<JobSearchRunnerDeps["store"]["knownListingsByUrl"]>;
  numberKnown: ReturnType<typeof postingNumberKnownCards>;
};

function createWaveSettlement(
  input: Pick<
    PipelineInput,
    "deps" | "sources" | "searchId" | "write" | "settled"
  >,
  durable: PipelineStore,
  sightings: {
    noteMissingSource: NoteMissingSource;
    countPreviouslySaved: CountPreviouslySaved;
  },
) {
  const { deps, sources } = input;
  const { noteMissingSource, countPreviouslySaved } = sightings;
  const recordScreening = (
    cards: ListingCard[],
    screened: Awaited<ReturnType<JobSearchRunnerDeps["engine"]["screenCards"]>>,
    wave: WaveReview,
    knownJobs: KnownJobs,
  ) => {
    const { known, rememberedUnrelated, touched } = wave;
    deps.store.rememberSeenCards(screened.seen);
    const related = new Set(
      screened.related.map((card) => `${card.sourceId}\n${card.url}`),
    );
    const rejected = new Set(screened.seen.map((card) => card.url));
    const isUnrelated = (card: ListingCard) =>
      Boolean(card.searchRejection) ||
      rejected.has(card.url) ||
      (!known.has(card.url) && rememberedUnrelated.has(card.url));
    const failed = new Map(
      screened.failed?.map((row) => [row.url, row.reason]),
    );
    // The site answered these as removed: close any saved copy, read none.
    const gone = new Set(screened.gone ?? []);
    if (gone.size) deps.store.closeFoundUrls([...gone], cards);
    const { failedSources, previouslySeenIds } = recordCardOutcomes(
      cards,
      wave,
      knownJobs,
      { related, failed, gone, isUnrelated },
    );
    deps.store.transaction(() => {
      countPreviouslySaved(previouslySeenIds);
      durable.acknowledgeCards(
        input.searchId,
        cards
          .filter(
            (card) =>
              sources.has(card.sourceId) &&
              !related.has(`${card.sourceId}\n${card.url}`) &&
              !failed.has(card.url),
          )
          .map((card) => ({
            card,
            outcome: gone.has(card.url)
              ? "removed"
              : isUnrelated(card)
                ? "unrelated"
                : "seen",
          })),
      );
    });
    for (const [id, reason] of failedSources) {
      const source = sources.get(id);
      if (source)
        source.readFailures.push(
          `Some listings could not be screened: ${reason}`,
        );
      else noteMissingSource("wave_screen_failure", id, 1);
    }
    for (const id of touched) {
      const source = sources.get(id);
      if (!source) {
        noteMissingSource("wave_settle", id, 1);
        continue;
      }
      if (!source.counted && !settledState(source.row.state))
        source.row.phase = "reading";
      input.write(source);
      input.settled(source);
    }
  };
  return recordScreening;
  function recordCardOutcomes(
    cards: ListingCard[],
    wave: Pick<WaveReview, "emitted">,
    knownJobs: KnownJobs,
    results: {
      related: Set<string>;
      failed: Map<string, string>;
      gone: Set<string>;
      isUnrelated: (card: ListingCard) => boolean;
    },
  ) {
    const { emitted } = wave;
    const { knownListings, numberKnown } = knownJobs;
    const { related, failed, gone, isUnrelated } = results;
    const failedSources = new Map<string, string>();
    const missingScreened = new Map<string, ListingCard[]>();
    const previouslySeenIds: number[] = [];
    for (const card of cards) {
      const source = sources.get(card.sourceId);
      if (!source) {
        const group = missingScreened.get(card.sourceId) ?? [];
        group.push(card);
        missingScreened.set(card.sourceId, group);
        continue;
      }
      const streamed = emitted.has(`${card.sourceId}\n${card.url}`);
      if (!streamed) source.screened++;
      if (related.has(`${card.sourceId}\n${card.url}`)) {
        if (!streamed) source.row.related++;
      } else {
        source.processed++;
        if (gone.has(card.url)) source.removed++;
        else if (failed.has(card.url)) {
          source.row.failedReads++;
          failedSources.set(card.sourceId, failed.get(card.url)!);
        } else if (isUnrelated(card)) source.row.unrelated++;
        else {
          source.row.seen++;
          const stored = knownListings.get(card.url);
          const numbered = numberKnown.get(card.url);
          if (stored && stored.foundBy !== input.searchId)
            previouslySeenIds.push(stored.id);
          else if (!stored && numbered && numbered.foundBy !== input.searchId)
            previouslySeenIds.push(numbered.jobId);
        }
      }
    }
    for (const [id, group] of missingScreened) {
      noteMissingSource("wave_screen_result", id, group.length, {
        cards: group,
      });
    }
    return { failedSources, previouslySeenIds };
  }
}
