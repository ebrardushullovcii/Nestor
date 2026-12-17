import { createHash } from "node:crypto";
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
import {
  filterUnchangedBrowserRefreshUrls,
  lookupKnownPostingsInStore,
  postingNumberKnownCards,
  partitionBrowserReadCards,
} from "./known-postings";
import { createSearchSourcesStore } from "@nestor/db/job-store";
import { listingCardFacts } from "@nestor/browser-agent";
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

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function deletePrefixedEntries(
  collection: Map<string, unknown> | Set<string>,
  prefix: string,
): void {
  for (const key of collection.keys()) {
    if (key.startsWith(prefix)) collection.delete(key);
  }
}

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
  needsAccess(
    source: SourceWork,
    reason: string,
    blockedBy?: SourceInventory["blockedBy"],
    parkedHandoff?: boolean,
  ): void;
  browser(
    source: SourceWork,
    work: (signal: AbortSignal) => Promise<void>,
    kind?: "collect" | "read",
  ): void;
  onPersistentRateLimit?: (continuation: {
    source: SourceWork;
    url: string;
    pacingHost: string;
    retryAfterMs: number;
    retryAt: number;
  }) => void;
  onMissingSource?: (report: {
    stage: string;
    sourceId: string;
    count: number;
    urls: string[];
    indexUrl?: string;
  }) => void;
}) {
  const { deps, signal, context, settings, sources } = input;
  const durable = createSearchSourcesStore(deps.store);
  let missingSourceTotal = 0;
  const missingSourceBySource = new Map<string, number>();
  const noteMissingSource = (
    stage: string,
    sourceId: string,
    count: number,
    cards: readonly ListingCard[] = [],
    indexUrl?: string,
  ) => {
    if (count <= 0) return;
    missingSourceTotal += count;
    missingSourceBySource.set(
      sourceId,
      (missingSourceBySource.get(sourceId) ?? 0) + count,
    );
    const urls = cards.slice(0, 10).map((card) => card.url);
    traceEvent("search_missing_source", {
      searchId: input.searchId,
      stage,
      sourceId,
      count,
      totalSkipped: missingSourceTotal,
      ...(urls.length ? { urls } : {}),
      ...(indexUrl ? { indexUrl } : {}),
    });
    input.onMissingSource?.({
      stage,
      sourceId,
      count,
      urls,
      ...(indexUrl ? { indexUrl } : {}),
    });
  };
  const record = deps.store.searches.get(input.searchId);
  const previouslySaved = new Set(
    record?.alreadySaved ? durable.knownSightings(input.searchId) : [],
  );
  const countPreviouslySaved = (ids: readonly number[]) => {
    const before = previouslySaved.size;
    for (const id of ids) previouslySaved.add(id);
    if (previouslySaved.size > before) {
      durable.recordKnownSightings(input.searchId, ids);
      input.count({ alreadySaved: previouslySaved.size - before });
    }
  };
  const startedAt = record?.startedAt;
  const cutoff =
    settings.postedWithin === "any"
      ? null
      : (startedAt ? Date.parse(startedAt) : Date.now()) -
        (settings.postedWithin === "week" ? 7 : 30) * 86_400_000;
  const save = (jobs: FoundJob[]) => {
    signal.throwIfAborted();
    const kept = jobs.map((job) =>
      job.hiddenReason?.startsWith("Closed:")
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
    if (
      saved.ids &&
      saved.ids.length === kept.length &&
      typeof deps.store.sql === "function"
    ) {
      const verifiedOpenIds: number[] = [];
      for (const [index, id] of saved.ids.entries()) {
        const item = kept[index]!;
        if (
          item.facts?.employerPosting &&
          !item.hiddenReason &&
          !item.facts.atsAvailabilityEvidence &&
          !item.facts.applyLinkRedirectEvidence?.genericOrNonPosting
        ) {
          verifiedOpenIds.push(id);
        }
      }
      if (verifiedOpenIds.length) {
        const observedAt = Date.now();
        const markVerifiedOpen = deps.store.sql(
          `UPDATE jobs
           SET verified_open_at = ?
           WHERE id = ?
             AND stage = 'found'
             AND hide_owner IS NULL
             AND (stage_note IS NULL OR stage_note NOT LIKE 'Closed:%')
             AND NOT EXISTS (
               SELECT 1 FROM applications a
               WHERE a.job_id = jobs.id
                 AND (a.posting_closed = 1 OR a.error LIKE 'The posting is closed:%')
             )
             AND NOT EXISTS (
               SELECT 1 FROM resumes r
               WHERE r.job_id = jobs.id
                 AND r.state = 'failed'
                 AND r.error LIKE '%The posting is closed:%'
             )`,
        );
        for (const id of new Set(verifiedOpenIds)) {
          markVerifiedOpen.run(observedAt, id);
        }
      }
    }

    // Only where each job was seen and its stage note: reading whole
    // listings back here cost a 900-site search half a second of main.
    const savedIds = [...saved.added, ...saved.hidden, ...saved.merged];
    const origins = deps.store.jobOrigins(savedIds);
    const touchedSources = new Set<SourceWork>();
    for (const item of kept) {
      const source = sources.get(item.sourceId);
      if (source) {
        source.row.found++;
        touchedSources.add(source);
      } else {
        noteMissingSource("save_found", item.sourceId, 1);
      }
    }
    if (saved.ids && saved.ids.length === kept.length) {
      const addedSet = new Set(saved.added);
      const hiddenSet = new Set(saved.hidden);
      const mergedSet = new Set(saved.merged);
      for (const [index, id] of saved.ids.entries()) {
        const item = kept[index]!;
        const source = sources.get(item.sourceId);
        if (addedSet.delete(id)) {
          if (source) source.row.added++;
          else noteMissingSource("save_origin", item.sourceId, 1);
        } else if (hiddenSet.delete(id)) {
          if (source) source.row.hidden++;
          else noteMissingSource("save_origin", item.sourceId, 1);
        } else if (mergedSet.has(id) && !item.hiddenReason) {
          if (source) source.row.merged = (source.row.merged ?? 0) + 1;
          else noteMissingSource("save_merged", item.sourceId, 1);
        }
      }
    } else {
      for (const id of saved.added.concat(saved.hidden)) {
        const sourceId = origins.get(id)?.sourceId;
        const source = sourceId ? sources.get(sourceId) : undefined;
        if (source) {
          if (saved.hidden.includes(id)) source.row.hidden++;
          else source.row.added++;
        } else if (sourceId) {
          noteMissingSource("save_origin", sourceId, 1);
        }
      }
      for (const id of saved.merged) {
        const sourceId = origins.get(id)?.sourceId;
        if (!sourceId) continue;
        const source = sources.get(sourceId);
        if (source) source.row.merged = (source.row.merged ?? 0) + 1;
        else noteMissingSource("save_merged", sourceId, 1);
      }
    }
    // Every sighting above is merged before a fit request gets its job id.
    if (saved.ids && saved.ids.length === kept.length) {
      const addedSet = new Set(saved.added);
      for (const [index, id] of saved.ids.entries()) {
        const savedJob = kept[index]!;
        const key = `${savedJob.sourceId}\n${savedJob.url}`;
        savedInRunIds.set(key, id);
        if (addedSet.has(id)) savedInRunAddedIds.set(key, id);
      }
    }
    input.count({
      found: jobs.length,
      added: saved.added.length,
      merged: saved.merged.length,
    });
    countPreviouslySaved(saved.alreadySaved ?? []);
    for (const source of touchedSources) {
      input.write(source);
      durable.put(input.searchId, source.row);
    }
    const isNotClosed = (id: number) =>
      !origins.get(id)?.stageNote?.startsWith("Closed:");
    const freshToFit = [...saved.added, ...saved.hidden].filter(isNotClosed);
    if (freshToFit.length) input.fits.enqueue(freshToFit);
    // Only enqueue merged rows that genuinely need a fit judgment right now
    // (unscored or listing content changed -> fit_stale=1). Unchanged cached
    // rows (fit_stale=0), view-deferred rows (fit_stale=4), and explicit bulk
    // re-scores (fit_stale=5, drained in post-search recovery) stay untouched.
    const mergedToFit = saved.merged.filter((id) => {
      if (!isNotClosed(id)) return false;
      const job = deps.store.getJobForFit(id);
      return Boolean(job && !job.fitForceRescore);
    });
    if (mergedToFit.length) input.fits.enqueue(mergedToFit, { fresh: false });
  };
  // Latest live card updates for URLs that already left `waves` (entered
  // screening/reading or already saved), so late closures, rejections, and
  // changed same-URL facts never drop model verdicts or bypass screening.
  const lateClosedKeys = new Set<string>();
  const lateRejectedKeys = new Set<string>();
  const lateCardUpdates = new Map<string, ListingCard>();
  // A second card can arrive before the requested read finishes or after it
  // was saved. Only a complete replacement owns a new read baseline.
  const revisedListing = (
    card: ListingCard,
    previous:
      | Pick<ListingCard, "text" | "locationHint" | "providerFacts">
      | undefined,
    read: Pick<FoundJob, "description" | "facts"> | null,
  ) => {
    const provider = card.providerFacts;
    const complete =
      provider?.facts?.fullListingRead === true ||
      Boolean(card.listingText?.trim());
    const description =
      card.listingText ??
      (!read?.facts?.fullListingRead &&
      card.text.length > (read?.description.length ?? 0)
        ? card.text
        : (read?.description ?? card.text));
    const evidence = listingCardFacts(card, description, true);
    if (!complete && previous && read?.facts?.listingCardText) {
      // The reader writes the card first, followed by independent detail
      // quotations. Replace only that exact prefix on a card-only update.
      const prefix =
        listingCardFacts(previous, read.description, true).listingCardText ??
        "";
      const prior = read.facts.listingCardText;
      const details = !prefix
        ? prior
        : prior.startsWith(prefix + "\n\n")
          ? prior.slice(prefix.length + 2)
          : "";
      if (details)
        evidence.listingCardText = [evidence.listingCardText, details]
          .filter(Boolean)
          .join("\n\n");
    }
    const fingerprint =
      complete &&
      deps.store.prepareListingCards([card]).cards[0]?.evidenceFingerprint;
    return {
      description,
      facts: {
        ...provider?.facts,
        listingLocation: undefined,
        ...evidence,
        ...(evidence.postingDateEvidence
          ? {
              postingDateEvidence: {
                ...read?.facts?.postingDateEvidence,
                ...evidence.postingDateEvidence,
              },
            }
          : {}),
        ...(complete || read?.facts?.fullListingRead
          ? { fullListingRead: true }
          : {}),
      },
      ...(fingerprint
        ? {
            listingCardEvidence: {
              url: card.url,
              sourceId: card.sourceId,
              fingerprint,
            },
          }
        : {}),
    };
  };
  const savedInRunKeys = new Set<string>();
  const savedInRunIds = new Map<string, number>();
  const savedInRunAddedIds = new Map<string, number>();
  const finishRead = (
    cards: readonly ListingCard[],
    result: ReadListingResult,
    acknowledge = true,
  ) =>
    deps.store.transaction(() => {
      const currentJobs: FoundJob[] = [];
      const bySource = new Map<string, ListingCard[]>();
      for (const card of cards) {
        const group = bySource.get(card.sourceId) ?? [];
        group.push(card);
        bySource.set(card.sourceId, group);
      }
      const details = new Map<string, boolean>();
      const closedCardKeys = new Set(
        cards
          .filter((card) => card.closed)
          .map((card) => `${card.sourceId}\n${card.url}`),
      );
      const closed = new Set(result.closed ?? []);
      const consumedLateUpdates = new Set<string>();
      for (const rawJob of result.jobs) {
        const urls = new Set([
          rawJob.url,
          ...(rawJob.listingCardEvidence
            ? [rawJob.listingCardEvidence.url]
            : []),
          ...(rawJob.alternateUrls ?? []),
        ]);
        const markedClosed = [...urls].some(
          (url) =>
            closedCardKeys.has(`${rawJob.sourceId}\n${url}`) ||
            closed.has(url) ||
            lateClosedKeys.has(`${rawJob.sourceId}\n${url}`),
        );
        if (
          !markedClosed &&
          [...urls].some((url) =>
            lateRejectedKeys.has(`${rawJob.sourceId}\n${url}`),
          )
        ) {
          continue;
        }
        if (markedClosed) closed.add(rawJob.url);
        const lateUpdate = [...urls]
          .map((url) => lateCardUpdates.get(`${rawJob.sourceId}\n${url}`))
          .find(Boolean);
        const latePostedAt = !markedClosed
          ? (lateUpdate?.providerFacts?.postedAt ??
            lateUpdate?.postedAt ??
            null)
          : null;
        // A provider body and its fields are one observation. A removed
        // restriction can make this version shorter than the in-flight read.
        const readCard =
          lateUpdate &&
          cards.find(
            (card) => card.sourceId === rawJob.sourceId && urls.has(card.url),
          );
        const revised =
          !markedClosed &&
          lateUpdate &&
          (lateUpdate.listingText ||
            lateUpdate.providerFacts ||
            lateUpdate.postedAtText !== readCard?.postedAtText ||
            lateUpdate.locationHint !== readCard?.locationHint ||
            lateUpdate.text !== readCard?.text)
            ? revisedListing(lateUpdate, readCard, rawJob)
            : undefined;
        const enrichedRaw: FoundJob =
          revised || (latePostedAt && !rawJob.postedAt)
            ? {
                ...rawJob,
                ...(revised
                  ? {
                      ...revised,
                      location:
                        lateUpdate?.providerFacts?.location ?? rawJob.location,
                      workModes:
                        lateUpdate?.providerFacts?.workModes ??
                        rawJob.workModes,
                      facts: { ...rawJob.facts, ...revised.facts },
                    }
                  : {}),
                ...(latePostedAt && !rawJob.postedAt
                  ? { postedAt: latePostedAt }
                  : {}),
              }
            : rawJob;
        const job: FoundJob =
          markedClosed && !enrichedRaw.hiddenReason?.startsWith("Closed:")
            ? {
                ...enrichedRaw,
                hiddenReason:
                  "Closed: this vacancy is no longer accepting applications.",
              }
            : enrichedRaw;
        // Never auto-hide an open live job solely for posting age after reading;
        // preserve postedAt as a factual field for the fit model.
        currentJobs.push(job);
        for (const url of urls) {
          const key = `${job.sourceId}\n${url}`;
          if (lateCardUpdates.has(key)) consumedLateUpdates.add(key);
          if (!markedClosed) savedInRunKeys.add(key);
          if (job.facts?.fullListingRead === true) details.set(key, true);
          else if (
            job.facts?.fullListingRead === false &&
            !job.hiddenReason?.startsWith("Closed:") &&
            !details.has(key)
          )
            details.set(key, false);
        }
      }
      for (const key of consumedLateUpdates) lateCardUpdates.delete(key);
      if (currentJobs.length) save(currentJobs);
      const quality = (card: ListingCard) =>
        details.get(`${card.sourceId}\n${card.url}`);
      const failures = new Map(
        result.failures.map((failure) => [failure.url, failure]),
      );
      if (closed.size) deps.store.closeFoundUrls([...closed], cards);
      if (acknowledge)
        durable.acknowledgeCards(
          input.searchId,
          cards
            .filter(
              (card) =>
                sources.has(card.sourceId) &&
                (quality(card) === true ||
                  (!failures.has(card.url) && quality(card) !== false)),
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
        if (!source) {
          noteMissingSource("finish_read", id, group.length, group);
          continue;
        }
        source.processed += group.length;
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
                failure.blockedBy,
                failure.blockedBy === "security_check",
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
        } else {
          noteMissingSource("rate_limit_continuation", card.sourceId, 1, [
            card,
          ]);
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
  const maxConcurrentSourceReads = concurrency(deps.concurrency?.sources, 12);
  let activeSourceReads = 0;
  const waitingSourceReads: Array<() => void> = [];
  const acquireSourceReadSlot = () =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
        return;
      }
      if (activeSourceReads < maxConcurrentSourceReads) {
        activeSourceReads++;
        resolve();
        return;
      }
      const onAbort = () => {
        const index = waitingSourceReads.indexOf(grant);
        if (index >= 0) waitingSourceReads.splice(index, 1);
        reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
      };
      const grant = () => {
        signal.removeEventListener("abort", onAbort);
        activeSourceReads++;
        resolve();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      waitingSourceReads.push(grant);
    });
  const releaseSourceReadSlot = () => {
    activeSourceReads = Math.max(0, activeSourceReads - 1);
    const next = waitingSourceReads.shift();
    if (next) next();
  };
  const runWithReadSlot = async (fn: () => Promise<void>) => {
    await acquireSourceReadSlot();
    try {
      signal.throwIfAborted();
      if (readError) return;
      await fn();
    } finally {
      releaseSourceReadSlot();
    }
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
          return runWithReadSlot(() => read(group));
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
        noteMissingSource("defer_browser_reads", id, group.length, group);
        continue;
      }
      const toDefer = skipKnownBrowserReads(source, group, "before_defer");
      if (toDefer.length === 0) continue;
      durable.deferBrowserReads(input.searchId, toDefer);
      readInBrowser(source, toDefer, true);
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
  const nested = new Set<string>();
  const restored = new Map<string, Set<string>>();
  const queue = durable.cardQueue(input.searchId, (card) =>
    nested.has(`${card.sourceId}\n${card.url}`),
  );
  const waves = createCardWaves(
    signal,
    async (incomingCards) => {
      const knownListings = deps.store.knownListingsByUrl(
        incomingCards.map((card) => card.url),
      );
      // A retitled address of a saved posting carries the board's posting
      // number: a sent or kept posting is known before it is screened again.
      const numberKnown = postingNumberKnownCards(
        deps.store,
        incomingCards.filter((card) => !knownListings.has(card.url)),
      );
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
        noteMissingSource("wave_prepare", id, group.length, group);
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
            noteMissingSource("wave_deferred_browser", id, group.length, group);
        }
      }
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
          noteMissingSource("stream_related", id, group.length, group);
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
      signal.throwIfAborted();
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
        noteMissingSource("wave_screen_result", id, group.length, group);
      }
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
      await readNewRelated(screened.related, false);
    },
    concurrency(deps.concurrency?.sources, 12),
    {
      ...queue,
      // A settled partial source may be awaiting its own 429 continuation.
      counts: () => queue.counts().filter(([id]) => sources.has(id)),
    },
  );
  const pendingDirectories = new WeakMap<SourceWork, number>();
  type IndexRead = { waiting: ListingCard[]; completed: boolean | null };
  const indexesInRun = new Map<string, IndexRead>();
  const queueIndex = (card: ListingCard, url: string) => {
    const address = indexUrlKey(url, card.url);
    const exactAddress = indexUrlKey(url);
    const key = `${card.sourceId}\n${address}`;
    const existing =
      indexesInRun.get(key) ??
      indexesInRun.get(`${card.sourceId}\n${exactAddress}`);
    if (existing) {
      if (existing.completed !== null)
        finishRead([card], { jobs: [], failures: [] }, existing.completed);
      else existing.waiting.push(card);
      return;
    }
    const index: IndexRead = {
      waiting: [card],
      completed: null,
    };
    indexesInRun.set(key, index);
    const source = sources.get(card.sourceId);
    if (!source) {
      const waiting = index.waiting.splice(0);
      index.completed = false;
      noteMissingSource(
        "queue_index",
        card.sourceId,
        waiting.length,
        waiting,
        url,
      );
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
      const navigation = source.navigation?.read(url);
      if (
        matches(source.target.startingUrl) ||
        navigation?.outcome?.complete ||
        (!navigation &&
          ([...source.indexPages].some(matches) ||
            [...(source.pageLog?.urls() ?? [])].some(matches)))
      ) {
        complete(true);
        return;
      }
      // As at the root, a familiar HTTP page cannot resolve unread work
      // inside a browser-only filter, drawer or pagination stream.
      if (navigation) {
        input.browser(
          source,
          (browserSignal) =>
            collectIndex(source, url, "browser", browserSignal, complete),
          "collect",
        );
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
        lookupKnownPostings: (queries) =>
          Promise.resolve(lookupKnownPostingsInStore(deps.store, queries)),
        seenUrls: (cards, key) =>
          deps.store.lookupSeenCards(cards, key).map((card) => card.url),
        collectedUrls: (urls) =>
          urls.filter((address) => source.urls.has(address)),
        screeningProgress: () => ({
          screened: source.screened,
          related: source.row.related,
          unrelated: source.row.unrelated,
          seen: source.row.seen,
        }),
        onCards: (cards) => accept(source, cards, true),
        message: () => {},
      });
      await accept(source, inventory.cards, true);
      if (inventory.outsideWindowCount) {
        source.row.outsideWindow =
          (source.row.outsideWindow ?? 0) + inventory.outsideWindowCount;
      }
    } catch (error) {
      signal.throwIfAborted();
      laneSignal.throwIfAborted();
      if (getRejectedModelRequest(error) || getAiProviderAccessFailure(error))
        throw error;
      failure = error instanceof Error ? error.message : String(error);
    }
    if (lane === "http" && (failure !== null || inventory?.requiresBrowser)) {
      input.browser(
        source,
        (browserSignal) =>
          collectIndex(source, url, "browser", browserSignal, complete),
        "collect",
      );
      return;
    }
    if (inventory?.needsYou)
      input.needsAccess(
        source,
        `${source.target.label} (${url}): ${inventory.notes.join(" ")}`,
        inventory.blockedBy,
        inventory.needsYou === true,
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
  const cardEvidenceSnapshot = (card: ListingCard) => ({
    evidence: {
      text: card.text,
      postedAt: card.postedAt ?? card.providerFacts?.postedAt,
      postedAtText: card.postedAtText,
      postedAtObservedAt: card.postedAtObservedAt,
      ...(card.locationHint ? { locationHint: card.locationHint } : {}),
      ...(card.providerFacts ? { providerFacts: card.providerFacts } : {}),
    },
    closed: Boolean(card.closed),
    rejected: Boolean(card.searchRejection),
    enriched: Boolean(card.providerFacts || card.listingText),
    textLen: (card.listingText ?? card.text).length,
    // Hash large feed bodies and serialized provider facts instead of pinning
    // multi-KB copies in memory across every source in a search.
    listingTextHash:
      card.listingText !== undefined ? sha256(card.listingText) : null,
    factsSigHash: sha256(
      JSON.stringify(
        [
          card.title,
          card.locationHint,
          card.postedAt ?? null,
          card.postedAtText ?? null,
          card.searchRejection ?? null,
          card.providerFacts ?? null,
        ],
        // A repeated observation of the same quote adds no new listing facts.
        (key, value: unknown) => (key === "observedAt" ? undefined : value),
      ),
    ),
  });
  const acceptedCardEvidence = new Map<
    string,
    Map<string, ReturnType<typeof cardEvidenceSnapshot>>
  >();
  const accept = async (
    source: SourceWork,
    cards: readonly ListingCard[],
    fromDirectory = false,
  ) => {
    if (!cards.length) return;
    const id = source.target.id;
    let evidence = acceptedCardEvidence.get(id);
    if (!evidence) {
      evidence = new Map();
      acceptedCardEvidence.set(id, evidence);
    }
    const quick = sourceSettings(settings, source).depth === "quick";
    const chunk = quick ? QUICK_REVIEW_INTERVAL : 400;
    for (let offset = 0; offset < cards.length; offset += chunk) {
      const fresh: ListingCard[] = [];
      const updatedWaiting: ListingCard[] = [];
      const newlyClosed: ListingCard[] = [];
      for (const incoming of cards.slice(offset, offset + chunk)) {
        const prevSnap = evidence.get(incoming.url);
        const prior = prevSnap?.evidence;
        // Later checkpoints can supply just a body, a date or a label.
        // Keep the label with the clock from the same observation.
        const card = prior
          ? {
              ...incoming,
              ...(!incoming.postedAt &&
              !incoming.providerFacts?.postedAt &&
              prior.postedAt
                ? { postedAt: prior.postedAt }
                : {}),
              ...(!incoming.postedAtText &&
              prior.postedAtText &&
              prior.postedAtObservedAt
                ? {
                    postedAtText: prior.postedAtText,
                    postedAtObservedAt: prior.postedAtObservedAt,
                  }
                : {}),
            }
          : incoming;
        const key = `${source.target.id}\n${card.url}`;
        const firstNested = fromDirectory && !nested.has(key);
        if (firstNested) {
          nested.add(key);
          restored.get(source.target.id)?.delete(card.url);
        }
        const nextSnap = cardEvidenceSnapshot(card);
        if (!source.urls.has(card.url)) {
          source.urls.add(card.url);
          evidence.set(card.url, nextSnap);
          fresh.push(card);
          continue;
        }
        const becameClosed = nextSnap.closed && !prevSnap?.closed;
        const becameEnriched =
          nextSnap.enriched &&
          (!prevSnap?.enriched || nextSnap.textLen > prevSnap.textLen);
        const factsChanged =
          prevSnap !== undefined &&
          (nextSnap.evidence.text !== prevSnap.evidence.text ||
            nextSnap.listingTextHash !== prevSnap.listingTextHash ||
            nextSnap.factsSigHash !== prevSnap.factsSigHash);
        const rejectionChanged =
          prevSnap !== undefined && nextSnap.rejected !== prevSnap.rejected;
        if (
          !firstNested &&
          !becameClosed &&
          !becameEnriched &&
          !factsChanged &&
          !rejectionChanged
        )
          continue;
        evidence.set(card.url, nextSnap);
        if (becameClosed) newlyClosed.push(card);
        // Replace waiting wave card if still queued so screening/reading sees
        // the latest live evidence without double-counting source.row.cards.
        const dropped = waves.drop(source.target.id, [card.url]);
        if (dropped.length > 0) {
          updatedWaiting.push(card);
        } else {
          if (nextSnap.closed) lateClosedKeys.add(key);
          else lateClosedKeys.delete(key);
          if (
            nextSnap.rejected &&
            !nextSnap.closed &&
            card.searchRejection?.category !== "preferences"
          ) {
            lateRejectedKeys.add(key);
            // If this run already persisted an unscored brand-new row to Found
            // before a hard late searchRejection arrived, move it out of Found.
            // Never auto-hide an open job once fit scoring has already scored
            // it (fit_score >= 0), and never auto-hide on soft preference or
            // posting-age rejections.
            const addedId = savedInRunAddedIds.get(key);
            if (addedId !== undefined) {
              const updated = deps.store
                .sql(
                  "UPDATE jobs SET stage = 'hidden', hide_owner = 'person', stage_at = ?, stage_note = ? WHERE id = ? AND stage = 'found' AND fit_score < 0",
                )
                .run(
                  Date.now(),
                  card.searchRejection?.reason ??
                    "Excluded by live listing verification.",
                  addedId,
                );
              if (updated.changes) {
                deps.store.notify({
                  cause: "stage",
                  stages: ["found", "hidden"],
                  ids: [addedId],
                  searchId: input.searchId,
                });
              }
            }
          } else {
            lateRejectedKeys.delete(key);
          }
          if (
            (becameEnriched || factsChanged) &&
            !nextSnap.closed &&
            !nextSnap.rejected
          ) {
            lateCardUpdates.set(key, card);
            // Only update rows that already passed screening and were saved in
            // this run; never save a listing the screening model rejected.
            if (savedInRunKeys.has(key)) {
              const pf = card.providerFacts;
              const existingId = savedInRunIds.get(key);
              const existingJob =
                existingId !== undefined ? deps.store.getJob(existingId) : null;
              if (pf || existingJob) {
                const revised = revisedListing(
                  card,
                  prevSnap?.evidence,
                  existingJob,
                );
                save([
                  {
                    title: card.title,
                    company: pf?.company ?? existingJob!.company,
                    location: pf?.location ?? existingJob!.location,
                    workModes: pf?.workModes ?? existingJob!.workModes,
                    url: card.url,
                    applyUrl: pf?.applyUrl ?? existingJob?.applyUrl ?? null,
                    sourceId: card.sourceId,
                    sourceLabel: card.sourceLabel,
                    sourceJobId: card.sourceJobId ?? null,
                    postedAt:
                      existingJob?.postedAt ??
                      pf?.postedAt ??
                      card.postedAt ??
                      null,
                    ...revised,
                    summary: existingJob?.summary ?? null,
                    seniority: existingJob?.seniority ?? null,
                    employmentType:
                      pf?.employmentType ?? existingJob?.employmentType ?? null,
                    salaryText:
                      pf?.salaryText ?? existingJob?.salaryText ?? null,
                    salaryMin: existingJob?.salary?.min ?? null,
                    salaryMax: existingJob?.salary?.max ?? null,
                    salaryCurrency: existingJob?.salary?.currency ?? null,
                  },
                ]);
              }
            }
          }
        }
      }
      const closed = [...newlyClosed, ...fresh.filter((card) => card.closed)];
      if (closed.length)
        deps.store.closeFoundUrls(
          closed.map((card) => card.url),
          closed,
        );
      const activeOpenUrls = fresh
        .filter(
          (card) =>
            card.listsOnlyActiveOpenings === true &&
            !card.closed &&
            !card.searchRejection,
        )
        .map((card) => card.url);
      if (activeOpenUrls.length) {
        const { needsFitIds } = deps.store.restoreAgeHiddenUrls(activeOpenUrls);
        if (needsFitIds.length) input.fits.enqueue(needsFitIds);
      }
      if (fresh.length) {
        source.row.cards += fresh.length;
        input.write(source);
      }
      if (fresh.length || updatedWaiting.length) {
        await waves.push([...fresh, ...updatedWaiting]);
      }
      // Acceptance is durable. Screening is queue work, never a browser
      // tool's silent connection, in either search depth.
    }
  };
  return {
    start: () => waves.push([]),
    // Only a completed site clears its durable URLs. Partial sites need the
    // previous evidence when Keep reading revisits a saved or pending URL.
    releaseCardEvidence(source: SourceWork) {
      const id = source.target.id;
      const prefix = `${id}\n`;
      acceptedCardEvidence.delete(id);
      deletePrefixedEntries(lateCardUpdates, prefix);
      deletePrefixedEntries(lateClosedKeys, prefix);
      deletePrefixedEntries(lateRejectedKeys, prefix);
      deletePrefixedEntries(savedInRunKeys, prefix);
      deletePrefixedEntries(savedInRunIds, prefix);
      deletePrefixedEntries(savedInRunAddedIds, prefix);
      deletePrefixedEntries(nested, prefix);
      deletePrefixedEntries(rateLimitRequeueAttempts, prefix);
    },
    hasPendingDirectories: (source: SourceWork) =>
      Boolean(pendingDirectories.get(source)),
    restore(source: SourceWork, retry = false) {
      const id = source.target.id;
      if (retry) {
        queue.reopen(id);
        // An index that failed during the previous attempt is still queued.
        // Only the durable page log and navigation can prove completion now.
        for (const key of indexesInRun.keys())
          if (key.startsWith(`${id}\n`)) indexesInRun.delete(key);
      }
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
      const directories = durable.directories(input.searchId, source.target);
      const root = new Set<string>();
      for (const card of durable.restoredCards(input.searchId, id)) {
        source.urls.add(card.url);
        // A root list cannot retire a directory's postings, even after
        // collection finished. Old queues have no per-card origin.
        if (!card.pending) continue;
        if (card.nested ?? directories.length) nested.add(`${id}\n${card.url}`);
        else root.add(card.url);
      }
      if (root.size) {
        restored.set(id, root);
        queue.hold(id);
      }
      // Restore directories by their observed address. Their redirect cards
      // may have disappeared, aged out or already passed through screening.
      for (const { url, complete } of directories) {
        if (complete) continue;
        const key = `${id}\n${indexUrlKey(url)}`;
        if (indexesInRun.get(key)?.completed === null) continue;
        const index: IndexRead = { waiting: [], completed: null };
        indexesInRun.set(key, index);
        pendingDirectories.set(
          source,
          (pendingDirectories.get(source) ?? 0) + 1,
        );
        input.browser(source, async (browserSignal) => {
          try {
            await collectIndex(
              source,
              url,
              "browser",
              browserSignal,
              (completed) => {
                index.completed = completed;
                if (index.waiting.length)
                  finishRead(
                    index.waiting.splice(0),
                    { jobs: [], failures: [] },
                    completed,
                  );
              },
            );
          } finally {
            pendingDirectories.set(source, pendingDirectories.get(source)! - 1);
          }
          input.settled(source);
        });
      }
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
        if (outcome === "outside_window")
          source.row.outsideWindow = (source.row.outsideWindow ?? 0) + total;
      }
    },
    /**
     * A complete fresh inventory is the site's current list. Cards an
     * interrupted run queued that it no longer lists are gone from the site:
     * drop those still waiting instead of reading each one.
     */
    async finishCollection(
      source: SourceWork,
      live?: ReadonlySet<string>,
      options?: { listsOnlyActiveOpenings?: boolean },
    ) {
      const id = source.target.id;
      if (live && options?.listsOnlyActiveOpenings) {
        const feedRead = deps.store.recordActiveFeedRead({
          sourceId: id,
          liveUrls: live,
        });
        if (feedRead.changedJobIds.length) {
          const toFit = feedRead.changedJobIds.filter((jobId) => {
            const job = deps.store.getJobForFit(jobId);
            return Boolean(
              job &&
                job.stage === "found" &&
                !job.stageNote?.startsWith("Closed:"),
            );
          });
          if (toFit.length) input.fits.enqueue(toFit);
        }
      }
      const urls = restored.get(id);
      if (!urls) return;
      restored.delete(id);
      const dropped = live
        ? waves.drop(
            id,
            [...urls].filter((url) => !live.has(url)),
          )
        : [];
      queue.release(id);
      await waves.push([]);
      if (!dropped.length) return;
      for (const url of dropped) source.urls.delete(url);
      source.row.cards -= dropped.length;
      traceEvent("search_queue_refreshed", {
        sourceId: source.target.id,
        restored: urls.size,
        dropped: dropped.length,
      });
      input.write(source);
    },
    accept,
    /** Screening and every queued read; a read may find an index and add cards. */
    async drain() {
      // A collector that threw before returning an inventory cannot prove
      // removal. Release its pending reads as well.
      for (const id of restored.keys()) {
        const source = sources.get(id);
        if (source) await this.finishCollection(source);
      }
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
            else
              noteMissingSource(
                "requeue_browser_rate_limit",
                sourceId,
                group.length,
                group,
              );
          }
          if (readsInFlight.size) continue;
        }
        break;
      }
      if (readError) throw readError;
    },
    missingSourceSkipped: () => ({
      total: missingSourceTotal,
      bySource: Object.fromEntries(missingSourceBySource),
    }),
  };
}
