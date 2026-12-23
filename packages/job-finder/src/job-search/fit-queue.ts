import { abortable } from "./async";
import {
  getModelRequestYield,
  withModelRequestYield,
  withoutModelRequestYield,
  type ModelRequestYieldControl,
} from "@nestor/ai-providers";
import { listingFitPrefixFingerprint } from "@nestor/browser-agent";
import { normalizeEmployerKey, speedLevelOf } from "@nestor/contracts";
import { reportSelfLimitHit, yieldToEventLoop } from "@nestor/core";
import {
  runTraceEnabled,
  traceEvent,
  withTraceScope,
} from "@nestor/core/run-trace";
import { readFitCompanyApplicationHistory } from "@nestor/db/applications";
import { createPreferencesStore, type JobStore } from "@nestor/db/job-store";
import {
  LISTING_FIT_SCORER_VERSION,
  fitContextFingerprint,
  fitContextInput,
  fitInputFingerprint,
  fitWireContext,
} from "./fit-input";
import type { JobSearchContext, JobSearchRunnerDeps } from "./types";
import type {
  JobChange,
  JobDetail,
  JobSearchSettings,
} from "@nestor/contracts";

/**
 * One fit request: the person's evidence plus listings up to this estimate.
 * The budget bounds each batch, not the pass: a pass-wide budget let one
 * batch spend it, so a 1,800-job backlog went one request at a time with a
 * pause between passes while the other request slots sat idle.
 */
const BATCH_TOKENS = 50_000;
const BATCH_JOBS = 48;
/** Small first batch for fresh search discoveries so scoring finishes fast and warms the shared prompt prefix. */
const FIT_LEAD_BATCH_JOBS = 2;
const FIT_LEAD_BATCH_WAIT_MS = 250;
const FIT_PRIORITY_PARTIAL_WAIT_MS = 3_000;
const FIT_BACKGROUND_PARTIAL_WAIT_MS = 25_000;
const FIT_PREFIX_TTL_MS = 4 * 60_000;
const BACKGROUND_FIT_IDLE_LIMIT = { standard: 4, faster: 8, maximum: 12 };

/**
 * True when SQLite has any application actively running or submitting.
 * Used as the default Apply-activity check when no live ApplicationService
 * hook is wired.
 */
export function hasActiveApplyWork(store: JobStore): boolean {
  return Boolean(
    store
      .sql(
        "SELECT 1 FROM applications WHERE state IN ('running', 'submitting') LIMIT 1",
      )
      .get(),
  );
}

export function createRecoveryFitLimit(
  store: JobStore,
  throttled: () => boolean,
  isApplyActive: () => boolean = () => hasActiveApplyWork(store),
): (lane: FitLane) => number | undefined {
  const { settings } = createPreferencesStore(store);
  return (lane) => {
    if (isApplyActive()) return 0;
    if (throttled()) return 1;
    if (lane !== "background") return undefined;
    return BACKGROUND_FIT_IDLE_LIMIT[speedLevelOf(settings.read())];
  };
}

interface FitPrefix {
  active: number;
  warmedAt?: number;
  warmWithSingleJob: boolean;
}

type FitLane = "visible" | "priority" | "background";

interface FitBatch {
  entries: { job: JobDetail; queuedAt: number }[];
  lane: FitLane;
  concurrencyLimit: number;
  lead?: boolean;
  freshIds?: ReadonlySet<number>;
}

/**
 * A limit on fit scoring is recorded under the sources of the listings it
 * concerns, as their fit calls are, so evidence for a run that shares the
 * trace (an application beside the search) leaves it out.
 */
function reportFitLimit(
  jobs: readonly (JobDetail | null | undefined)[],
  hit: Parameters<typeof reportSelfLimitHit>[0],
): void {
  if (!runTraceEnabled()) return reportSelfLimitHit(hit);
  withTraceScope(
    {
      sourceId: undefined,
      sourceUrl: undefined,
      sourceIds: [
        ...new Set(
          jobs.flatMap(
            (job) => job?.sightings.map((sighting) => sighting.sourceId) ?? [],
          ),
        ),
      ],
    },
    () => reportSelfLimitHit(hit),
  );
}

/**
 * Fit requests that outlive the queue that sent them. A search's Stop, or a
 * new search replacing background scoring, ends what a queue takes next; a
 * request already sent is paid for, so it runs on until `signal` (the app
 * quitting) and its answer is kept when its inputs are unchanged. Every
 * queue sharing these waits for a listing another queue has in flight
 * instead of asking about it a second time, and counts the person's request
 * limit over all of their requests.
 */
