import type {
  FoundJob,
  ListingCard,
  ReadListingResult,
  SourceInventory,
} from "@nestor/contracts";
import type { JobSearchContext, JobSearchRunnerDeps } from "./types";
import { settledState, sourceSettings, type SourceWork } from "./source-work";
import type { createFitQueue } from "./fit-queue";
import { createCardWaves } from "./card-waves";
import { abortable, concurrency } from "./async";
import { createSearchSourcesStore } from "@nestor/db/job-store";
import { traceEvent } from "@nestor/core/run-trace";
import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
} from "@nestor/ai-providers";

/** Quick gathers smaller screening waves; acceptance never waits on screening. */
const QUICK_REVIEW_INTERVAL = 100;

/** One deferred requeue pass in the same run after unrelated hosts advance. */
const MAX_RATE_LIMIT_REQUEUE_PASSES = 1;
const DEFAULT_RATE_LIMIT_CONTINUATION_MS = 60_000;

function formatRetryWait(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds % 3_600 === 0) return `${seconds / 3_600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  if (seconds > 3_600) {
    const hours = Math.floor(seconds / 3_600);
    const minutes = Math.ceil((seconds % 3_600) / 60);
    return `${hours}h ${minutes}m`;
  }
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * Compare index addresses while keeping real pagination, cursor and filter
 * query parameters distinct and stripping fragments plus `utm_*` tracking.
 * When a read redirected (`requestedUrl` supplied and different from `url`),
 * any query parameter added or modified by the redirect is excluded from the
 * key while parameters preserved from `requestedUrl` remain distinct.
 */
export function indexUrlKey(url: string, requestedUrl?: string): string {
  const parsed = URL.parse(url);
  if (!parsed) return url;
  parsed.hash = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/u, "");
  for (const key of [...new Set(parsed.searchParams.keys())]) {
    if (key.toLowerCase().startsWith("utm_")) {
      parsed.searchParams.delete(key);
    }
  }
  if (requestedUrl !== undefined && requestedUrl !== url) {
    const requested = URL.parse(requestedUrl);
    if (requested) {
      requested.hash = "";
      requested.pathname = requested.pathname.replace(/\/+$/u, "");
      if (parsed.href !== requested.href) {
        for (const key of [...new Set(parsed.searchParams.keys())]) {
          const finalValues = parsed.searchParams.getAll(key);
          const requestedValues = requested.searchParams.getAll(key);
          const unchanged =
            requestedValues.length === finalValues.length &&
            finalValues.every((value, i) => value === requestedValues[i]);
          if (!unchanged) {
            parsed.searchParams.delete(key);
          }
        }
      }
    }
  }
  return parsed.href;
}

/** Each source keeps ordered waves while other sources and fit advance independently. */
export function createSearchPipeline(input: {
  deps: JobSearchRunnerDeps;
  context: JobSearchContext;
  searchId: string;
  settings: Parameters<
    JobSearchRunnerDeps["engine"]["screenCards"]
  >[0]["settings"];
  signal: AbortSignal;
  fits: ReturnType<typeof createFitQueue>;
  sources: Map<string, SourceWork>;
  write(source: SourceWork): void;
  settled(source: SourceWork): void;
  count(increments: {
    found?: number;
    added?: number;
    merged?: number;
    alreadySaved?: number;
  }): void;
  needsAccess(source: SourceWork, reason: string): void;
  browser(
    source: SourceWork,
    work: (signal: AbortSignal) => Promise<void>,
  ): void;
  onPersistentRateLimit?: (continuation: {
    source: SourceWork;
    url: string;
    pacingHost: string;
    retryAfterMs: number;
    retryAt: number;
  }) => void;
}) {
  const { deps, signal, context, settings, sources } = input;
  const durable = createSearchSourcesStore(deps.store);
  const previouslySaved = new Set<number>();
  const countPreviouslySaved = (ids: readonly number[]) => {
    const before = previouslySaved.size;
    for (const id of ids) previouslySaved.add(id);
    if (previouslySaved.size > before)
      input.count({ alreadySaved: previouslySaved.size - before });
  };
  const cutoff =
    settings.postedWithin === "any"
      ? null
      : Date.now() - (settings.postedWithin === "week" ? 7 : 30) * 86_400_000;
  const save = (jobs: FoundJob[]) => {
    signal.throwIfAborted();
    const kept = jobs.map((job) =>
      !job.hiddenReason &&
      cutoff !== null &&
      job.postedAt &&
      Date.parse(job.postedAt) < cutoff
        ? {
            ...job,
            hideOwner: "age_retention" as const,
            hiddenReason: `Posted more than ${settings.postedWithin === "week" ? 7 : 30} days ago; this search kept newer listings. You can show it again.`,
          }
        : job.hiddenReason?.startsWith("Closed:")
          ? { ...job, hideOwner: "closed_listing" as const }
          : job,
    );
    const saved = deps.store.saveFoundJobs({
      searchId: input.searchId,
      jobs: kept,
    });
    deps.store.closeFoundUrls(
      kept
        .filter((job) => job.hiddenReason?.startsWith("Closed:"))
        .map((job) => job.url),
    );
    input.count({
      found: jobs.length,
      added: saved.added.length,
      merged: saved.merged.length,
    });
    countPreviouslySaved(saved.alreadySaved ?? []);
    // Only where each job was seen and its stage note: reading whole
    // listings back here cost a 900-site search half a second of main.
    const savedIds = [...saved.added, ...saved.hidden, ...saved.merged];
    const origins = deps.store.jobOrigins(savedIds);
    for (const id of saved.added.concat(saved.hidden)) {
      const sourceId = origins.get(id)?.sourceId;
      const source = sourceId ? sources.get(sourceId) : undefined;
      if (source) {
        if (saved.hidden.includes(id)) source.row.hidden++;
        else source.row.added++;
      }
    }
    // Every sighting above is merged before a fit request gets its job id.
    input.fits.enqueue(
      savedIds.filter(
        (id) => !origins.get(id)?.stageNote?.startsWith("Closed:"),
      ),
    );
  };
  const finishRead = (
    cards: readonly ListingCard[],
    result: ReadListingResult,
    acknowledge = true,
  ) =>
    deps.store.transaction(() => {
      save(result.jobs);
      const bySource = new Map<string, ListingCard[]>();
      for (const card of cards) {
        const group = bySource.get(card.sourceId) ?? [];
        group.push(card);
        bySource.set(card.sourceId, group);
      }
      const jobs = new Map<string, number>();
      const details = new Map<string, boolean>();
      for (const job of result.jobs) {
        jobs.set(job.sourceId, (jobs.get(job.sourceId) ?? 0) + 1);
        const urls = new Set([
          job.url,
          ...(job.listingCardEvidence ? [job.listingCardEvidence.url] : []),
          ...(job.alternateUrls ?? []),
        ]);
        for (const url of urls) {
          const key = `${job.sourceId}\n${url}`;
          if (job.facts?.fullListingRead === true) details.set(key, true);
          else if (
            job.facts?.fullListingRead === false &&
            !job.hiddenReason?.startsWith("Closed:") &&
            !details.has(key)
          )
            details.set(key, false);
        }
      }
      const quality = (card: ListingCard) =>
        details.get(`${card.sourceId}\n${card.url}`);
      const failures = new Map(
        result.failures.map((failure) => [failure.url, failure]),
      );
      const closed = new Set(result.closed ?? []);
      if (closed.size) deps.store.closeFoundUrls([...closed]);
      if (acknowledge)
        durable.acknowledgeCards(
          input.searchId,
          cards
            .filter(
              (card) =>
                quality(card) === true ||
                (!failures.has(card.url) && quality(card) !== false),
            )
            .map((card) => ({
              card,
              outcome: closed.has(card.url)
                ? "related_removed"
                : quality(card) === true
                  ? "related_full"
                  : "related",
            })),
        );
      for (const [id, group] of bySource) {
        const source = sources.get(id);
        if (!source) continue;
        source.processed += group.length;
        source.row.found += jobs.get(id) ?? 0;
        for (const card of group) {
          const full = quality(card);
          if (full === true)
            source.row.fullReads = (source.row.fullReads ?? 0) + 1;
          if (full === false)
            source.row.partialReads = (source.row.partialReads ?? 0) + 1;
          if (closed.has(card.url)) source.removed++;
          // A listing already read in full succeeded; do not double-count it
          // as a failed read or flip its source to needs_you.
          const failure = full === true ? undefined : failures.get(card.url);
          if (failure) {
            source.row.failedReads++;
            // A listing's failure says nothing about the rest of its source.
            source.readFailures.push(`${card.url}: ${failure.reason}`);
            if (failure.needsYou)
              input.needsAccess(
                source,
                `${source.target.label} (${card.url}): ${failure.reason}`,
              );
          }
        }
        input.write(source);
        durable.put(input.searchId, source.row);
        input.settled(source);
      }
    });
  /**
   * Related cards' detail reads, one ordered queue per source. Screening the
   * next wave needs only its cards, so no wave or screening batch waits for
   * these reads: they drain at the site's own pace while screening moves on.
   * The cards stay in the durable listing queue until their source settles,
   * which needs every read to finish, so a restart loses none of them.
   */
  const readQueues = new Map<string, Promise<void>>();
  const readsInFlight = new Set<Promise<void>>();
  let readError: Error | null = null;
  const rateLimitRequeueAttempts = new Map<string, number>();
  const deferredRateLimited = new Map<
    string,
    { card: ListingCard; lane: "http" | "browser" }
  >();
  const fullReadUrlsOf = (result: ReadListingResult) => {
    const full = new Set<string>();
    for (const job of result.jobs) {
      if (job.facts?.fullListingRead !== true) continue;
      full.add(`${job.sourceId}\n${job.url}`);
      if (job.listingCardEvidence)
        full.add(`${job.sourceId}\n${job.listingCardEvidence.url}`);
      for (const alt of job.alternateUrls ?? [])
        full.add(`${job.sourceId}\n${alt}`);
    }
    return full;
  };
  /**
   * Set aside HTTP 429 rate-limited cards for a later pass in the same run
   * instead of dropping them as terminal failures or blocking unrelated hosts.
   * Cards that remain rate-limited after the deferred pass settle cleanly while
   * staying unacknowledged in the durable queue.
   */
  const splitRateLimited = (
    cards: readonly ListingCard[],
    result: ReadListingResult,
    lane: "http" | "browser",
  ) => {
    const fullReads = fullReadUrlsOf(result);
    const failuresByUrl = new Map(
      result.failures.map((failure) => [failure.url, failure]),
    );
    const requeuedUrls = new Set<string>();
    const persistedRateLimits = new Map<
      string,
      { pacingHost: string; retryAfterMs: number }
    >();
    const settledFailures: ReadListingResult["failures"] = [];
    for (const card of cards) {
      const key = `${card.sourceId}\n${card.url}`;
      const failure = fullReads.has(key)
        ? undefined
        : failuresByUrl.get(card.url);
      if (!failure?.rateLimited) continue;
      const attempts = rateLimitRequeueAttempts.get(key) ?? 0;
      if (attempts < MAX_RATE_LIMIT_REQUEUE_PASSES) {
        requeuedUrls.add(card.url);
        deferredRateLimited.set(key, { card, lane });
      } else {
        const source = sources.get(card.sourceId);
        const retryAfterMs = Math.max(
          0,
          failure.retryAfterMs ?? DEFAULT_RATE_LIMIT_CONTINUATION_MS,
        );
        const pacingHost =
          failure.pacingHost ??
          URL.parse(card.url)?.hostname ??
          (source
            ? URL.parse(source.target.startingUrl)?.hostname
            : undefined) ??
          "host";
        persistedRateLimits.set(card.url, { pacingHost, retryAfterMs });
        if (source) {
          input.onPersistentRateLimit?.({
            source,
            url: card.url,
            pacingHost,
            retryAfterMs,
            retryAt: Date.now() + retryAfterMs,
          });
        }
      }
    }
    for (const failure of result.failures) {
      if (requeuedUrls.has(failure.url)) continue;
      if (failure.rateLimited) {
        const meta = persistedRateLimits.get(failure.url);
        const pacingHost =
          meta?.pacingHost ??
          failure.pacingHost ??
          URL.parse(failure.url)?.hostname ??
          "host";
        const retryAfterMs =
          meta?.retryAfterMs ??
          Math.max(
            0,
            failure.retryAfterMs ?? DEFAULT_RATE_LIMIT_CONTINUATION_MS,
          );
        const reason = input.onPersistentRateLimit
          ? `Host ${pacingHost} remained rate-limited after in-run requeue; scheduled for durable continuation after ${formatRetryWait(retryAfterMs)} (or manual Keep reading) (${failure.reason})`
          : `Host ${pacingHost} remained rate-limited after in-run requeue; unacknowledged listing kept for Keep reading (${failure.reason})`;
        settledFailures.push({ ...failure, reason });
      } else {
        settledFailures.push(failure);
      }
    }
    return {
      requeuedUrls,
      settledFailures,
    };
  };
  const queueReads = (
    cards: readonly ListingCard[],
    read: (cards: readonly ListingCard[]) => Promise<void>,
  ) => {
    if (readError) throw readError;
    const bySource = new Map<string, ListingCard[]>();
    for (const card of cards) {
      const group = bySource.get(card.sourceId) ?? [];
      group.push(card);
      bySource.set(card.sourceId, group);
    }
    for (const [id, group] of bySource) {
      const queued = (readQueues.get(id) ?? Promise.resolve())
        .then(() => {
          signal.throwIfAborted();
          if (readError) return;
          return read(group);
        })
        .catch((reason: unknown) => {
          if (signal.aborted) return;
          readError ??=
            reason instanceof Error ? reason : new Error(String(reason));
        });
      readQueues.set(id, queued);
      readsInFlight.add(queued);
      void queued.finally(() => {
        readsInFlight.delete(queued);
        if (readQueues.get(id) === queued) readQueues.delete(id);
      });
    }
  };
  const readInBrowser = (source: SourceWork, group: readonly ListingCard[]) => {
    input.browser(source, async (browserSignal) => {
      // Each listing is kept as soon as its browser read ends, so a
      // restart does not lose the reads a long group had finished.
      const handled = new Set<ListingCard>();
      const keep = (
        cards: readonly ListingCard[],
        result: ReadListingResult,
      ) => {
        signal.throwIfAborted();
        browserSignal.throwIfAborted();
        const own = group.filter(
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
          cards: group,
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
        if (getRejectedModelRequest(error) || getAiProviderAccessFailure(error))
          throw error;
        const rest = group.filter((card) => !handled.has(card));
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
      if (handled.size === 0) keep(group, result);
    });
  };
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
      if (!source) continue;
      durable.deferBrowserReads(input.searchId, group);
      readInBrowser(source, group);
    }
  };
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
      streamed = streamed.then(() => readDone(own, result));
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
  const waves = createCardWaves(
    signal,
    async (incomingCards) => {
      const prepared = deps.store.prepareListingCards(incomingCards);
      const cards: ListingCard[] = [];
      const deferred: ListingCard[] = [];
      for (const card of prepared.cards) {
        const source = sources.get(card.sourceId);
        if (!source) continue;
        if (source.browserReads.has(card.url)) {
          source.browserReads.delete(card.url);
          source.screened++;
          source.row.related++;
          deferred.push(card);
        } else cards.push(card);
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
        }
      }
      if (!cards.length) return;
      const { refreshUrls } = prepared;
      const touched = new Set(cards.map((card) => card.sourceId));
      for (const id of touched) {
        const source = sources.get(id);
        if (!source) continue;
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
        for (const card of fresh) {
          emitted.add(`${card.sourceId}\n${card.url}`);
          if (account) {
            const source = sources.get(card.sourceId);
            if (source) {
              source.screened++;
              source.row.related++;
              input.write(source);
            }
          }
        }
        if (fresh.length) queueReads(fresh, readRelated);
        return Promise.resolve();
      };
      const screened = await deps.engine.screenCards({
        onRelated: readNewRelated,
        cards,
        context,
        settings,
        signal,
        knownUrls: (urls) => deps.store.findKnownUrls(urls),
        refreshUrls,
        seenCards: (cards, key) => deps.store.lookupSeenCards(cards, key),
        // Kept as each batch decides, so a restart does not screen them again.
        onSeen: (seen) => deps.store.rememberSeenCards(seen),
      });
      signal.throwIfAborted();
      deps.store.rememberSeenCards(screened.seen);
      const related = new Set(
        screened.related.map((card) => `${card.sourceId}\n${card.url}`),
      );
      const rejected = new Set(screened.seen.map((card) => card.url));
      const failed = new Map(
        screened.failed?.map((row) => [row.url, row.reason]),
      );
      // The site answered these as removed: close any saved copy, read none.
      const gone = new Set(screened.gone ?? []);
      if (gone.size) deps.store.closeFoundUrls([...gone]);
      const failedSources = new Map<string, string>();
      for (const card of cards) {
        const source = sources.get(card.sourceId);
        if (!source) continue;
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
          } else if (rejected.has(card.url)) source.row.unrelated++;
          else source.row.seen++;
        }
      }
      deps.store.transaction(() => {
        durable.acknowledgeCards(
          input.searchId,
          cards
            .filter(
              (card) =>
                !related.has(`${card.sourceId}\n${card.url}`) &&
                !failed.has(card.url),
            )
            .map((card) => ({
              card,
              outcome: gone.has(card.url)
                ? "removed"
                : rejected.has(card.url)
                  ? "unrelated"
                  : "seen",
            })),
        );
      });
      for (const [id, reason] of failedSources)
        sources
          .get(id)
          ?.readFailures.push(`Some listings could not be screened: ${reason}`);
      for (const id of touched) {
        const source = sources.get(id);
        if (!source) continue;
        if (!source.counted && !settledState(source.row.state))
          source.row.phase = "reading";
        input.write(source);
        input.settled(source);
      }
      await readNewRelated(screened.related, false);
    },
    concurrency(deps.concurrency?.sources, 12),
    (() => {
      const queue = durable.cardQueue(input.searchId);
      // A resumed search excludes sources that already settled (for example,
      // a partial source awaiting a durable HTTP 429 continuation). Keep those
      // unacknowledged cards queued for their own continuation rather than
      // claiming them in a pipeline whose `sources` map omits that source.
      return {
        ...queue,
        counts: () => queue.counts().filter(([id]) => sources.has(id)),
      };
    })(),
  );
  const indexesInRun = new Map<
    string,
    { waiting: ListingCard[]; completed: boolean | null }
  >();
  const queueIndex = (card: ListingCard, url: string) => {
    const address = indexUrlKey(url, card.url);
    const exactAddress = indexUrlKey(url);
    const key = `${card.sourceId}\n${address}`;
    const existing = indexesInRun.get(key);
    if (existing) {
      if (existing.completed !== null)
        finishRead([card], { jobs: [], failures: [] }, existing.completed);
      else existing.waiting.push(card);
      return;
    }
    const index: { waiting: ListingCard[]; completed: boolean | null } = {
      waiting: [card],
      completed: null,
    };
    indexesInRun.set(key, index);
    const source = sources.get(card.sourceId);
    if (!source) {
      index.completed = true;
      finishRead(index.waiting.splice(0), { jobs: [], failures: [] }, true);
      return;
    }
    queueReads([card], async () => {
      const complete = (completed: boolean) => {
        index.completed = completed;
        finishRead(
          index.waiting.splice(0),
          { jobs: [], failures: [] },
          completed,
        );
      };
      const matches = (page: string) => {
        const pageKey = indexUrlKey(page);
        return pageKey === exactAddress || pageKey === address;
      };
      // The root already has its own collection task. A browser checkpoint's
      // visited URLs only prove that pages were opened, so use completed work.
      if (
        matches(source.target.startingUrl) ||
        [...source.indexPages].some(matches) ||
        [...(source.pageLog?.urls() ?? [])].some(matches) ||
        source.navigation?.read(url)?.outcome?.complete
      ) {
        complete(true);
        return;
      }
      await collectIndex(source, url, "http", signal, complete);
    });
  };
  /**
   * Collects the postings of an index a listing read found into its source,
   * by HTTP and then, when the index needs it, in the browser, where the
   * model can save postings from the page's data. The index counts as read
   * once its postings are accepted.
   */
  const collectIndex = async (
    source: SourceWork,
    url: string,
    lane: "http" | "browser",
    laneSignal: AbortSignal,
    complete: (completed: boolean) => void,
  ): Promise<void> => {
    let inventory: SourceInventory | null = null;
    let failure: string | null = null;
    try {
      inventory = await deps.engine.collectSource({
        target: { ...source.target, startingUrl: url },
        lane,
        context,
        settings: sourceSettings(settings, source),
        signal: laneSignal,
        indexPages: source.indexPages,
        skipReadIndexPages: true,
        ...(source.pageLog ? { pageLog: source.pageLog } : {}),
        // Checkpoints are keyed by the target's starting URL, including for sub-indexes.
        ...(source.navigation ? { navigation: source.navigation } : {}),
        knownUrls: (urls) => deps.store.findKnownUrls(urls),
        collectedUrls: (urls) =>
          urls.filter((address) => source.urls.has(address)),
        onCards: (cards) => accept(source, cards),
        message: () => {},
      });
      await accept(source, inventory.cards);
    } catch (error) {
      signal.throwIfAborted();
      laneSignal.throwIfAborted();
      if (getRejectedModelRequest(error) || getAiProviderAccessFailure(error))
        throw error;
      failure = error instanceof Error ? error.message : String(error);
    }
    if (lane === "http" && (failure !== null || inventory?.requiresBrowser)) {
      input.browser(source, (browserSignal) =>
        collectIndex(source, url, "browser", browserSignal, complete),
      );
      return;
    }
    if (inventory?.needsYou)
      input.needsAccess(
        source,
        `${source.target.label} (${url}): ${inventory.notes.join(" ")}`,
      );
    else if (failure !== null || !inventory?.complete) {
      const reason =
        `${url}: this index's listings were not all collected. ${failure ?? inventory?.notes.join(" ") ?? ""}`.trim();
      source.row.failedReads++;
      source.failure ??= reason;
      source.readFailures.push(reason);
    }
    complete(
      inventory?.complete === true && !inventory.needsYou && failure === null,
    );
  };
  const accept = async (source: SourceWork, cards: readonly ListingCard[]) => {
    const quick = sourceSettings(settings, source).depth === "quick";
    const chunk = quick ? QUICK_REVIEW_INTERVAL : 400;
    for (let offset = 0; offset < cards.length; offset += chunk) {
      const fresh: ListingCard[] = [];
      for (const card of cards.slice(offset, offset + chunk)) {
        if (source.urls.has(card.url)) continue;
        source.urls.add(card.url);
        fresh.push(card);
      }
      countPreviouslySaved(
        deps.store.knownJobsBeforeSearch(
          fresh.map((card) => card.url),
          input.searchId,
        ),
      );
      const closed = fresh
        .filter((card) => card.closed)
        .map((card) => card.url);
      if (closed.length) deps.store.closeFoundUrls(closed);
      source.row.cards += fresh.length;
      input.write(source);
      await waves.push(fresh);
      // Acceptance is durable. Screening is queue work, never a browser
      // tool's silent connection, in either search depth.
    }
  };
  /** Cards an interrupted run queued, per source, until its fresh inventory. */
  const restored = new Map<string, string[]>();
  return {
    start: () => waves.push([]),
    restore(source: SourceWork) {
      const id = source.target.id;
      // What this search had finished on the site before a restart.
      source.pageLog = durable.pageLog(input.searchId, id);
      source.navigation = {
        read: (startUrl) => durable.navigation(input.searchId, id, startUrl),
        save: (startUrl, progress) =>
          durable.saveNavigation(input.searchId, id, startUrl, progress),
      };
      source.browserReads = new Set(
        durable.deferredBrowserUrls(input.searchId, id),
      );
      const urls = durable.cardUrls(input.searchId, id);
      for (const url of urls) source.urls.add(url);
      if (urls.length) restored.set(source.target.id, urls);
      source.row.cards = source.urls.size;
      for (const { outcome, total } of durable.cardOutcomes(
        input.searchId,
        id,
      )) {
        source.processed += total;
        source.screened += total;
        if (
          outcome === "related" ||
          outcome === "related_full" ||
          outcome === "related_removed"
        )
          source.row.related += total;
        if (outcome === "related_full" && source.row.fullReads != null)
          source.row.fullReads += total;
        if (outcome === "unrelated") source.row.unrelated += total;
        if (outcome === "seen") source.row.seen += total;
        if (outcome === "removed" || outcome === "related_removed")
          source.removed += total;
      }
    },
    /**
     * A complete fresh inventory is the site's current list. Cards an
     * interrupted run queued that it no longer lists are gone from the site:
     * drop those still waiting instead of reading each one.
     */
    refresh(source: SourceWork, live: ReadonlySet<string>) {
      const urls = restored.get(source.target.id);
      if (!urls) return;
      restored.delete(source.target.id);
      const dropped = waves.drop(
        source.target.id,
        urls.filter((url) => !live.has(url)),
      );
      if (!dropped.length) return;
      for (const url of dropped) source.urls.delete(url);
      source.row.cards -= dropped.length;
      traceEvent("search_queue_refreshed", {
        sourceId: source.target.id,
        restored: urls.length,
        dropped: dropped.length,
      });
      input.write(source);
    },
    accept,
    /** Screening and every queued read; a read may find an index and add cards. */
    async drain() {
      for (;;) {
        await waves.drain();
        if (readsInFlight.size) {
          await abortable(Promise.all([...readsInFlight]), signal);
          continue;
        }
        if (deferredRateLimited.size) {
          const pending = [...deferredRateLimited.entries()];
          deferredRateLimited.clear();
          const httpCards: ListingCard[] = [];
          const browserBySource = new Map<string, ListingCard[]>();
          for (const [key, entry] of pending) {
            rateLimitRequeueAttempts.set(
              key,
              (rateLimitRequeueAttempts.get(key) ?? 0) + 1,
            );
            if (entry.lane === "browser") {
              const group = browserBySource.get(entry.card.sourceId) ?? [];
              group.push(entry.card);
              browserBySource.set(entry.card.sourceId, group);
            } else {
              httpCards.push(entry.card);
            }
          }
          traceEvent("search_rate_limit_requeued", {
            kind: "site_http_429",
            httpCount: httpCards.length,
            browserCount: [...browserBySource.values()].reduce(
              (sum, group) => sum + group.length,
              0,
            ),
          });
          if (httpCards.length) queueReads(httpCards, readRelated);
          for (const [sourceId, group] of browserBySource) {
            const source = sources.get(sourceId);
            if (source) readInBrowser(source, group);
          }
          if (readsInFlight.size) continue;
        }
        break;
      }
      if (readError) throw readError;
    },
  };
}