export interface FitRequests {
  signal: AbortSignal;
  /** Profile edits hold dispatch across both search and background queues. */
  paused: Promise<void> | null;
  /** Each listing's request that has not answered yet. */
  inFlight: Map<number, Promise<void>>;
  /** Requests sent and not answered yet, from every queue. */
  sent: Set<Promise<void>>;
  /** Queues waiting for a request to answer and free a place. */
  wake: Set<() => void>;
  /** Shared wire prefixes across search and background scoring. */
  prefixes: Map<string, FitPrefix>;
  lastDispatchedPrefix?: string;
  now: () => number;
}

export const createFitRequests = (
  signal: AbortSignal,
  now: () => number = Date.now,
): FitRequests => ({
  signal,
  paused: null,
  inFlight: new Map(),
  sent: new Set(),
  wake: new Set(),
  prefixes: new Map(),
  now,
});

/** Scores queued jobs in parallel batches. Unfinished work stays persisted. */
export function createFitQueue(
  deps: JobSearchRunnerDeps,
  context: JobSearchContext,
  signal: AbortSignal,
  limit: number,
  onScored: (count: number) => void,
  onError: (error: unknown) => void,
  settings?: JobSearchSettings,
  onProgress: () => void = () => {},
  requests: FitRequests = createFitRequests(signal),
  options?: {
    /** Scorer-stale rows that use the background lane until prioritized. */
    backgroundIds?: ReadonlySet<number>;
    /** Throttle all lanes while recovering from a provider rate limit. */
    laneLimit?: (lane: FitLane) => number | undefined;
    /** Background yield control scoped strictly to provider fitJobs calls. */
    yieldControl?: ModelRequestYieldControl;
  },
) {
  const pending = new Map<number, number>();
  const freshIds = new Set<number>();
  const addPending = (id: number, queuedAt = requests.now()) =>
    pending.set(id, Math.min(queuedAt, pending.get(id) ?? queuedAt));
  const seen = new Set<number>();
  const inFlight = new Set<number>();
  const active = new Set<Promise<void>>();
  const employerPriority = new Set<number>();
  const ranks = (ids: readonly number[]) =>
    new Map(ids.map((id, index) => [id, index]));
  let visibleOrder = ranks([]);
  let savedOrder = ranks([]);
  const laneFor = (id: number): FitLane =>
    visibleOrder.has(id)
      ? "visible"
      : options?.backgroundIds?.has(id) && !employerPriority.has(id)
        ? "background"
        : "priority";
  const orderedPending = () =>
    [...pending.keys()].sort(
      (a, b) =>
        (visibleOrder.get(a) ?? visibleOrder.size) -
          (visibleOrder.get(b) ?? visibleOrder.size) ||
        Number(employerPriority.has(b)) - Number(employerPriority.has(a)) ||
        Number(laneFor(a) === "background") -
          Number(laneFor(b) === "background") ||
        Number(freshIds.has(b)) - Number(freshIds.has(a)) ||
        (savedOrder.get(a) ?? savedOrder.size) -
          (savedOrder.get(b) ?? savedOrder.size),
    );
  const hasPendingFresh = () => {
    for (const id of pending.keys())
      if (freshIds.has(id) && laneFor(id) !== "background") return true;
    return false;
  };
  const hasPendingPriority = () => {
    for (const id of pending.keys())
      if (laneFor(id) !== "background") return true;
    return false;
  };
  /** Listings this queue is waiting on because another queue asked first. */
  const waiting = new Map<number, Promise<void>>();
  const waitingMeta = new Map<number, { queuedAt: number; fresh: boolean }>();
  const stopped = new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const cutoff =
    !settings || settings.postedWithin === "any"
      ? null
      : Date.now() - (settings.postedWithin === "week" ? 7 : 30) * 86_400_000;
  let scored = 0,
    judging = 0,
    drainers = 0,
    readingContext = 0;
  let lastPrefix: { revision: string; key: string } | undefined;
  const isWarm = (prefix: FitPrefix | undefined) =>
    prefix?.warmedAt !== undefined &&
    requests.now() - prefix.warmedAt < FIT_PREFIX_TTL_MS;
  let deferred = false;
  let unanswered = false;
  let laneYielded = false;
  let transportYielded = false;
  let yieldRetryAt = 0;
  let yieldRateLimited = false;
  let yieldNextAttempt = 0;
  const effectiveYieldControl: ModelRequestYieldControl = {
    shouldYield: () =>
      signal.aborted || Boolean(options?.yieldControl?.shouldYield()),
    onYield: (wake) => {
      const unsubOuter = options?.yieldControl?.onYield?.(wake);
      if (signal.aborted) {
        wake();
        return () => {
          unsubOuter?.();
        };
      }
      signal.addEventListener("abort", wake, { once: true });
      return () => {
        signal.removeEventListener("abort", wake);
        unsubOuter?.();
      };
    },
    ...(options?.yieldControl?.initialAttempt !== undefined
      ? { initialAttempt: options.yieldControl.initialAttempt }
      : {}),
  };
  let unsubscribeApplicationFits: (() => void) | undefined;
  const stopWatchingApplicationFits = () => {
    unsubscribeApplicationFits?.();
    unsubscribeApplicationFits = undefined;
  };
  const watchApplicationFitsWhileBusy = () => {
    if (signal.aborted) {
      stopWatchingApplicationFits();
      return;
    }
    if (pending.size || active.size || waiting.size)
      unsubscribeApplicationFits ??= deps.store.onChange(
        prioritizeEmployerFits,
      );
    else stopWatchingApplicationFits();
  };
  signal.addEventListener("abort", stopWatchingApplicationFits, { once: true });
  let partialTimer: ReturnType<typeof setTimeout> | null = null;
  let partialTimerWaitMs: number | null = null;
  let partialReady = false;
  let freshLeadDispatched = false;
  const clearTimer = () => {
    if (partialTimer) clearTimeout(partialTimer);
    partialTimer = null;
    partialTimerWaitMs = null;
    partialReady = false;
  };
  signal.addEventListener("abort", clearTimer, { once: true });
  const liveContext = async () => {
    while (true) {
      requests.signal.throwIfAborted();
      const revision = deps.store.fitRevision();
      const current = await abortable(deps.readContext(), requests.signal);
      if (revision !== deps.store.fitRevision()) continue;
      return {
        revision,
        current: {
          ...current,
          remoteCountsAsAnyLocation:
            deps.readRemoteCountsAsAnyLocation?.() ??
            current.remoteCountsAsAnyLocation ??
            context.remoteCountsAsAnyLocation ??
            true,
        },
      };
    }
  };
  const eligible = (job: JobDetail | null): job is JobDetail =>
    Boolean(
      job &&
      job.stage !== "shortlisted" &&
      job.stage !== "resume" &&
      job.stage !== "applied" &&
      job.hideOwner !== "closed_listing" &&
      (job.fitScore === null || job.fitStale) &&
      !job.stageNote?.startsWith("Closed:") &&
      !(
        job.stage === "hidden" &&
        job.fitScore === null &&
        cutoff !== null &&
        job.postedAt &&
        Date.parse(job.postedAt) < cutoff
      ),
    );
  const overhead =
    Math.ceil(
      JSON.stringify(fitContextInput(context, settings?.note)).length / 3.5,
    ) + 1800;
  const estimate = (job: JobDetail) =>
    Math.ceil(
      (job.description.length + job.title.length + job.location.length) / 3.5,
    ) + 500;

  const deferUnanswered = (jobs: JobDetail[], error: unknown) => {
    if (signal.aborted) return;
    onError(error);
    // An account refusal, rate limit or Stop may have parked this queue.
    if (signal.aborted || !jobs.length) return;
    for (const { id } of jobs) seen.delete(id);
    unanswered = true;
  };

  const judge = async (batch: FitBatch, prefixWasWarm: boolean) => {
    const jobs = batch.entries.map(({ job }) => job);
    let forcedAtDispatch = new Set<number>();
    let release!: () => void;
    const flight = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (const job of jobs) {
      inFlight.add(job.id);
      requests.inFlight.set(job.id, flight);
    }
    requests.sent.add(flight);
    judging += jobs.length;
    readingContext++;
    onProgress();
    let activePrefix: FitPrefix | undefined;
    try {
      // Answers that land together start as many batches together. Each one's
      // reads take a turn of their own, so the window can respond in between.
      const { current, revision } = await yieldToEventLoop()
        .then(liveContext)
        .finally(() => {
          readingContext--;
        });
      if (signal.aborted) return;
      // An edit or active Apply wave can arrive while this batch is reading its
      // inputs, before the request is sent. Return its IDs to the queue without
      // hitting the provider.
      const currentLimit = Math.min(
        limit,
        options?.laneLimit?.(batch.lane) ?? limit,
      );
      if (requests.paused || currentLimit <= 0) {
        if (currentLimit <= 0) laneYielded = true;
        for (const { job, queuedAt } of batch.entries) {
          addPending(job.id, queuedAt);
          if (batch.freshIds?.has(job.id)) freshIds.add(job.id);
        }
        if (batch.lead) freshLeadDispatched = false;
        return;
      }
      // Drop any job that was shortlisted, moved, or queued for Apply while
      // liveContext() was awaiting so we never dispatch wasted fit_batch calls.
      const stillEligibleJobs = jobs.flatMap(({ id }) => {
        const job = deps.store.getJobForFit(id);
        return eligible(job) ? [job] : [];
      });
      if (!stillEligibleJobs.length) return;
      forcedAtDispatch = new Set(
        stillEligibleJobs
          .filter((job) => job.fitForceRescore)
          .map((job) => job.id),
      );
      const contextKey = fitContextFingerprint(current, settings?.note);
      const prefixKey = `${revision}:${listingFitPrefixFingerprint(fitWireContext(current))}`;
      lastPrefix = { revision, key: prefixKey };
      const companyHistory = readFitCompanyApplicationHistory(
        deps.store,
        stillEligibleJobs.map(({ company }) => company),
      );
      const assessmentDate = new Date(requests.now())
        .toISOString()
        .slice(0, 10);
      const fingerprints = new Map(
        stillEligibleJobs.map((job) => [
          job.id,
          fitInputFingerprint(
            contextKey,
            job,
            companyHistory.get(normalizeEmployerKey(job.company)),
            assessmentDate,
          ),
        ]),
      );
      const answered = new Set<number>();
      // A stored answer for these exact inputs is the judgment; a stale flag
      // from a change that left them as they were is not a reason to pay again.
      // Explicit user-requested re-scores (`fitForceRescore`) intentionally
      // bypass fingerprint reuse once so the model issues a fresh judgment.
      // The fingerprint covers the rubric version, so a match also says which
      // rubric made a judgment saved before the version was kept with it.
      const kept = stillEligibleJobs.flatMap((job) =>
        !job.fitForceRescore &&
        job.fit &&
        job.fitScore !== null &&
        job.fit.inputFingerprint === fingerprints.get(job.id)
          ? [
              {
                ...job.fit,
                contextFingerprint: contextKey,
                scorerVersion: LISTING_FIT_SCORER_VERSION,
                id: job.id,
              },
            ]
          : [],
      );
      if (kept.length) {
        // Re-check DB force flag and fit eligibility before reusing a prior fingerprint
        // in case an explicit user re-score, shortlist, or closure arrived while liveContext() awaited.
        const reusable: typeof kept = [];
        for (const fit of kept) {
          const currentRow = deps.store.getJobForFit(fit.id);
          if (!currentRow || !eligible(currentRow)) {
            answered.add(fit.id);
            continue;
          }
          if (!currentRow.fitForceRescore) reusable.push(fit);
        }
        if (reusable.length) {
          deps.store.setFit(reusable);
          for (const fit of reusable) answered.add(fit.id);
        }
      }
      let asked = stillEligibleJobs.filter((job) => !answered.has(job.id));
      if (!asked.length) return;
      // Another queue can read the same new inputs while we are preparing
      // this batch. Claim the prefix before contacting the model.
      for (const [oldKey, oldPrefix] of requests.prefixes)
        if (oldKey !== prefixKey && !oldPrefix.active && !isWarm(oldPrefix))
          requests.prefixes.delete(oldKey);
      const prefix = requests.prefixes.get(prefixKey);
      const prefixWarm = isWarm(prefix);
      if (prefix?.active && !prefixWarm) {
        for (const { job, queuedAt } of batch.entries)
          if (!answered.has(job.id)) {
            addPending(job.id, queuedAt);
            if (batch.freshIds?.has(job.id)) freshIds.add(job.id);
          }
        if (batch.lead) freshLeadDispatched = false;
        return;
      }
      const batchPrefix = prefix ?? {
        active: 0,
        warmWithSingleJob:
          requests.lastDispatchedPrefix !== undefined &&
          requests.lastDispatchedPrefix !== prefixKey,
      };
      if (!prefixWarm && batchPrefix.warmWithSingleJob) {
        // A different Fit context or employer history needs a new lead
        // request before the rest of this batch can fan out.
        const [first, ...rest] = asked;
        const remaining = new Set(rest.map((job) => job.id));
        for (const { job, queuedAt } of batch.entries)
          if (remaining.has(job.id)) {
            addPending(job.id, queuedAt);
            if (batch.freshIds?.has(job.id)) freshIds.add(job.id);
          }
        asked = [first!];
      }
      activePrefix = batchPrefix;
      batchPrefix.active++;
      requests.prefixes.set(prefixKey, batchPrefix);
      requests.lastDispatchedPrefix = prefixKey;
      const persist = async (
        updates: Awaited<ReturnType<typeof deps.engine.fitJobs>>,
      ) => {
        requests.signal.throwIfAborted();
        const newUpdates = updates.filter(({ id }) => !answered.has(id));
        if (!newUpdates.length) return;
        // Saving is a turn of its own too, before the context is read, so
        // nothing changes between that read and the write.
        await yieldToEventLoop();
        // Keep a paid answer until the edits settle. If the final inputs
        // match, including after a reverted edit, it can still be reused.
        let latest: JobSearchContext;
        do {
          while (requests.paused)
            await abortable(requests.paused, requests.signal);
          ({ current: latest } = await liveContext());
        } while (requests.paused);
        requests.signal.throwIfAborted();
        const latestKey = fitContextFingerprint(latest, settings?.note);
        const currentJobs = newUpdates.map((update) => ({
          update,
          job: deps.store.getJobForFit(update.id),
        }));
        const latestHistory = readFitCompanyApplicationHistory(
          deps.store,
          currentJobs.flatMap(({ job }) => (job ? [job.company] : [])),
        );
        const valid = currentJobs.flatMap(({ update, job }) => {
          if (answered.has(update.id)) return [];
          // If the user explicitly queued a forced re-score while this
          // non-forced automatic request was in flight, never let the stale
          // response clear fit_stale=5; re-queue so the scorer runs fresh.
          if (job?.fitForceRescore && !forcedAtDispatch.has(update.id)) {
            deferred = true;
            addPending(update.id);
            return [];
          }
          // If the job was shortlisted, closed, applied, or otherwise left
          // fit eligibility while the model call was in flight, drop the
          // stale reply without overwriting it or re-queuing another pass.
          if (!job || !eligible(job)) {
            answered.add(update.id);
            return [];
          }
          const fingerprint = fingerprints.get(update.id);
          if (
            !fingerprint ||
            fingerprint !==
              fitInputFingerprint(
                latestKey,
                job,
                latestHistory.get(normalizeEmployerKey(job.company)),
                assessmentDate,
              )
          ) {
            deferred = true;
            return [];
          }
          answered.add(update.id);
          return [
            {
              ...update,
              inputFingerprint: fingerprint,
              contextFingerprint: latestKey,
              scorerVersion: LISTING_FIT_SCORER_VERSION,
            },
          ];
        });
        deps.store.setFit(valid);
        scored += valid.length;
        onScored(valid.length);
      };
      const tracing = runTraceEnabled();
      const startedAt = requests.now();
      const oldest = tracing
        ? Math.min(
            ...batch.entries.flatMap(({ job, queuedAt }) =>
              answered.has(job.id) ? [] : [queuedAt],
            ),
          )
        : startedAt;
      let inputTokens: number | null = null;
      let cachedInputTokens: number | null = null;
      let reasoningTokens: number | null = null;
      let updates: Awaited<ReturnType<typeof deps.engine.fitJobs>>;
      try {
        const request = abortable(
          withModelRequestYield(effectiveYieldControl, () =>
            deps.engine.fitJobs({
              jobs: asked.map((job) => {
                const facts = companyHistory.get(
                  normalizeEmployerKey(job.company),
                );
                return {
                  ...job,
                  fit: null,
                  ...(facts ? { companyApplicationHistory: facts } : {}),
                };
              }),
              context: current,
              signal: requests.signal,
              prefixWarm,
              assessmentDate,
              onBatch: (fits) =>
                withoutModelRequestYield(() => persist([...fits])),
              ...(tracing
                ? {
                    onUsage: (usage) => {
                      inputTokens = (inputTokens ?? 0) + usage.inputTokens;
                      cachedInputTokens =
                        (cachedInputTokens ?? 0) + usage.cachedInputTokens;
                      reasoningTokens =
                        (reasoningTokens ?? 0) + usage.reasoningTokens;
                    },
                  }
                : {}),
              ...(settings?.note ? { request: settings.note } : {}),
              ...(settings?.postedWithin
                ? { postedWithin: settings.postedWithin }
                : {}),
            }),
          ),
          requests.signal,
        );
        // A new queue can reuse a prefix warmed by an earlier queue.
        if (!prefixWasWarm && prefixWarm) pump();
        updates = await request;
      } catch (error) {
        requests.signal.throwIfAborted();
        const yieldHit = getModelRequestYield(error);
        if (yieldHit) {
          if (!signal.aborted) {
            transportYielded = true;
            yieldRetryAt = Math.max(yieldRetryAt, yieldHit.retryAt);
            yieldNextAttempt = Math.max(yieldNextAttempt, yieldHit.nextAttempt);
            if (yieldHit.rateLimited) yieldRateLimited = true;
          }
          for (const job of asked) {
            if (!answered.has(job.id)) {
              seen.delete(job.id);
            }
          }
          return;
        }
        // Keep streamed answers. The runner retries the rest in its delayed pass.
        deferUnanswered(
          asked.filter((job) => !answered.has(job.id)),
          error,
        );
        return;
      }
      requests.signal.throwIfAborted();
      await persist(updates);
      // A completed provider response that returned at least one fit has
      // already written the shared prompt prefix to cache; one omitted job ID
      // should not re-cool the prefix and serialize subsequent batches.
      const completedAt = requests.now();
      if (updates.length > 0) {
        batchPrefix.warmedAt = completedAt;
        batchPrefix.warmWithSingleJob = false;
      }
      // Superseded returned judgments are not technical omissions.
      for (const update of updates) answered.add(update.id);
      const missing = asked.filter((job) => !answered.has(job.id));
      if (missing.length) {
        deferUnanswered(
          missing,
          new Error(
            `Fit response omitted job ids: ${missing.map((job) => job.id).join(", ")}. Their listings remain saved and unscored.`,
          ),
        );
        return;
      }
      // A stream delta reports progress, not a completed cache write. Keep
      // the first batch alone until its request has completed successfully.
      batchPrefix.warmedAt = completedAt;
      batchPrefix.warmWithSingleJob = false;
      if (tracing) {
        traceEvent("fit_batch_completed", {
          batchSize: asked.length,
          lane: batch.lane,
          queueWaitMs: Math.max(0, startedAt - oldest),
          concurrencyLimit: prefixWarm ? batch.concurrencyLimit : 1,
          prefixWarm,
          inputTokens,
          cachedInputTokens,
          cachedInputSharePct:
            inputTokens && cachedInputTokens !== null
              ? (100 * cachedInputTokens) / inputTokens
              : null,
          reasoningTokens,
          durationMs: Math.max(0, completedAt - startedAt),
        });
      }
    } catch (error) {
      if (!signal.aborted) onError(error);
    } finally {
      if (activePrefix) activePrefix.active--;
      for (const job of jobs) {
        inFlight.delete(job.id);
        if (requests.inFlight.get(job.id) === flight)
          requests.inFlight.delete(job.id);
      }
      requests.sent.delete(flight);
      release();
      judging -= jobs.length;
      onProgress();
      for (const wake of [...requests.wake]) wake();
    }
  };

  /** Takes the listing up again once the other queue's request has answered. */
  const awaitFlight = (
    id: number,
    queuedAt: number,
    fresh: boolean,
    flight: Promise<void>,
  ) => {
    const existing = waitingMeta.get(id);
    if (existing) {
      existing.queuedAt = Math.min(existing.queuedAt, queuedAt);
      existing.fresh ||= fresh;
    } else {
      waitingMeta.set(id, { queuedAt, fresh });
    }
    if (waiting.has(id)) return;
    waiting.set(
      id,
      flight.then(() => {
        waiting.delete(id);
        const meta = waitingMeta.get(id);
        waitingMeta.delete(id);
        if (signal.aborted) return;
        const job = deps.store.getJobForFit(id);
        if (!eligible(job)) {
          watchApplicationFitsWhileBusy();
          return;
        }
        if (meta?.fresh) freshIds.add(id);
        addPending(id, meta?.queuedAt ?? queuedAt);
        pump();
      }),
    );
  };

  /**
   * The next batch from the front of the queue. The first fresh discovery batch
   * flushes promptly at up to FIT_LEAD_BATCH_JOBS so inference finishes fast
   * and warms the shared prompt prefix. Subsequent short batches wait briefly
   * for more listings unless the queue is draining, a listing is visible, or
   * new employer history invalidated its score.
   * An unusually long listing goes alone with its full evidence.
   */
  const takeBatch = (
    draining: boolean,
    flushPartial: boolean,
  ): FitBatch | { blockedAt: number } | { yielded: true } | null => {
    const entries: FitBatch["entries"] = [];
    let lane: FitLane | undefined;
    let concurrencyLimit = limit;
    let tokens = overhead,
      full = false,
      employerChanged = false,
      lead = false;
    const allowLeadBatch =
      !freshLeadDispatched && !draining && hasPendingFresh();
    for (const id of orderedPending()) {
      const jobLane = laneFor(id);
      if (lane && (lane === "background") !== (jobLane === "background")) {
        // Urgent work may flush a short batch without spending its slots on
        // unrelated background rows.
        full = true;
        break;
      }
      const queuedAt = pending.get(id)!;
      const wasFresh = freshIds.has(id);
      const flight = requests.inFlight.get(id);
      const job = flight ? null : deps.store.getJobForFit(id);
      if (flight) awaitFlight(id, queuedAt, wasFresh, flight);
      if (!eligible(job)) {
        pending.delete(id);
        freshIds.delete(id);
        continue;
      }
      if (!lane) {
        lane = jobLane;
        concurrencyLimit = Math.min(limit, options?.laneLimit?.(lane) ?? limit);
        if (concurrencyLimit <= 0) return { yielded: true };
        if (requests.sent.size >= concurrencyLimit)
          return { blockedAt: concurrencyLimit };
        lead = allowLeadBatch && lane === "priority" && freshIds.has(id);
      }
      const cost = estimate(job);
      if (entries.length && tokens + cost > BATCH_TOKENS) {
        reportFitLimit([...entries.map((entry) => entry.job), job], {
          limit: "fit_batch_tokens",
          kind: "input",
          value: BATCH_TOKENS,
          where: "job-finder/fitQueue/takeBatch",
        });
        full = true;
        break;
      }
      entries.push({ job, queuedAt });
      employerChanged ||= employerPriority.has(id);
      tokens += cost;
      if (lead && entries.length === FIT_LEAD_BATCH_JOBS) {
        full = true;
        break;
      }
      if (entries.length === BATCH_JOBS) {
        if (entries.length < pending.size)
          reportFitLimit(
            entries.map(({ job }) => job),
            {
              limit: "fit_batch_jobs",
              kind: "jobs",
              value: BATCH_JOBS,
              where: "job-finder/fitQueue/takeBatch",
            },
          );
        full = true;
        break;
      }
    }
    if (
      !lane ||
      (!full &&
        !draining &&
        !flushPartial &&
        lane !== "visible" &&
        !employerChanged)
    )
      return null;
    const batchFreshIds = new Set<number>();
    for (const { job } of entries) {
      pending.delete(job.id);
      if (freshIds.delete(job.id)) batchFreshIds.add(job.id);
    }
    return {
      entries,
      lane,
      concurrencyLimit,
      ...(lead ? { lead: true } : {}),
      ...(batchFreshIds.size > 0 ? { freshIds: batchFreshIds } : {}),
    };
  };

  const pump = () => {
    if (signal.aborted) {
      clearTimer();
      pending.clear();
      freshIds.clear();
      waitingMeta.clear();
      requests.wake.delete(pump);
      stopWatchingApplicationFits();
      return;
    }
    if (transportYielded) {
      clearTimer();
      requests.wake.delete(pump);
      watchApplicationFitsWhileBusy();
      return;
    }
    if (requests.paused || !pending.size) {
      watchApplicationFitsWhileBusy();
      clearTimer();
      requests.wake.delete(pump);
      return;
    }
    const prefix =
      lastPrefix && lastPrefix.revision === deps.store.fitRevision()
        ? requests.prefixes.get(lastPrefix.key)
        : undefined;
    const canUsePrefix = () =>
      isWarm(prefix) || (!readingContext && !prefix?.active);
    let blocked = false;
    let yieldedNow = false;
    while (pending.size && canUsePrefix()) {
      const batch = takeBatch(drainers > 0, partialReady);
      if (batch === null) break;
      if ("yielded" in batch) {
        laneYielded = true;
        yieldedNow = true;
        clearTimer();
        break;
      }
      if ("blockedAt" in batch) {
        blocked = true;
        reportFitLimit(
          runTraceEnabled()
            ? orderedPending()
                .slice(0, BATCH_JOBS)
                .map((id) => deps.store.getJob(id))
            : [],
          {
            limit: "fit_concurrency",
            kind: "concurrency",
            value: batch.blockedAt,
            where: "job-finder/fitQueue/pump",
          },
        );
        break;
      }
      clearTimer();
      if (batch.lead || (batch.freshIds && batch.freshIds.size > 0))
        freshLeadDispatched = true;
      const task = judge(batch, isWarm(prefix))
        .catch((error: unknown) => {
          if (!signal.aborted) onError(error);
        })
        .finally(() => {
          active.delete(task);
          pump();
        });
      active.add(task);
    }
    watchApplicationFitsWhileBusy();
    if (pending.size && !yieldedNow && (blocked || !canUsePrefix()))
      requests.wake.add(pump);
    else requests.wake.delete(pump);
    if (!pending.size || drainers || yieldedNow) clearTimer();
    else if (!partialReady) {
      const waitMs =
        !freshLeadDispatched && hasPendingFresh()
          ? FIT_LEAD_BATCH_WAIT_MS
          : hasPendingPriority()
            ? FIT_PRIORITY_PARTIAL_WAIT_MS
            : FIT_BACKGROUND_PARTIAL_WAIT_MS;
      if (
        !partialTimer ||
        (partialTimerWaitMs !== null && waitMs < partialTimerWaitMs)
      ) {
        if (partialTimer) clearTimeout(partialTimer);
        partialTimerWaitMs = waitMs;
        partialTimer = setTimeout(() => {
          partialTimer = null;
          partialTimerWaitMs = null;
          partialReady = true;
          pump();
        }, waitMs);
        partialTimer.unref();
      }
    }
  };

  signal.addEventListener(
    "abort",
    () => {
      pending.clear();
      freshIds.clear();
      waitingMeta.clear();
      requests.wake.delete(pump);
    },
    { once: true },
  );

  function prioritizeEmployerFits(change: JobChange) {
    if (signal.aborted || change.cause !== "application_fit") return;
    // A large invalidation omits IDs from its notification. The durable
    // ready lane is the source of truth in that case, excluding unrelated
    // bulk background rows (fit_stale IN (2, 5)) even for live search queues
    // that do not pass backgroundIds, and skipping view-deferred (fit_stale=4)
    // rows via getJobForFit.
    const backgroundExcluded =
      change.ids === null
        ? new Set([
            ...(options?.backgroundIds ?? []),
            ...deps.store.backgroundFitJobIds(Number.MAX_SAFE_INTEGER),
          ])
        : null;
    const ids =
      change.ids ??
      deps.store
        .unscoredJobIds(Number.MAX_SAFE_INTEGER)
        .filter((id) => !backgroundExcluded?.has(id));
    let added = false;
    for (const id of ids) {
      if (!deps.store.getJobForFit(id)) continue;
      employerPriority.add(id);
      addPending(id);
      added = true;
    }
    if (!added) return;
    pump();
    onProgress();
  }

  return {
    get pendingCount() {
      return pending.size;
    },
    get activeCount() {
      return judging;
    },
    get scored() {
      return scored;
    },
    get needsAnotherPass() {
      return deferred || unanswered;
    },
    get hadUnansweredJobs() {
      return unanswered;
    },
    get yielded() {
      return transportYielded || laneYielded;
    },
    get yieldRetryAt() {
      return yieldRetryAt;
    },
    get yieldRateLimited() {
      return yieldRateLimited;
    },
    get yieldNextAttempt() {
      return yieldNextAttempt;
    },
    enqueue(ids: readonly number[], enqueueOptions?: { fresh?: boolean }) {
      if (signal.aborted) return;
      const isFresh = enqueueOptions?.fresh !== false;
      let added = false;
      for (const id of ids) {
        if (inFlight.has(id) || pending.has(id) || waiting.has(id)) continue;
        const job = deps.store.getJobForFit(id);
        if (!eligible(job)) continue;
        if (!seen.has(id) || job.fitStale) {
          seen.add(id);
          if (isFresh) freshIds.add(id);
          addPending(id);
          added = true;
        }
      }
      if (!added) return;
      pump();
      onProgress();
    },
    refresh(
      ids: readonly number[],
      visible: readonly number[],
      includeInFlight = false,
    ) {
      if (signal.aborted) return;
      savedOrder = ranks(ids);
      visibleOrder = ranks(visible);
      // A change to the inputs also queues in-flight IDs. Once their
      // requests answer, takeBatch checks whether there is still work.
      for (const id of ids) {
        if (!includeInFlight && inFlight.has(id)) continue;
        seen.add(id);
        addPending(id);
      }
      pump();
      onProgress();
    },
    prioritize(ids: readonly number[]) {
      visibleOrder = ranks(ids);
      pump();
    },
    resume: pump,
    /**
     * Settles when this queue's work has answered, or at once when it is
     * stopped: requests already sent then finish on their own.
     */
    async drain() {
      drainers++;
      try {
        while (!signal.aborted) {
          if (requests.paused) {
            await Promise.race([requests.paused, stopped]);
            continue;
          }
          laneYielded = false;
          pump();
          const work = [...active, ...waiting.values()];
          // Work held back by the request limit waits for any request to answer,
          // unless the queue intentionally yielded (e.g. active Apply wave).
          if (pending.size && !transportYielded && !laneYielded)
            work.push(...requests.sent);
          if (signal.aborted || !work.length) break;
          await Promise.race([...work, stopped]);
        }
      } finally {
        drainers--;
      }
    },
  };
}
