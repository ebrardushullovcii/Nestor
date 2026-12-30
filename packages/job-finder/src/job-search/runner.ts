import { AsyncLocalStorage } from "node:async_hooks";
import { setMaxListeners } from "node:events";
import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  isAiProviderAccessMessage,
  withModelProviderProgress,
  withModelUsageContext,
} from "@nestor/ai-providers";
import { traceEvent } from "@nestor/core/run-trace";
import { APP_AI_ACCESS } from "../shared/ai-access-watch";
import {
  createJobSitesStore,
  createSearchSourcesStore,
  createSourceAccessStore,
} from "@nestor/db/job-store";
import { createHostQueue } from "@nestor/browser-runtime";
import { setImmediate as yieldTurn } from "node:timers/promises";
import {
  isRunnableJobDiscoveryTarget,
  jobSiteTarget,
  JobSearchSettingsSchema,
  JobDiscoveryTargetSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type JobDiscoveryTarget,
  type JobSearchRecord,
  type JobSearchStatus,
  type JobSearchSettingsInput,
  type SourceInventory,
} from "@nestor/contracts";
import { abortable, concurrency, errorMessage } from "./async";
import {
  createFitQueue,
  createFitRequests,
  createRecoveryFitLimit,
} from "./fit-queue";
import {
  createFitApplyCoordinator,
  getAiProviderRateLimit,
} from "./fit-apply-coordinator";
import { fitContextFingerprints } from "./fit-input";
import { createSearchPipeline } from "./pipeline";
import { lookupKnownPostingsInStore } from "./known-postings";
import {
  settledState,
  sourceSettings,
  sourceWork,
  type SourceWork,
} from "./source-work";
import { markStoppedSearchSources } from "./stop-persisted-search";
import type {
  JobSearchContext,
  JobSearchRunner,
  JobSearchRunnerDeps,
} from "./types";
import type {
  FitQueue,
  PendingRateLimitContinuation,
  ActiveSearch,
} from "./search-run-state";

/** How long site progress gathers before it commits in one write. */
const SOURCE_WRITE_GATHER_MS = 200;
const PROFILE_FIT_QUIET_MS = 10_000;
const FIT_RETRY_INITIAL_MS = 5_000;
const FIT_RETRY_MAX_MS = 5 * 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export function createJobSearchRunner(
  deps: JobSearchRunnerDeps,
): JobSearchRunner {
  const siteRows = createJobSitesStore(deps.store),
    resultRows = createSearchSourcesStore(deps.store),
    access = createSourceAccessStore(deps.store);
  let search = deps.store.searches.latest();
  let active: ActiveSearch | null = null;
  let recovery: {
    controller: AbortController;
    result: Promise<number>;
    revision: string;
    selected: Set<number> | null;
  } | null = null;
  let revision = 0,
    siteDirty = false;
  let continuation: {
    timer: ReturnType<typeof setTimeout>;
    delay: number;
    selected: Set<number> | null;
  } | null = null;
  let deferredSelection: Set<number> | null = null;
  let refusedSelection: Set<number> | null = null;
  let fitRetryDelay = FIT_RETRY_INITIAL_MS;
  let rateLimitContinuation: ReturnType<typeof setTimeout> | null = null;
  let recoveryQueue: FitQueue | null = null;
  let recoveryBackgroundIds: Set<number> | null = null;
  let recoveryRefreshRequested = false;
  let recoveryPassScored = 0;
  let recoveryError: string | null = null;
  let fitRequestRejected = false;
  const providerWaits = new Set<object>();
  let visibleIds: readonly number[] = [];
  let lastRemoteCountsAsAnyLocation = deps.readRemoteCountsAsAnyLocation?.();
  const clearRateLimitContinuationTimer = () => {
    if (rateLimitContinuation) clearTimeout(rateLimitContinuation);
    rateLimitContinuation = null;
  };
  const syncFitContextForView = (context: JobSearchContext) => {
    const { fingerprint, scoringFingerprint, legacyContext } =
      fitContextFingerprints(context);
    const changed = deps.store.syncFitContext(
      fingerprint,
      scoringFingerprint,
      legacyContext,
    );
    if (visibleIds.length) deps.store.requestDeferredFits(visibleIds);
    return changed;
  };
  const enqueueSavedFits = (
    fits: FitQueue,
    contextChanged = false,
    excludeBackground = false,
  ) => {
    const background = excludeBackground
      ? new Set(deps.store.backgroundFitJobIds(Number.MAX_SAFE_INTEGER))
      : null;
    const ids = background?.size
      ? deps.store
          .unscoredJobIds(Number.MAX_SAFE_INTEGER)
          .filter((id) => !background.has(id))
      : deps.store.unscoredJobIds(Number.MAX_SAFE_INTEGER);
    fits.refresh(ids, visibleIds, contextChanged);
  };
  // Only quitting cancels a fit request already sent; Stop and a new search
  // end what each queue takes next.
  const fitLifetime = new AbortController();
  setMaxListeners(0, fitLifetime.signal);
  const sentFits = createFitRequests(fitLifetime.signal);
  const readFitContext = async (signal: AbortSignal) => {
    for (;;) {
      signal.throwIfAborted();
      const revision = deps.store.fitRevision();
      const context = await abortable(deps.readContext(), signal);
      if (revision !== deps.store.fitRevision()) continue;
      return {
        ...context,
        remoteCountsAsAnyLocation:
          deps.readRemoteCountsAsAnyLocation?.() ??
          context.remoteCountsAsAnyLocation ??
          true,
      };
    }
  };
  const clearFitContinuation = () => {
    if (continuation) clearTimeout(continuation.timer);
    continuation = null;
  };
  const armFit = (
    delay: number,
    work: () => Promise<number>,
    selected: Set<number> | null = null,
  ) => {
    clearFitContinuation();
    const timer = setTimeout(() => {
      continuation = null;
      void work().catch(() => undefined);
    }, delay);
    timer.unref();
    continuation = { timer, delay, selected };
  };
  const fitAccessBlocked = () => {
    if (aiAccess.status() === "blocked") fitRefused = true;
    return fitRefused;
  };
  const deferralWaiters = new Set<() => void>();
  const wakeDeferralWaiters = () => {
    for (const wake of [...deferralWaiters]) wake();
  };
  const applyCoordinator = createFitApplyCoordinator({
    store: deps.store,
    lifetimeSignal: fitLifetime.signal,
    ...(deps.isApplyActive ? { isApplyActive: deps.isApplyActive } : {}),
    ...(deps.onApplyActivityChange
      ? { onApplyActivityChange: deps.onApplyActivityChange }
      : {}),
    canResume: () =>
      !recovery && !active && !fitRequestRejected && !fitAccessBlocked(),
    onDeferred: () => {
      deferredSelection = recovery
        ? recovery.selected
        : (continuation?.selected ?? null);
      clearFitContinuation();
      notify(true);
    },
    onResume: (delayMs) => {
      wakeDeferralWaiters();
      scheduleFit(delayMs, false, deferredSelection);
    },
  });
  const scheduleFit = (
    delay = 300,
    failedWithoutProgress = false,
    selected: Set<number> | null = null,
  ) => {
    if (fitLifetime.signal.aborted || fitRequestRejected || fitAccessBlocked())
      return;
    if (!active && applyCoordinator.isApplyActive()) {
      applyCoordinator.defer();
      deferredSelection = selected;
      return;
    }
    // Overlapping drains can finish the same live queue. Count its wait once.
    if (failedWithoutProgress && continuation) return;
    const wait = Math.max(
      failedWithoutProgress ? fitRetryDelay : delay,
      applyCoordinator.remainingRateLimitDelayMs(),
    );
    if (failedWithoutProgress)
      fitRetryDelay = Math.min(2 * wait, FIT_RETRY_MAX_MS);
    armFit(
      wait,
      () => runner.scoreUnscored(false, selected ? [...selected] : undefined),
      selected,
    );
  };
  const resetFitBackoff = () => {
    fitRetryDelay = FIT_RETRY_INITIAL_MS;
    if (continuation && continuation.delay > FIT_RETRY_INITIAL_MS)
      scheduleFit(FIT_RETRY_INITIAL_MS, false, continuation.selected);
  };
  let profileFitTimer: ReturnType<typeof setTimeout> | null = null;
  let releaseFitPause: (() => void) | null = null;
  const clearProfileFitRefresh = () => {
    if (profileFitTimer) clearTimeout(profileFitTimer);
    profileFitTimer = null;
    sentFits.paused = null;
    releaseFitPause?.();
    releaseFitPause = null;
  };
  const refreshProfileFits = async (timer: ReturnType<typeof setTimeout>) => {
    let refreshed = false;
    try {
      const context = await readFitContext(fitLifetime.signal);
      if (profileFitTimer !== timer) return;
      const contextChanged = syncFitContextForView(context);
      refreshed = true;
      if (contextChanged) notify();
      const fits = active?.fits ?? recoveryQueue;
      if (fits) {
        enqueueSavedFits(fits, contextChanged, fits === active?.fits);
      }
    } catch {
      if (profileFitTimer === timer) {
        recoveryError =
          "Fit scoring did not finish. Your progress is kept; retry fit to continue.";
        notify();
      }
    } finally {
      if (profileFitTimer === timer) {
        clearProfileFitRefresh();
        const fits = active?.fits ?? recoveryQueue;
        if (fits) fits.resume();
        else if (refreshed && !recovery && !active)
          void runner.scoreUnscored().catch(() => undefined);
      }
    }
  };
  const scheduleProfileFit = () => {
    if (fitLifetime.signal.aborted) return;
    if (profileFitTimer) clearTimeout(profileFitTimer);
    sentFits.paused ??= new Promise<void>((resolve) => {
      releaseFitPause = resolve;
    });
    const timer = setTimeout(
      () => void refreshProfileFits(timer),
      PROFILE_FIT_QUIET_MS,
    );
    profileFitTimer = timer;
    timer.unref();
  };
  // Fit the AI account refused: the unscored jobs stay saved and are scored
  // once calls go through again, at the queue's normal pace. A search saved
  // with that refusal (before a restart) waits the same way.
  let fitRefused = isAiProviderAccessMessage(search?.error);
  const noteFitFailure = (error: unknown): string | null => {
    const access = getAiProviderAccessFailure(error);
    if (!access) return null;
    refusedSelection = recovery?.selected ?? null;
    clearFitContinuation();
    fitRefused = true;
    return access.message;
  };
  const retryRefusedFit = (): boolean => {
    if (!fitRefused || fitLifetime.signal.aborted || fitRequestRejected)
      return false;
    if (!deps.store.unscoredJobIds(1).length) {
      fitRefused = false;
      return false;
    }
    // This is the account's designated recheck. It must reach the provider
    // while blocked so a real answer can release the waiting work.
    const selected = refusedSelection;
    armFit(
      300,
      () =>
        runner.scoreUnscored(
          "accessRecheck",
          selected ? [...selected] : undefined,
        ),
      selected,
    );
    return true;
  };
  const aiAccess = deps.aiAccess ?? APP_AI_ACCESS;
  /**
   * The AI account refused a call of the running search: it stops taking
   * new work at once, as Quit does. The record stays running and every
   * unfinished site keeps its queued listings, so nothing reads as done or
   * failed for the refusal.
   */
  type Parked = {
    owner: "person" | "nestor";
    requestRejected?: true;
    message: string;
    providerMessage: string | null;
  };
  let parked: Parked | null = null;
  const park = (block: Parked) => {
    if (continuation || recovery) {
      if (!block.requestRejected) {
        fitRefused = true;
        refusedSelection = recovery
          ? recovery.selected
          : (continuation?.selected ?? null);
      }
      clearFitContinuation();
      recoveryError = block.message;
      recovery?.controller.abort();
      notify();
    }
    const run = active;
    if (!run || run.controller.signal.aborted || run.suspended) return;
    fitRefused = true;
    parked = {
      owner: block.owner,
      message: block.message,
      providerMessage: block.providerMessage,
      ...(block.requestRejected ? { requestRejected: true } : {}),
    };
    run.flush?.();
    if (block.requestRejected && run.record) {
      run.record =
        deps.store.searches.setRunningError(run.record.id, block.message) ??
        run.record;
      search = run.record;
    }
    run.suspended = true;
    run.controller.abort();
    run.setReady(null);
    active = null;
    notify(true);
  };
  const parkRejectedRequest = () => {
    fitRequestRejected = true;
    park({
      owner: "nestor",
      requestRejected: true,
      message: NESTOR_REQUEST_REJECTED_MESSAGE,
      providerMessage: null,
    });
  };
  /** Continues a parked search from its saved queue, as a restart does. */
  const resumeParked = (): Promise<JobSearchRecord> | null => {
    if (fitLifetime.signal.aborted || !parked) return null;
    parked = null;
    notify(true);
    const record = search;
    if (active || record?.state !== "running") return null;
    // The continued search scores its unscored jobs itself.
    fitRefused = false;
    return begin(record.settings, undefined, record);
  };
  const retryRefused = (): boolean => {
    if (fitLifetime.signal.aborted || fitRequestRejected) return false;
    if (parked) {
      void resumeParked()?.catch(() => undefined);
      return true;
    }
    return retryRefusedFit();
  };
  const offAiRefused = aiAccess.onRefused(park);
  const offAiChange = aiAccess.onChange((status) => {
    if (fitLifetime.signal.aborted) return;
    if (status === "available") {
      retryRefused();
      if (
        !active &&
        (search?.state === "failed" || search?.state === "done") &&
        isAiProviderAccessMessage(search.error)
      )
        scheduleRateLimitContinuation();
    }
  });
  const offAiRecheck = aiAccess.onRecheck(retryRefused, ["discovery", "fit"]);
  // A refusal saved before this start is tried again now, unless the
  // account is known to refuse still.
  if (fitRefused && aiAccess.status() !== "blocked") retryRefusedFit();
  /** The person said go: a parked search continues, and its calls go through now. */
  const resumeForPerson = (): Promise<JobSearchRecord> | null => {
    resetFitBackoff();
    if (aiAccess.status() === "blocked") aiAccess.letCallsThrough();
    fitRequestRejected = false;
    return resumeParked();
  };
  const offStoreChange = deps.store.onChange((change) => {
    if (fitLifetime.signal.aborted) return;
    if (change.cause === "application") {
      if (applyCoordinator.deferred && !applyCoordinator.isApplyActive())
        applyCoordinator.tryResume();
      else if (applyCoordinator.isApplyActive())
        applyCoordinator.noteApplyBusy();
      wakeDeferralWaiters();
      return;
    }
    if (change.cause === "profile") {
      scheduleProfileFit();
      return;
    }
    if (change.cause === "settings") {
      active?.wakeBrowserPool?.();
      deps.engine.wakeBrowserQueue?.();
      const nextRemote = deps.readRemoteCountsAsAnyLocation?.();
      const remoteChanged =
        deps.readRemoteCountsAsAnyLocation === undefined ||
        nextRemote !== lastRemoteCountsAsAnyLocation;
      lastRemoteCountsAsAnyLocation = nextRemote;
      if (remoteChanged) {
        scheduleProfileFit();
      }
      return;
    }
    if (change.cause === "application_fit" && visibleIds.length) {
      deps.store.requestDeferredFits(visibleIds);
    }
    // Employer-page location or active-feed absence evidence marks rows stale
    // and emits a fit change. Completed scores also emit fit changes, but their
    // fitStale flag is already cleared so they never trigger another pass.
    const fitFactsChanged =
      change.cause === "fit" &&
      Boolean(change.ids?.length) &&
      change.ids!.some((id) => {
        const row = deps.store.getJobForFit(id);
        return Boolean(
          row &&
          row.fitStale &&
          (row.facts.employerPageLocation ||
            row.facts.activeFeedEvidence?.absentFromLatestCompleteRead),
        );
      });
    if (
      change.cause === "saved_answers" ||
      change.cause === "application_fit" ||
      fitFactsChanged
    ) {
      if (
        change.cause === "application_fit" &&
        !deps.store.unscoredJobIds(1).length
      ) {
        return;
      }
      if (!active && applyCoordinator.isApplyActive()) {
        applyCoordinator.defer({
          needsContextSync: change.cause === "saved_answers",
        });
        return;
      }
      if (recovery) {
        const pending = recovery;
        const continueFit = () => {
          if (!pending.controller.signal.aborted) scheduleFit();
        };
        void pending.result.then(continueFit, continueFit);
      } else scheduleFit();
    }
    if (
      change.cause === "move" ||
      change.cause === "undo" ||
      change.cause === "stage" ||
      change.cause === "found" ||
      change.cause === "fit"
    ) {
      notify();
    }
  });
  const listeners = new Set<(status: JobSearchStatus) => void>();
  let notification: ReturnType<typeof setTimeout> | null = null;
  const status = (): JobSearchStatus => {
    const compact = search
      ? resultRows.compact(search.id)
      : { sources: [], progress: null };
    const fits = deps.store.fitCounts();
    const deferred = deps.store.deferredFitCount();
    const fitRunning = Boolean(
      (active && !active.controller.signal.aborted) ||
      (recovery && !recovery.controller.signal.aborted),
    );
    const waitingOnApply = Boolean(
      !active && !recovery && applyCoordinator.deferred && fits.checking > 0,
    );
    const recoveryProgress = recoveryQueue
      ? {
          fitActive: recoveryQueue.activeCount,
          fitQueued: recoveryQueue.pendingCount,
        }
      : {};
    const baseProgress =
      compact.progress ??
      (fitRunning || providerWaits.size > 0
        ? {
            httpQueued: 0,
            httpActive: 0,
            browserQueued: 0,
            browserActive: 0,
            processing: 0,
            fitQueued: 0,
            fitActive: 0,
            needsYou: 0,
            failed: 0,
            partial: 0,
          }
        : null);
    return {
      fitRunning,
      fitError:
        fits.checking > 0 ? (recoveryError ?? search?.error ?? null) : null,
      fitChecking: fits.checking,
      fitRechecking: fits.rechecking,
      ...(deferred > 0 ? { fitDeferred: deferred } : {}),
      ...(waitingOnApply ? { fitWaitingOnApply: true } : {}),
      ...(recovery &&
      !recovery.controller.signal.aborted &&
      recoveryPassScored > 0
        ? { fitPassScored: recoveryPassScored }
        : {}),
      search: search ? structuredClone(search) : null,
      parked: parked ? { ...parked } : null,
      ...compact,
      progress: baseProgress
        ? {
            ...baseProgress,
            ...recoveryProgress,
            ...active?.queueProgress?.(),
            providerWaiting: providerWaits.size > 0,
          }
        : null,
      sourceRevision: revision,
    };
  };
  const emit = () => {
    notification = null;
    if (siteDirty) {
      siteDirty = false;
      deps.store.notify({
        cause: "sites",
        stages: [],
        ids: [],
        searchId: search?.id ?? null,
      });
    }
    if (!listeners.size) return;
    const value = status();
    for (const listener of listeners) {
      try {
        listener(structuredClone(value));
      } catch {
        /* A view cannot stop a search. */
      }
    }
  };
  const notify = (now = false) => {
    wakeDeferralWaiters();
    if (now) {
      if (notification) clearTimeout(notification);
      emit();
      return;
    }
    if (notification) return;
    notification = setTimeout(emit, 250);
    notification.unref();
  };
  const withProviderProgress = <T>(
    work: () => Promise<T>,
    onRequestRejected: () => void,
  ): Promise<T> => {
    const token = {};
    return withModelProviderProgress(
      (waiting) => {
        if (waiting) providerWaits.add(token);
        else providerWaits.delete(token);
        notify(true);
      },
      work,
      onRequestRejected,
    ).finally(() => {
      if (providerWaits.delete(token)) notify(true);
    });
  };
  const update = (
    run: ActiveSearch,
    increments: Parameters<typeof deps.store.searches.count>[1],
  ) => {
    if (
      run.controller.signal.aborted ||
      !run.record ||
      run.record.state !== "running"
    )
      return;
    run.record =
      deps.store.searches.count(run.record.id, increments) ?? run.record;
    search = run.record;
    notify();
  };
  const finish = (
    run: ActiveSearch,
    state: "done" | "stopped" | "failed",
    error: string | null = null,
  ) => {
    if (run.suspended || !run.record || run.record.state !== "running") return;
    run.record =
      deps.store.searches.finish(run.record.id, state, error) ?? run.record;
    search = run.record;
    if (active === run) active = null;
    run.controller.abort();
    notify(true);
    // A finished search's cached database pages are not needed by anything
    // on screen; give them back.
    deps.store.releaseMemory();
  };

  const execute = async (
    run: ActiveSearch,
    context: JobSearchContext,
    targets: JobDiscoveryTarget[],
    forced: {
      ids: ReadonlySet<string>;
      full: boolean;
      freshStart?: boolean;
      fullIds?: ReadonlySet<string>;
      rateLimitContinuation?: {
        resumedAt: number;
        entries: readonly PendingRateLimitContinuation[];
      };
    },
  ) => {
    if (run.controller.signal.aborted) return;
    recoveryError = null;
    setMaxListeners(0, run.controller.signal);
    const signal = run.controller.signal,
      settings = run.record!.settings;
    const states = new Map<string, SourceWork>();
    const scheduledRateLimits = new Map<
      string,
      { pacingHost: string; retryAt: number; remainingCount: number }
    >();
    const resumedRateLimits = new Map(
      (forced.rateLimitContinuation?.entries ?? []).map((entry) => [
        entry.sourceId,
        {
          continuedFromSearchId: entry.searchId,
          host: entry.pacingHost,
          retryAt: entry.retryAt,
          resumedAt: forced.rateLimitContinuation!.resumedAt,
          initialRemainingCount: entry.urls.length,
        },
      ]),
    );
    const emitScheduledRateLimit = (sourceId: string) => {
      const scheduled = scheduledRateLimits.get(sourceId);
      if (!scheduled) return;
      scheduledRateLimits.delete(sourceId);
      traceEvent("search_rate_limit_continuation_scheduled", {
        kind: "site_http_429",
        searchId: run.record!.id,
        sourceId,
        host: scheduled.pacingHost,
        retryAt: scheduled.retryAt,
        retryAtIso: new Date(scheduled.retryAt).toISOString(),
        remainingCount: scheduled.remainingCount,
      });
    };
    const emitResumedRateLimit = (
      sourceId: string,
      state: SourceWork["row"]["state"],
    ) => {
      const resumed = resumedRateLimits.get(sourceId);
      if (!resumed) return;
      resumedRateLimits.delete(sourceId);
      const remainingCount = resultRows.cardUrls(
        run.record!.id,
        sourceId,
      ).length;
      const settledCount = Math.max(
        0,
        resumed.initialRemainingCount - remainingCount,
      );
      traceEvent("search_rate_limit_continuation_resumed", {
        kind: "site_http_429",
        searchId: run.record!.id,
        continuedFromSearchId: resumed.continuedFromSearchId,
        sourceId,
        host: resumed.host,
        retryAt: resumed.retryAt,
        resumedAt: resumed.resumedAt,
        resumedAtIso: new Date(resumed.resumedAt).toISOString(),
        remainingCount,
        settledCount,
        state,
      });
    };
    const http = createHostQueue({
      limit: concurrency(deps.concurrency?.sources, 12),
      perHost: concurrency(deps.concurrency?.perHost, 2),
    });
    const readBrowserLimit = () =>
      concurrency(deps.concurrency?.browser ?? deps.browserPages?.(), 2);
    // Keep collect and read lanes separate for ordering (so streamed detail
    // reads never queue behind a long collection backlog), while strictly
    // enforcing the person's shared searchPages cap across both lanes together.
    const browserPool = (() => {
      type Entry = {
        start(): void;
        signal: AbortSignal;
        reject(reason: Error): void;
        detach(): void;
      };
      type HostBucket = { active: number; entries: Entry[] };
      const lanes = {
        read: { hosts: new Map<string, HostBucket>(), turn: 0 },
        collect: { hosts: new Map<string, HostBucket>(), turn: 0 },
      };
      let totalActive = 0;
      const idleWaiters: (() => void)[] = [];
      const countQueued = () => {
        let total = 0;
        for (const lane of [lanes.read, lanes.collect])
          for (const bucket of lane.hosts.values())
            total += bucket.entries.length;
        return total;
      };
      const pumpLane = (lane: {
        hosts: Map<string, HostBucket>;
        turn: number;
      }) => {
        const browserLimit = readBrowserLimit();
        const keys = [...lane.hosts.keys()];
        for (
          let checked = 0;
          totalActive < browserLimit && checked < keys.length;
          checked++
        ) {
          const key = keys[(lane.turn + checked) % keys.length]!;
          const bucket = lane.hosts.get(key)!;
          while (
            bucket.entries.length &&
            bucket.active < 1 &&
            totalActive < browserLimit
          ) {
            const entry = bucket.entries.shift()!;
            if (entry.signal.aborted) {
              entry.detach();
              entry.reject(new Error("Cancelled"));
              continue;
            }
            bucket.active++;
            totalActive++;
            entry.start();
          }
        }
        lane.turn = keys.length ? (lane.turn + 1) % keys.length : 0;
      };
      const pump = () => {
        pumpLane(lanes.read);
        pumpLane(lanes.collect);
        if (totalActive === 0 && countQueued() === 0) {
          for (const resolve of idleWaiters.splice(0)) resolve();
        }
      };
      return {
        get active() {
          return totalActive;
        },
        get queued() {
          return countQueued();
        },
        wake() {
          pump();
        },
        idle() {
          return totalActive === 0 && countQueued() === 0
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                idleWaiters.push(resolve);
              });
        },
        run<T>(
          kind: "collect" | "read",
          host: string,
          entrySignal: AbortSignal,
          work: () => Promise<T>,
        ): Promise<T> {
          entrySignal.throwIfAborted();
          const lane = lanes[kind];
          let bucket = lane.hosts.get(host);
          if (!bucket) {
            bucket = { active: 0, entries: [] };
            lane.hosts.set(host, bucket);
          }
          const group = bucket;
          const browserLimit = readBrowserLimit();
          if (totalActive >= browserLimit || group.active >= 1) {
            traceEvent("host_queue_wait", {
              kind: "queued",
              totalLimit: browserLimit,
              perHostLimit: 1,
              active: totalActive,
              hostActive: group.active,
            });
          }
          const runInCallerContext = AsyncLocalStorage.snapshot();
          return new Promise<T>((resolve, reject) => {
            let started = false;
            let settled = false;
            const finish = () => {
              if (settled) return false;
              settled = true;
              entrySignal.removeEventListener("abort", cancel);
              if (started) {
                totalActive--;
                group.active--;
              } else {
                const idx = group.entries.indexOf(entry);
                if (idx >= 0) group.entries.splice(idx, 1);
              }
              pump();
              return true;
            };
            const cancel = () => {
              if (finish())
                reject(
                  entrySignal.reason instanceof Error
                    ? entrySignal.reason
                    : new Error("Cancelled"),
                );
            };
            const entry: Entry = {
              signal: entrySignal,
              reject,
              detach: () => entrySignal.removeEventListener("abort", cancel),
              start: () => {
                started = true;
                runInCallerContext(() => {
                  void Promise.resolve()
                    .then(() => {
                      entrySignal.throwIfAborted();
                      return work();
                    })
                    .then(
                      (value) => {
                        if (finish()) resolve(value);
                      },
                      (error: unknown) => {
                        if (finish())
                          reject(
                            error instanceof Error
                              ? error
                              : new Error(String(error)),
                          );
                      },
                    );
                });
              },
            };
            entrySignal.addEventListener("abort", cancel, { once: true });
            group.entries.push(entry);
            pump();
          });
        },
      };
    })();
    let fitError: string | null = null;
    let providerAccessError: string | null = null;
    const fits = createFitQueue(
      deps,
      context,
      signal,
      concurrency(deps.concurrency?.fit ?? deps.fitRequests?.(), 6),
      (n) => {
        if (n > 0) resetFitBackoff();
        update(run, { scored: n });
      },
      (error) => {
        if (getRejectedModelRequest(error)) {
          parkRejectedRequest();
          return;
        }
        fitError = noteFitFailure(error) ?? errorMessage(error);
      },
      settings,
      () => notify(),
      sentFits,
    );
    if (visibleIds.length) fits.prioritize(visibleIds);
    run.fits = fits;
    run.wakeBrowserPool = () => browserPool.wake();
    run.queueProgress = () => ({
      httpActive: http.active,
      httpQueued: http.queued,
      browserActive: browserPool.active,
      browserQueued: browserPool.queued,
      fitActive: fits.activeCount,
      fitQueued: fits.pendingCount,
    });
    const current = (source: SourceWork) =>
      !signal.aborted && states.get(source.target.id) === source;
    // Each site's progress used to commit on its own, several times per
    // site; a 900-site search kept main busy enough to hold screens back.
    // Changes now gather for a moment and commit together.
    const dirty = new Set<SourceWork>();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      const rows = [...dirty].filter(current);
      dirty.clear();
      if (rows.length === 0) return;
      deps.store.transaction(() => {
        for (const source of rows) resultRows.put(run.record!.id, source.row);
      });
      revision++;
      notify();
    };
    const write = (source: SourceWork) => {
      if (!current(source)) return;
      dirty.add(source);
      flushTimer ??= setTimeout(flush, SOURCE_WRITE_GATHER_MS);
    };
    run.flush = flush;
    const markDone = (source: SourceWork) => {
      if (
        !current(source) ||
        source.counted ||
        !source.collected ||
        pipeline.hasPendingDirectories(source) ||
        source.processed < source.row.cards
      )
        return;
      source.counted = true;
      // Only outcomes that actually received live data from the site count as
      // live network progress. Carried-over cards from a previous run can hit
      // local SQLite URL dedup (`seen`) or offline screening (`related` /
      // `unrelated`) before every network read fails; when collection itself
      // also failed (`source.failure`), zero bytes were read from the site.
      const hasLiveNetworkRead =
        (source.row.fullReads ?? 0) > 0 ||
        (source.row.partialReads ?? 0) > 0 ||
        (source.row.outsideWindow ?? 0) > 0 ||
        source.row.found > 0 ||
        source.row.added > 0 ||
        (source.row.merged ?? 0) > 0 ||
        source.row.hidden > 0;
      const hasAnyReadProgress =
        hasLiveNetworkRead ||
        (!source.failure &&
          (source.row.seen > 0 ||
            source.row.unrelated > 0 ||
            source.row.related > source.row.failedReads));
      if (!settledState(source.row.state)) {
        source.row.state =
          source.row.failedReads && !hasAnyReadProgress
            ? "failed"
            : source.row.failedReads || source.row.partialReads
              ? "partial"
              : "done";
      } else if (
        source.row.state === "partial" &&
        !hasLiveNetworkRead &&
        (Boolean(source.failure) ||
          (!hasAnyReadProgress && source.row.failedReads > 0))
      ) {
        // Restored/queued cards whose collection and detail reads ALL failed
        // (even if local SQLite dedup marked some cached URLs `seen`) are a
        // failed site, matching job_sites.health = "failed" and keeping
        // Activity, Find jobs, and Profile › Job sites in exact agreement.
        source.row.state = "failed";
      }
      // Inventory alone is not proof of access or health: both collection and
      // detail reads must settle cleanly ("done") before marking the site healthy.
      const shouldCompleteAccess = source.row.state === "done";
      source.row.phase = null;
      const outsideWindow = source.row.outsideWindow ?? 0;
      const windowLabel =
        settings.postedWithin === "week"
          ? "7-day"
          : settings.postedWithin === "month"
            ? "30-day"
            : "date";
      const persistedCounts =
        source.row.added ||
        source.row.hidden ||
        source.row.found ||
        source.row.merged
          ? ` Persisted: ${source.row.found} read; ${source.row.added} added` +
            (source.row.hidden ? `; ${source.row.hidden} hidden` : "") +
            (source.row.merged
              ? `; ${source.row.merged} already saved/merged`
              : "") +
            "."
          : "";
      source.row.message =
        `${source.row.cards} listings; ${source.row.related} related; ${source.row.unrelated} unrelated; ${source.row.seen} already seen` +
        (outsideWindow
          ? `; ${outsideWindow} older than your ${windowLabel} filter`
          : "") +
        "." +
        persistedCounts +
        (source.removed
          ? ` ${source.removed} removed by the site (HTTP 404 or 410), recorded closed without a read.`
          : "") +
        (source.row.failedReads
          ? ` ${source.row.failedReads} listing${source.row.failedReads === 1 ? "" : "s"} could not be read.`
          : "") +
        (source.row.partialReads
          ? ` ${source.row.partialReads} ${source.row.partialReads === 1 ? "listing was" : "listings were"} read in part.`
          : "") +
        (source.notes.length
          ? ` Collector note: ${source.notes.join(" ")}`
          : "") +
        (source.readFailures.length
          ? ` ${source.readFailures.join(" ")}`
          : "") +
        (source.earlierFailure && source.earlierFailure !== source.failure
          ? ` An earlier attempt failed: ${source.earlierFailure}`
          : "");
      // The settled row, queue acknowledgement and count commit together.
      // A crash cannot acknowledge work whose result was not saved.
      const accessResolved = deps.store.transaction(() => {
        const resolved = shouldCompleteAccess && source.completeAccess?.();
        if (
          (source.row.state === "partial" || source.row.state === "failed") &&
          !source.healthRecorded
        ) {
          const siteId = Number(source.target.id);
          const existingSignIn = siteRows.get(siteId)?.signInState;
          siteRows.record(
            siteId,
            {
              health: "failed",
              signInState:
                existingSignIn === "signed_in" ||
                existingSignIn === "not_required"
                  ? existingSignIn
                  : "unknown",
              lastSearchedAt: new Date().toISOString(),
              lane: source.row.lane ?? "browser",
            },
            false,
          );
          source.healthRecorded = true;
          siteDirty = true;
        }
        resultRows.put(run.record!.id, source.row);
        if (
          resultRows.settle(
            run.record!.id,
            source.target.id,
            source.failure,
            source.row.state !== "done",
          )
        )
          update(run, { sourcesDone: 1 });
        return resolved;
      });
      dirty.delete(source);
      revision++;
      delete source.completeAccess;
      source.finishCheck?.(
        accessResolved
          ? "resolved"
          : source.row.state === "needs_you"
            ? "sign_in"
            : "unconfirmed",
      );
      delete source.finishCheck;
      if (source.row.state === "done") pipeline.releaseCardEvidence(source);
      source.urls.clear();
      emitResumedRateLimit(source.target.id, source.row.state);
      emitScheduledRateLimit(source.target.id);
    };
    const needsAccess = (
      source: SourceWork,
      message: string,
      blockedBy?: SourceInventory["blockedBy"],
      parkedHandoff = false,
    ) => {
      if (!current(source)) return;
      const signInRequired = blockedBy === "sign_in";
      const securityCheck = blockedBy === "security_check";
      const verificationHandoff = securityCheck && parkedHandoff;
      const id = Number(source.target.id);
      if (signInRequired || verificationHandoff) {
        source.row.state = "needs_you";
        const taskId = access.request(
          id,
          message,
          verificationHandoff ? "captcha" : "sign_in",
        );
        deps.onSourceAccessRequested?.(
          id,
          taskId,
          signal,
          source.target.startingUrl,
        );
      } else {
        source.row.state = source.row.cards ? "partial" : "failed";
        source.failure = message;
        if (!source.notes.length) source.notes = [message];
      }
      source.row.message = message;
      siteRows.record(
        id,
        {
          health: signInRequired
            ? "needs_sign_in"
            : securityCheck
              ? "blocked"
              : "failed",
          signInState: signInRequired ? "required" : "unknown",
          lastSearchedAt: new Date().toISOString(),
          lane: source.row.lane ?? "browser",
        },
        false,
      );
      source.healthRecorded = true;
      siteDirty = true;
      write(source);
    };
    const failedSource = (source: SourceWork, message: string) => {
      if (!current(source)) return;
      source.row.state = "failed";
      source.row.message = message;
      source.notes = [
        message,
        ...source.notes.filter((note) => note !== message),
      ];
      siteRows.record(
        Number(source.target.id),
        {
          health: "failed",
          signInState: "unknown",
          lastSearchedAt: new Date().toISOString(),
          lane: source.row.lane ?? "browser",
        },
        false,
      );
      source.healthRecorded = true;
      siteDirty = true;
      write(source);
    };
    /**
     * An attempt on the site ended on an error. A resume tries it again; what
     * earlier attempts found stays, with this failure added.
     */
    const attemptFailed = (source: SourceWork, error: unknown) => {
      if (!current(source)) return;
      if (getRejectedModelRequest(error)) {
        parkRejectedRequest();
        return;
      }
      const accessMessage = noteFitFailure(error);
      if (accessMessage) providerAccessError ??= accessMessage;
      source.failure = accessMessage ?? errorMessage(error);
      if (source.row.cards) {
        source.row.state = "partial";
        const failed = `The last attempt to read this site failed: ${source.failure}`;
        source.notes = source.notesRead ? [...source.notes, failed] : [failed];
        write(source);
      } else
        failedSource(source, `This site could not be read: ${source.failure}`);
    };
    const browserTask = (
      source: SourceWork,
      work: (signal: AbortSignal) => Promise<void>,
      kind: "collect" | "read" = "collect",
    ) => {
      if (!current(source)) return;
      source.row.lane = "browser";
      if (
        !settledState(source.row.state) &&
        (kind === "collect" || source.collected)
      ) {
        source.row.phase = "browser";
        source.row.state = "waiting";
      }
      write(source);
      void browserPool
        .run(
          kind,
          new URL(source.target.startingUrl).hostname,
          signal,
          async () => {
            if (!current(source)) return;
            if (
              !settledState(source.row.state) &&
              (kind === "collect" || source.collected)
            ) {
              source.row.state = "searching";
              source.row.phase = "browser";
            }
            write(source);
            await abortable(work(signal), signal);
          },
        )
        .catch((error: unknown) => {
          if (!current(source)) return;
          attemptFailed(source, error);
          source.collected = true;
          markDone(source);
        });
    };
    const pipeline = createSearchPipeline({
      deps,
      context,
      settings,
      signal,
      fits,
      sources: states,
      searchId: run.record!.id,
      write,
      settled: markDone,
      count: (increments) => update(run, increments),
      needsAccess,
      browser: browserTask,
      onPersistentRateLimit: ({ source, url, pacingHost, retryAt }) => {
        const persisted = resultRows.scheduleRateLimitContinuation({
          searchId: run.record!.id,
          sourceId: source.target.id,
          pacingHost,
          retryAt,
          urls: [url],
        });
        if (persisted) scheduledRateLimits.set(source.target.id, persisted);
      },
    });
    const collect = async (
      source: SourceWork,
      lane: "http" | "browser",
      parentSignal: AbortSignal,
    ) => {
      const readSignal = parentSignal;
      const siteId = Number(source.target.id);
      let recordedHealth: {
        lane: string;
        signInState: string;
        provider: string | undefined;
      } | null = null;
      const recordHealthy = (
        signedIn: boolean,
        forceRecord = false,
        nextLane = lane,
        nextProvider?: string,
      ) => {
        const nextSignIn =
          lane === "browser" && signedIn ? "signed_in" : "not_required";
        if (
          !forceRecord &&
          !settledState(source.row.state) &&
          recordedHealth &&
          recordedHealth.lane === nextLane &&
          recordedHealth.signInState === nextSignIn &&
          recordedHealth.provider === nextProvider
        ) {
          return;
        }
        siteRows.record(
          siteId,
          {
            lastSearchedAt: new Date().toISOString(),
            health: "healthy",
            staleReason: null,
            lane: nextLane,
            signInState: nextSignIn,
            ...(nextProvider ? { provider: nextProvider } : {}),
          },
          false,
        );
        recordedHealth = {
          lane: nextLane,
          signInState: nextSignIn,
          provider: nextProvider,
        };
        siteDirty = true;
      };
      const recordAccess = (count: number) => {
        if (
          !count ||
          !current(source) ||
          source.row.state === "needs_you" ||
          source.row.state === "failed"
        )
          return;
        const pendingKind = access.pendingKind(siteId);
        const signedIn =
          pendingKind === "sign_in" ||
          (lane === "browser" &&
            siteRows.get(siteId)?.signInState === "signed_in");
        // Defer marking health healthy until both collection and detail reads
        // settle cleanly in markDone so partial or failed runs never show healthy.
        source.completeAccess ??= () => {
          const stillPendingKind = access.pendingKind(siteId);
          const stillPending = stillPendingKind !== null;
          const resolved = stillPending && access.complete(siteId);
          recordHealthy(
            signedIn || stillPendingKind === "sign_in",
            stillPending,
          );
          return resolved;
        };
      };
      const inventory = await abortable(
        deps.engine.collectSource({
          target: source.target,
          lane,
          context,
          settings: sourceSettings(settings, source),
          signal: readSignal,
          indexPages: source.indexPages,
          ...(source.pageLog ? { pageLog: source.pageLog } : {}),
          ...(source.navigation ? { navigation: source.navigation } : {}),
          knownUrls: (urls) => deps.store.findKnownUrls(urls),
          lookupKnownPostings: (queries) =>
            Promise.resolve(lookupKnownPostingsInStore(deps.store, queries)),
          seenUrls: (cards, key) =>
            deps.store.lookupSeenCards(cards, key).map((card) => card.url),
          collectedUrls: (urls) => urls.filter((url) => source.urls.has(url)),
          screeningProgress: () => ({
            screened: source.screened,
            related: source.row.related,
            unrelated: source.row.unrelated,
            seen: source.row.seen,
          }),
          onCards: async (cards) => {
            await pipeline.accept(source, cards);
            recordAccess(cards.length);
            readSignal.throwIfAborted();
          },
          message: (message) => {
            if (
              current(source) &&
              !source.counted &&
              !settledState(source.row.state)
            ) {
              source.row.message = message;
              write(source);
            }
          },
        }),
        readSignal,
      );
      readSignal.throwIfAborted();
      await pipeline.accept(source, inventory.cards);
      if (inventory.outsideWindowCount) {
        source.row.outsideWindow =
          (source.row.outsideWindow ?? 0) + inventory.outsideWindowCount;
        write(source);
      }
      recordAccess(
        inventory.cards.length + (inventory.outsideWindowCount ?? 0),
      );
      readSignal.throwIfAborted();
      source.accessBlocked = inventory.complete
        ? false
        : source.accessBlocked || Boolean(inventory.accessBlocked);
      // This is the current collection outcome, replacing the earlier HTTP
      // attempt when browser navigation recovered the source. An attempt
      // that read nothing does not erase what an earlier one found and said.
      const readNothing = !inventory.complete && !source.row.cards;
      const later = `${inventory.cutShort && source.row.cards ? "The last attempt to read this site failed" : "A later attempt did not finish"}: ${inventory.notes.join(" ")}`;
      if (!inventory.complete && !inventory.cards.length && source.notesRead)
        source.notes = [...source.notes, later];
      else if (
        !inventory.complete &&
        !inventory.cards.length &&
        source.row.cards
      )
        source.notes = [later];
      else {
        source.notes = inventory.notes;
        source.notesRead = !readNothing;
      }
      // Cut short by an error or outage, the source is tried again on resume.
      source.failure = inventory.cutShort
        ? inventory.notes.join(" ") ||
          "The collection stopped before it finished."
        : null;
      source.row.lane = inventory.lane ?? lane;
      if (lane === "http" && inventory.requiresBrowser) {
        browserTask(source, async (browserSignal) => {
          await collect(source, "browser", browserSignal);
        });
        return;
      }
      // Quick browser coverage can finish at familiar history without
      // repeating every open card. Only a fresh full list proves absence.
      const fresh =
        inventory.complete &&
        !inventory.needsYou &&
        !inventory.blockedBy &&
        (source.row.lane !== "browser" ||
          sourceSettings(settings, source).depth === "thorough") &&
        !inventory.resumed &&
        !inventory.stoppedAtBoundary &&
        !inventory.outsideWindowCount;
      await pipeline.finishCollection(
        source,
        fresh ? new Set(inventory.cards.map((card) => card.url)) : undefined,
        { listsOnlyActiveOpenings: inventory.listsOnlyActiveOpenings === true },
      );
      source.collected = true;
      if (inventory.needsYou || inventory.blockedBy)
        needsAccess(
          source,
          `${source.target.label}: ${inventory.notes.join(" ") || (inventory.blockedBy === "security_check" ? "A browser security check blocked the search." : "The site's sign-in or verification attempt still needs you on the open page.")}`,
          inventory.blockedBy,
          inventory.needsYou === true,
        );
      else if (!inventory.complete) {
        // Cards collected before a restart or by an earlier attempt count:
        // the site was read, not completely.
        if (source.row.cards) source.row.state = "partial";
        else
          failedSource(
            source,
            "No listings found; this site could not be read completely.",
          );
      } else if (
        source.row.state !== "needs_you" &&
        source.row.state !== "failed"
      ) {
        const hasVerifiedOutcome =
          source.row.cards > 0 ||
          (source.row.outsideWindow ?? 0) > 0 ||
          inventory.resumed === true ||
          inventory.emptyConfirmed === true;
        if (hasVerifiedOutcome) {
          // Detail reads can outlive collection. Keep only the site health fields
          // in this callback, so it doesn't pin the collector's entire inventory.
          const { lane: collectedLane, provider } = inventory;
          source.completeAccess = () => {
            const pendingKind = access.pendingKind(siteId);
            const pendingAccess = pendingKind !== null;
            const signedIn =
              pendingKind === "sign_in" ||
              (lane === "browser" &&
                (recordedHealth !== null
                  ? recordedHealth.signInState === "signed_in"
                  : siteRows.get(siteId)?.signInState === "signed_in"));
            const resolved = pendingAccess && access.complete(siteId);
            recordHealthy(signedIn, pendingAccess, collectedLane, provider);
            return resolved;
          };
        } else if (!source.healthRecorded) {
          // Zero collected listings without explicit empty confirmation or
          // prior/filtered postings is not proof of a healthy site. Keep the
          // search-source row in sync with job_sites.health = "failed" so
          // Activity, Find jobs, and Profile › Job sites report identical
          // failure counts.
          const existing = siteRows.get(siteId);
          if (
            existing?.health !== "needs_sign_in" &&
            existing?.health !== "blocked"
          ) {
            source.row.state = "failed";
            if (!source.row.message) {
              source.row.message =
                "No listings found; this site could not be verified.";
            }
            siteRows.record(
              siteId,
              {
                health: "failed",
                signInState:
                  existing?.signInState === "signed_in" ||
                  existing?.signInState === "not_required"
                    ? existing.signInState
                    : "unknown",
                lastSearchedAt: new Date().toISOString(),
                lane: source.row.lane ?? lane,
              },
              false,
            );
            source.healthRecorded = true;
            siteDirty = true;
          }
        }
      }
      write(source);
      markDone(source);
    };
    let enqueued = 0;
    const enqueue = (
      target: JobDiscoveryTarget,
      force: boolean,
      full = false,
      initial?: {
        freshStart: boolean;
        sitesById?: ReadonlyMap<
          number,
          { lane: string; validatedInstructionId: string | null }
        >;
      },
    ) => {
      if (signal.aborted) return;
      const before = states.get(target.id);
      if (before && !before.counted) return;
      enqueued++;
      const source = sourceWork(target, full);
      if (!initial?.freshStart) {
        const previous = resultRows.get(run.record!.id, target.id);
        source.earlierFailure = resultRows.failure(run.record!.id, target.id);
        // A restart loads only pending sites into memory. Retrying a site
        // settled before the restart still replaces its original attempt.
        if (!initial) {
          if (previous) {
            update(run, { sourcesDone: -1 });
            // Retry refreshes the entry page but keeps unfinished detail work.
            // Only an edited address invalidates the listings themselves.
            if (previous.url !== target.startingUrl)
              resultRows.clearProgress(run.record!.id, target.id);
            else if (!full)
              resultRows.clearCollection(run.record!.id, target.id);
          } else update(run, { sourcesTotal: 1 });
        }
        // Keep saved-result counts when restarting an interrupted source; URL
        // identity in the job store keeps already saved postings out of reads.
        if (previous) {
          source.row.found = previous.found;
          source.row.added = previous.added;
          source.row.merged = previous.merged ?? 0;
          source.row.hidden = previous.hidden;
        }
        resultRows.clearRateLimitContinuation(run.record!.id, target.id);
        resultRows.plan(run.record!.id, target, full);
      }
      states.set(target.id, source);
      pipeline.restore(source, !initial);
      const previousNavigation = source.navigation?.read(target.startingUrl);
      if (previousNavigation?.outcome?.notes.length) {
        source.notes = previousNavigation.outcome.notes;
        source.notesRead = previousNavigation.collected > 0;
      }
      write(source);
      const numericSiteId = Number(target.id);
      const finishCheck = deps.onSourceCheck?.(
        numericSiteId,
        target.startingUrl,
        signal,
      );
      if (finishCheck) source.finishCheck = finishCheck;
      const persistedSite = Number.isInteger(numericSiteId)
        ? initial?.sitesById
          ? (initial.sitesById.get(numericSiteId) ?? null)
          : siteRows.get(numericSiteId)
        : null;
      const validatedInstructionId =
        target.validatedInstructionId ??
        persistedSite?.validatedInstructionId ??
        null;
      const validatedArtifact = validatedInstructionId
        ? context.sourceInstructionArtifacts.find(
            (artifact) =>
              artifact.targetId === target.id &&
              artifact.id === validatedInstructionId &&
              artifact.status === "validated",
          )
        : undefined;
      const hasValidatedBrowserInstruction =
        Boolean(validatedArtifact) &&
        validatedArtifact?.intelligence.collection.preferredMethod !== "api" &&
        validatedArtifact?.intelligence.provider?.apiAvailability !==
          "available";
      const startInBrowser =
        Boolean(previousNavigation) ||
        persistedSite?.lane === "browser" ||
        (persistedSite?.lane !== "http" && hasValidatedBrowserInstruction);
      if (startInBrowser) {
        browserTask(source, (browserSignal) =>
          collect(source, "browser", browserSignal),
        );
        return;
      }
      void http
        .run(new URL(target.startingUrl).hostname, signal, async () => {
          if (!current(source)) return;
          source.row.state = "searching";
          source.row.phase = "http";
          source.row.lane = "http";
          write(source);
          try {
            await collect(source, "http", signal);
          } catch (error) {
            if (!current(source)) return;
            if (getRejectedModelRequest(error)) {
              parkRejectedRequest();
              return;
            }
            if (getAiProviderAccessFailure(error)) throw error;
            source.notes = [
              `HTTP reading did not finish: ${errorMessage(error)}`,
              ...source.notes,
            ];
            browserTask(source, async (browserSignal) => {
              await collect(source, "browser", browserSignal);
            });
          }
        })
        .catch((error: unknown) => {
          if (current(source)) {
            source.collected = true;
            attemptFailed(source, error);
            markDone(source);
          }
        });
    };
    try {
      // One transaction for the initial rows; no 900-site status array crosses IPC.
      deps.store.transaction(() => {
        const sitesById =
          targets.length > 1
            ? new Map(
                (
                  deps.store
                    .sql(
                      "SELECT id, lane, validated_instruction_id AS validatedInstructionId FROM job_sites",
                    )
                    .all() as {
                    id: number;
                    lane: string;
                    validatedInstructionId: string | null;
                  }[]
                ).map((row) => [row.id, row]),
              )
            : undefined;
        const initial = {
          freshStart: Boolean(forced.freshStart),
          ...(sitesById ? { sitesById } : {}),
        };
        for (const target of targets)
          enqueue(
            target,
            forced.ids.has(target.id),
            forced.fullIds?.has(target.id) ??
              (forced.full && forced.ids.has(target.id)),
            initial,
          );
        flush();
      });
      run.enqueue = (target, force, full) =>
        deps.store.transaction(() => enqueue(target, force, full));
      await pipeline.start();
      run.setReady(fits);
      if (!sentFits.paused) enqueueSavedFits(fits, false, true);
      for (;;) {
        // A retry can collect and queue new cards entirely during fits.drain().
        // Idle collectors alone don't mean those cards have been processed.
        const pass = enqueued;
        await abortable(Promise.all([http.idle(), browserPool.idle()]), signal);
        await pipeline.drain();
        if (http.active || browserPool.active) continue;
        await abortable(Promise.all([http.idle(), browserPool.idle()]), signal);
        await pipeline.drain();
        await fits.drain();
        if (pass === enqueued && !http.active && !browserPool.active) break;
      }
      signal.throwIfAborted();
      flush();
      for (const sourceId of [...resumedRateLimits.keys()]) {
        const state = states.get(sourceId)?.row.state ?? "partial";
        emitResumedRateLimit(sourceId, state);
      }
      for (const sourceId of [...scheduledRateLimits.keys()]) {
        emitScheduledRateLimit(sourceId);
      }
      const progress = resultRows.compact(run.record!.id).progress;
      const failed = progress?.failed ?? 0,
        needsYou = progress?.needsYou ?? 0;
      const unreadable = failed + needsYou;
      const nothingReadable =
        run.record!.sourcesTotal > 0 &&
        unreadable === run.record!.sourcesTotal &&
        run.record!.found === 0;
      const needsYouKinds = new Set<string>();
      if (needsYou > 0) {
        for (const source of states.values()) {
          if (source.row.state !== "needs_you") continue;
          const pendingKind = access.pendingKind(Number(source.target.id));
          if (pendingKind) needsYouKinds.add(pendingKind);
        }
      }
      const onlySignIn =
        needsYouKinds.size === 0 ||
        (needsYouKinds.size === 1 && needsYouKinds.has("sign_in"));
      const onlyCaptcha =
        needsYouKinds.size === 1 && needsYouKinds.has("captcha");
      const blockedSummary = needsYou
        ? onlySignIn
          ? `${needsYou} site${needsYou === 1 ? " needs" : "s need"} sign-in in Needs you. `
          : onlyCaptcha
            ? `${needsYou} site${needsYou === 1 ? " needs" : "s need"} verification in Needs you. `
            : `${needsYou} site${needsYou === 1 ? " needs" : "s need"} sign-in or verification in Needs you. `
        : "";
      const widespreadOutage =
        run.record!.sourcesTotal >= 10 &&
        failed / run.record!.sourcesTotal >= 0.8;
      const recovery = failed
        ? widespreadOutage
          ? "Check your internet connection, then search again."
          : "Check each site's results, fix the URL or try the board's main jobs URL, then search again."
        : onlySignIn
          ? "Open Needs you to sign in, then retry."
          : onlyCaptcha
            ? "Open Needs you to finish the security check, then retry."
            : "Open Needs you to finish each site step, then retry.";
      const providerError =
        providerAccessError ??
        (fitError && isAiProviderAccessMessage(fitError) ? fitError : null);
      // Fit also checks previously saved jobs. A refusal there cannot undo
      // completed site reads. Keep its reason for Retry fit and cold launch,
      // and keep provider retries paused until access recovers.
      finish(
        run,
        nothingReadable || providerAccessError !== null ? "failed" : "done",
        nothingReadable
          ? `${unreadable} site${unreadable === 1 ? "" : "s"} could not be read. ${blockedSummary}${recovery}`
          : (providerError ?? fitError),
      );
      if (
        !providerError &&
        (fits.needsAnotherPass ||
          (!nothingReadable &&
            !fitError &&
            deps.store.unscoredJobIds(1).length > 0))
      )
        scheduleFit(
          FIT_RETRY_INITIAL_MS,
          fits.hadUnansweredJobs && !fits.scored,
        );
      if (!nothingReadable && !providerError) scheduleRateLimitContinuation();
    } catch (error) {
      flush();
      const stopped = signal.aborted;
      if (!stopped && getRejectedModelRequest(error)) {
        parkRejectedRequest();
        return;
      }
      const accessMessage = stopped ? null : noteFitFailure(error);
      if (accessMessage) clearRateLimitContinuationTimer();
      finish(
        run,
        stopped ? "stopped" : "failed",
        stopped ? null : (accessMessage ?? errorMessage(error)),
      );
      run.setReady(null);
      if (!stopped && !accessMessage) scheduleRateLimitContinuation();
    }
  };

  /**
   * `forced` sites run alone, ahead of any pending sign-in; `full` reads them
   * whole. The record keeps `input` as the choices for the next search.
   */
  const begin = (
    input: JobSearchSettingsInput,
    forced?: {
      targets: JobDiscoveryTarget[];
      full?: boolean;
      continueFrom?: string;
      rateLimitContinuation?: {
        resumedAt: number;
        entries: readonly PendingRateLimitContinuation[];
      };
    },
    resume?: JobSearchRecord,
  ): Promise<JobSearchRecord> => {
    if (active)
      return active.record
        ? Promise.resolve(structuredClone(active.record))
        : active.starting!;
    const settings = JobSearchSettingsSchema.parse(input);
    applyCoordinator.clearDefer();
    recovery?.controller.abort();
    let setReady!: (fits: FitQueue | null) => void;
    const ready = new Promise<FitQueue | null>((resolve) => {
      setReady = resolve;
    });
    const run: ActiveSearch = {
      controller: new AbortController(),
      record: resume ?? null,
      fits: null,
      starting: null,
      ready,
      setReady,
    };
    active = run;
    run.starting = Promise.resolve()
      .then(async () => {
        const context = await readFitContext(run.controller.signal);
        run.controller.signal.throwIfAborted();
        // A search's note shapes the fit of the jobs it finds; it is not a
        // reason to judge every saved job again.
        if (!sentFits.paused) syncFitContextForView(context);
        deps.store.restoreAgeHidden(
          settings.postedWithin === "any"
            ? null
            : Date.now() -
                (settings.postedWithin === "week" ? 7 : 30) * 86_400_000,
        );
        await yieldTurn();
        run.controller.signal.throwIfAborted();
        const selected = new Set(
          ("all" in settings.sites
            ? settings.sites.except
            : settings.sites.ids
          ).map(String),
        );
        let targets = forced
          ? forced.targets.map((target) => ({ ...target, enabled: true }))
          : [
              ...new Map(
                context.sources
                  .filter(
                    (target) =>
                      isRunnableJobDiscoveryTarget(target) &&
                      ("all" in settings.sites
                        ? !selected.has(target.id)
                        : selected.has(target.id)),
                  )
                  .map((target) => [target.id, target]),
              ).values(),
            ];
        let fullIds: Set<string> | undefined;
        deps.store.transaction(() => {
          run.controller.signal.throwIfAborted();
          run.record =
            resume?.error === NESTOR_REQUEST_REJECTED_MESSAGE
              ? (deps.store.searches.setRunningError(resume.id, null) ?? resume)
              : (resume ?? deps.store.searches.start(settings, targets.length));
          if (resume && !resultRows.planned(resume.id)) {
            // Upgrade an interrupted search written before durable queues.
            const rows = [];
            let after = 0;
            for (;;) {
              const page = resultRows.list({
                searchId: resume.id,
                text: "",
                state: null,
                after,
                limit: 100,
              });
              rows.push(...page.rows);
              if (page.nextCursor === null) break;
              after = page.nextCursor;
            }
            const currentTargets = new Map(
              context.sources.map((target) => [target.id, target]),
            );
            // Old forced retries kept the person's all-sites settings but ran
            // only the recorded source rows. Do not expand one into all sites.
            const byId = new Map(
              (rows.length ? [] : targets).map((target) => [target.id, target]),
            );
            for (const row of rows) {
              const existing = currentTargets.get(row.sourceId);
              const target = existing
                ? { ...existing, label: row.label, startingUrl: row.url }
                : JobDiscoveryTargetSchema.parse({
                    id: row.sourceId,
                    label: row.label,
                    startingUrl: row.url,
                    enabled: true,
                  });
              byId.set(row.sourceId, target);
            }
            let done = 0;
            for (const target of byId.values()) {
              resultRows.plan(resume.id, target, false);
              const row = rows.find((row) => row.sourceId === target.id);
              if (
                row &&
                row.phase === null &&
                row.state !== "waiting" &&
                row.state !== "searching"
              ) {
                resultRows.settle(
                  resume.id,
                  target.id,
                  null,
                  row.state !== "done",
                );
                done++;
              }
            }
            run.record = deps.store.searches.count(resume.id, {
              sourcesDone: done - resume.sourcesDone,
            });
          }
          if (resume) {
            // A site whose last attempt failed gets another real attempt.
            const retried = resultRows.retryFailed(resume.id);
            if (retried)
              run.record = deps.store.searches.count(resume.id, {
                sourcesDone: -retried,
              });
            const pending = resultRows.pending(resume.id);
            targets = pending.map((item) => item.target);
            fullIds = new Set(
              pending.filter((item) => item.full).map((item) => item.target.id),
            );
          } else {
            for (const target of targets) {
              resultRows.plan(run.record!.id, target, Boolean(forced?.full));
              if (forced?.rateLimitContinuation && forced.continueFrom)
                resultRows.copyProgress(
                  forced.continueFrom,
                  run.record!.id,
                  target.id,
                );
              else
                resultRows.carryProgress(run.record!.id, target, forced?.full);
            }
          }
          resultRows.pruneRetiredProgress(run.record!.id);
        });
        search = run.record;
        revision++;
        const started = structuredClone(run.record!);
        void yieldTurn()
          .then(() =>
            withProviderProgress(
              () =>
                withModelUsageContext({ searchId: run.record!.id }, () =>
                  execute(run, context, targets, {
                    ids: new Set(forced?.targets.map((target) => target.id)),
                    full: forced?.full ?? false,
                    freshStart: !resume,
                    ...(fullIds ? { fullIds } : {}),
                    ...(forced?.rateLimitContinuation
                      ? { rateLimitContinuation: forced.rateLimitContinuation }
                      : {}),
                  }),
                ),
              () => {
                if (active === run && !run.controller.signal.aborted)
                  parkRejectedRequest();
              },
            ),
          )
          .catch((error: unknown) => {
            finish(
              run,
              run.controller.signal.aborted ? "stopped" : "failed",
              errorMessage(error),
            );
            run.setReady(null);
          });
        notify(true);
        return started;
      })
      .catch((error: unknown) => {
        run.setReady(null);
        if (active === run) active = null;
        wakeDeferralWaiters();
        throw error;
      });
    return run.starting;
  };
  const continueRateLimitedSources = async () => {
    if (fitLifetime.signal.aborted || parked || fitRequestRejected) return;
    const pending = resultRows.pendingRateLimitContinuations();
    if (!pending.length) return;
    const now = Date.now();
    const due = pending.filter((entry) => entry.retryAt <= now);
    if (!due.length) {
      scheduleRateLimitContinuation();
      return;
    }
    if (active) return;
    const batchSearchId = due[0]!.searchId;
    const batch: PendingRateLimitContinuation[] = [];
    const targets: JobDiscoveryTarget[] = [];
    for (const entry of due) {
      if (entry.searchId !== batchSearchId) continue;
      const numericId = Number(entry.sourceId);
      const site = Number.isInteger(numericId) ? siteRows.get(numericId) : null;
      const target = Number.isInteger(numericId)
        ? site && jobSiteTarget(site)
        : entry.target;
      if (
        !target ||
        !isRunnableJobDiscoveryTarget(target) ||
        target.startingUrl !== entry.target.startingUrl
      ) {
        // Retire only the timer. Work belongs to the old address and may
        // still be resumed if the person restores or re-enables it.
        resultRows.clearRateLimitContinuation(entry.searchId, entry.sourceId);
        continue;
      }
      batch.push(entry);
      targets.push(target);
    }
    if (!targets.length) {
      scheduleRateLimitContinuation();
      return;
    }
    const originalSettings =
      deps.store.searches.get(batchSearchId)?.settings ??
      search?.settings ??
      {};
    await begin(originalSettings, {
      targets,
      full: true,
      continueFrom: batchSearchId,
      rateLimitContinuation: {
        resumedAt: now,
        entries: batch,
      },
    });
  };
  const scheduleRateLimitContinuation = () => {
    clearRateLimitContinuationTimer();
    if (fitLifetime.signal.aborted || parked || fitRequestRejected) return;
    const pending = resultRows.pendingRateLimitContinuations();
    if (!pending.length) return;
    const delay = Math.max(0, pending[0]!.retryAt - Date.now());
    rateLimitContinuation = setTimeout(
      () => {
        rateLimitContinuation = null;
        void continueRateLimitedSources().catch(() => undefined);
      },
      Math.min(delay, MAX_TIMEOUT_MS),
    );
    rateLimitContinuation.unref();
  };

  const runner = {
    start: async (input) => {
      deps.onExplicitStart?.();
      // Search again on a parked search continues it first.
      await resumeForPerson();
      return begin(input);
    },
    async retrySource(id) {
      deps.onExplicitStart?.();
      await resumeForPerson();
      const site = siteRows.get(id);
      if (!site) throw new Error("This source is no longer in your list.");
      const target = { ...jobSiteTarget(site), enabled: true };
      const run = active;
      if (run) {
        await run.starting;
        await run.ready;
        if (!run.controller.signal.aborted && run.enqueue && run.record) {
          run.enqueue(target, true);
          return structuredClone(run.record);
        }
      }
      return begin(
        { ...(search?.settings ?? {}), sites: { ids: [id] } },
        { targets: [target] },
      );
    },
    async keepReading(id) {
      deps.onExplicitStart?.();
      const resumed = await resumeForPerson();
      if (resumed && id === undefined) return resumed;
      const ids =
        id !== undefined
          ? [String(id)]
          : search
            ? resultRows.unfinishedIds(search.id)
            : [];
      const targets = ids.flatMap((sourceId) => {
        const site = siteRows.get(Number(sourceId));
        return site ? [{ ...jobSiteTarget(site), enabled: true }] : [];
      });
      if (targets.length === 0)
        throw new Error(
          id !== undefined
            ? "This site is no longer in your list."
            : "No site from the last search has more to read.",
        );
      const run = active;
      if (run) {
        await run.starting;
        await run.ready;
        if (!run.controller.signal.aborted && run.enqueue && run.record) {
          for (const target of targets) run.enqueue(target, true, true);
          run.flush?.();
          notify(true);
          return structuredClone(run.record);
        }
      }
      // A new run over just these sites, keeping the person's choices for
      // their next search as they were.
      return begin(search?.settings ?? {}, {
        targets,
        full: true,
        ...(search ? { continueFrom: search.id } : {}),
      });
    },
    stop() {
      // suspend() relinquishes the store. A later shutdown callback must
      // leave its persisted search available for the next process.
      if (fitLifetime.signal.aborted) return;
      clearFitContinuation();
      applyCoordinator.clearDefer();
      applyCoordinator.noteApplyBusy();
      clearRateLimitContinuationTimer();
      recovery?.controller.abort();
      clearProfileFitRefresh();
      const markStoppedSources = (searchId: string) => {
        markStoppedSearchSources(deps.store, resultRows, searchId);
        revision++;
      };
      if (!active) {
        if (parked || search?.state === "running") {
          // Stop on a parked or interrupted running search ends it as stopped,
          // preserving its saved results and durable queues.
          parked = null;
          fitRefused = false;
          if (search?.state === "running") {
            markStoppedSources(search.id);
            search =
              deps.store.searches.finish(search.id, "stopped", null) ?? search;
          }
          notify(true);
        }
        return;
      }
      const run = active;
      run.flush?.();
      if (run.record) {
        markStoppedSources(run.record.id);
      }
      run.controller.abort();
      run.setReady(null);
      if (run.record) {
        finish(run, "stopped");
      } else {
        if (active === run) active = null;
        notify(true);
      }
    },
    suspend() {
      fitLifetime.abort();
      offAiRefused();
      offAiChange();
      offAiRecheck();
      offStoreChange();
      if (notification) {
        clearTimeout(notification);
        notification = null;
      }
      listeners.clear();
      wakeDeferralWaiters();
      deferralWaiters.clear();
      clearFitContinuation();
      applyCoordinator.dispose();
      clearRateLimitContinuationTimer();
      recovery?.controller.abort();
      clearProfileFitRefresh();
      const run = active;
      if (!run) return;
      run.flush?.();
      run.suspended = true;
      run.controller.abort();
      run.setReady(null);
      active = null;
    },
    status,
    isActive: () =>
      Boolean(active && !active.controller.signal.aborted && !parked),
    onStatus(listener) {
      listeners.add(listener);
      notify();
      return () => {
        listeners.delete(listener);
      };
    },
    scheduleProfileFit,
    async refreshDailyFits(signal: AbortSignal): Promise<string> {
      // Join normal recovery without replacing viewport priorities or
      // resetting Retry-After. A joined pass may predate a saved-answer edit
      // whose invalidation has not yet reached SQLite.
      const isDeferredByOtherWork = () =>
        (applyCoordinator.deferred || Boolean(active)) &&
        deps.store.fitCounts().checking > 0;
      const waitForDeferralToClear = (): Promise<void> => {
        if (
          !isDeferredByOtherWork() ||
          fitRequestRejected ||
          Boolean(recoveryError) ||
          fitLifetime.signal.aborted ||
          fitRefused
        ) {
          return Promise.resolve();
        }
        signal.throwIfAborted();
        return new Promise<void>((resolve, reject) => {
          let settled = false;
          const cleanup = () => {
            deferralWaiters.delete(check);
            signal.removeEventListener("abort", onAbort);
            fitLifetime.signal.removeEventListener("abort", check);
          };
          const finish = () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
          };
          const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(
              signal.reason instanceof Error
                ? signal.reason
                : new DOMException("Aborted", "AbortError"),
            );
          };
          const check = () => {
            if (settled) return;
            if (
              fitLifetime.signal.aborted ||
              fitRequestRejected ||
              Boolean(recoveryError) ||
              fitRefused ||
              !isDeferredByOtherWork()
            ) {
              finish();
            }
          };
          deferralWaiters.add(check);
          signal.addEventListener("abort", onAbort, { once: true });
          fitLifetime.signal.addEventListener("abort", check, { once: true });
          check();
        });
      };

      for (;;) {
        signal.throwIfAborted();
        const pass = runner.scoreUnscored();
        const revision = recovery?.revision ?? deps.store.fitRevision();
        await abortable(pass, signal);
        if (fitRequestRejected)
          throw new Error(NESTOR_REQUEST_REJECTED_MESSAGE);
        if (recoveryError) throw new Error(recoveryError);
        if (fitLifetime.signal.aborted || fitRefused)
          throw new Error("Fit scoring did not finish. Saved jobs are kept.");
        // A concurrent search (such as Continue reading) or active Apply
        // temporarily defers background fit scoring. Wait cleanly for that work
        // to finish rather than crashing Daily run, waking immediately on abort.
        if (!isDeferredByOtherWork()) return revision;
        await waitForDeferralToClear();
      }
    },
    prioritizeFit(ids) {
      if (fitLifetime.signal.aborted) return;
      if (
        ids.length === visibleIds.length &&
        ids.every((id, i) => id === visibleIds[i])
      )
        return;
      visibleIds = [...ids];
      const requested = deps.store.requestDeferredFits(ids);
      if (recoveryBackgroundIds) {
        for (const id of requested) recoveryBackgroundIds.delete(id);
      }
      const fits = active ? active.fits : recoveryQueue;
      if (fits) {
        fits.prioritize(ids);
        if (requested.length) fits.enqueue(requested, { fresh: false });
      } else if (requested.length && !fitRefused && !continuation) {
        scheduleFit();
      }
    },
    scoreUnscored(
      trigger: boolean | "accessRecheck" = false,
      requested?: readonly number[],
    ): Promise<number> {
      if (requested?.length === 0) return Promise.resolve(0);
      if (trigger === true) {
        resetFitBackoff();
        applyCoordinator.resetRateLimit();
        if (!parked?.requestRejected) fitRequestRejected = false;
      }
      if (fitLifetime.signal.aborted || fitRequestRejected)
        return Promise.resolve(0);
      if (recovery) {
        if (trigger === true) {
          if (!requested) recovery.selected = null;
          else for (const id of requested) recovery.selected?.add(id);
          recoveryRefreshRequested = true;
          const live = recoveryQueue;
          if (live) {
            const refreshedIds =
              requested ?? deps.store.unscoredJobIds(Number.MAX_SAFE_INTEGER);
            if (recoveryBackgroundIds) {
              for (const id of deps.store.backgroundFitJobIds(
                Number.MAX_SAFE_INTEGER,
              ))
                recoveryBackgroundIds.add(id);
            }
            if (refreshedIds.length)
              live.refresh(refreshedIds, visibleIds, true);
          } else if (active?.fits && !active.controller.signal.aborted) {
            if (requested) active.fits.refresh(requested, visibleIds, true);
            else enqueueSavedFits(active.fits, true, true);
          }
        }
        return recovery.result;
      }
      if (trigger === false) {
        if (fitAccessBlocked()) return Promise.resolve(0);
      } else {
        if (trigger === true && aiAccess.status() === "blocked")
          aiAccess.letCallsThrough();
        fitRefused = false;
      }
      // An explicit second selection may arrive before a retry of the first.
      // Keep both groups, including across an Apply pause.
      const selected = requested ? new Set(requested) : null;
      if (selected) {
        for (const id of continuation?.selected ?? []) selected.add(id);
        if (applyCoordinator.deferred)
          for (const id of deferredSelection ?? []) selected.add(id);
      }
      clearFitContinuation();
      recoveryError = null;
      recoveryPassScored = 0;
      const controller = new AbortController();
      // Coalesce concurrent selected requests without waking unrelated ready
      // rows. A regular recovery that was already running keeps its own work.
      const readyIds = () => {
        const ids = deps.store.unscoredJobIds(Number.MAX_SAFE_INTEGER);
        const scope = recovery?.selected;
        return scope ? ids.filter((id) => scope.has(id)) : ids;
      };
      const result = Promise.resolve()
        .then(() =>
          withProviderProgress(
            async () => {
              const run = active;
              if (run && !run.record) await run.starting;
              const liveFits = run
                ? await abortable(run.ready, controller.signal)
                : null;
              let context: JobSearchContext;
              do {
                while (sentFits.paused)
                  await abortable(sentFits.paused, controller.signal);
                context = await readFitContext(controller.signal);
              } while (sentFits.paused);
              const contextChanged = syncFitContextForView(context);
              applyCoordinator.clearContextSync();
              // Use the live queue, so recovery and discovery cannot score a job twice.
              if (run && !run.controller.signal.aborted && liveFits) {
                const before = liveFits.scored;
                if (recovery?.selected)
                  liveFits.refresh(readyIds(), visibleIds, true);
                else enqueueSavedFits(liveFits, contextChanged, true);
                await liveFits.drain();
                if (liveFits.needsAnotherPass && !controller.signal.aborted)
                  scheduleFit(
                    FIT_RETRY_INITIAL_MS,
                    liveFits.hadUnansweredJobs && liveFits.scored === before,
                    recovery?.selected,
                  );
                return liveFits.scored - before;
              }
              // The last search's note was for that search only.
              const fitSettings = search
                ? { ...search.settings, note: "" }
                : undefined;
              const normalConcurrency = concurrency(
                deps.concurrency?.fit ?? deps.fitRequests?.(),
                6,
              );
              let totalScored = 0;
              let needsAnotherPass = false;
              let hadUnansweredJobs = false;

              // Search takes over dispatch at begin(). Startup and viewport-triggered
              // passes only drain READY_FOR_FIT rows, never waking a full-DB
              // background sweep, and yield completely while Apply workers are active.
              while (
                !controller.signal.aborted &&
                !fitRequestRejected &&
                !fitRefused
              ) {
                const ids = readyIds();
                if (!ids.length) break;
                if (applyCoordinator.isApplyActive()) {
                  applyCoordinator.defer({ remainingCount: ids.length });
                  break;
                }
                const cooldownMs = applyCoordinator.remainingRateLimitDelayMs();
                if (trigger === false && cooldownMs > 0) {
                  await applyCoordinator.waitRateLimitBackoff(
                    cooldownMs,
                    controller.signal,
                  );
                  if (controller.signal.aborted) break;
                  if (applyCoordinator.isApplyActive()) {
                    const remainingAfterCooldown = readyIds().length;
                    if (remainingAfterCooldown > 0)
                      applyCoordinator.defer({
                        remainingCount: remainingAfterCooldown,
                      });
                    break;
                  }
                  continue;
                }
                recoveryRefreshRequested = false;
                const backgroundIds = new Set<number>(
                  deps.store.backgroundFitJobIds(Number.MAX_SAFE_INTEGER),
                );

                const passController = new AbortController();
                const forwardAbort = () => passController.abort();
                controller.signal.addEventListener("abort", forwardAbort, {
                  once: true,
                });
                let rateLimited: {
                  retryAfterMs: number | null;
                  message: string;
                } | null = null;
                let hardFailed = false;
                const fits = createFitQueue(
                  deps,
                  context,
                  passController.signal,
                  normalConcurrency,
                  (count) => {
                    if (count > 0) resetFitBackoff();
                    if (count > 0 && !passController.signal.aborted)
                      applyCoordinator.noteScored();
                    totalScored += count;
                    recoveryPassScored += count;
                    notify();
                  },
                  (error) => {
                    if (getRejectedModelRequest(error)) {
                      hardFailed = true;
                      parkRejectedRequest();
                      return;
                    }
                    const accessFailure = getAiProviderAccessFailure(error);
                    if (accessFailure) {
                      hardFailed = true;
                      recoveryError =
                        noteFitFailure(error) ?? accessFailure.message;
                      notify();
                      return;
                    }
                    const limitHit = getAiProviderRateLimit(error);
                    if (limitHit) {
                      rateLimited = limitHit;
                      passController.abort();
                      return;
                    }
                    hardFailed = true;
                    recoveryError =
                      noteFitFailure(error) ??
                      "Some saved jobs could not be scored. Your progress is kept; retry fit to continue.";
                    notify();
                  },
                  fitSettings,
                  () => notify(),
                  sentFits,
                  {
                    backgroundIds,
                    laneLimit: createRecoveryFitLimit(
                      deps.store,
                      () =>
                        applyCoordinator.isRateLimited() ||
                        providerWaits.size > 0,
                      applyCoordinator.isApplyActive,
                    ),
                    yieldControl: {
                      shouldYield: () =>
                        !active && applyCoordinator.isApplyActive(),
                      onYield: (wake) => applyCoordinator.onYield(wake),
                      initialAttempt: applyCoordinator.rateLimitAttempts,
                    },
                  },
                );
                recoveryQueue = fits;
                recoveryBackgroundIds = backgroundIds;
                try {
                  fits.refresh(ids, visibleIds, false);
                  await fits.drain();
                } finally {
                  passController.abort();
                  controller.signal.removeEventListener("abort", forwardAbort);
                  if (recoveryQueue === fits) {
                    recoveryQueue = null;
                    recoveryBackgroundIds = null;
                  }
                }
                if (fits.needsAnotherPass) needsAnotherPass = true;
                if (fits.hadUnansweredJobs) hadUnansweredJobs = true;
                if (
                  controller.signal.aborted ||
                  hardFailed ||
                  fitRequestRejected ||
                  fitRefused
                ) {
                  break;
                }
                if (rateLimited !== null) {
                  const hit = rateLimited as {
                    retryAfterMs: number | null;
                    message: string;
                  };
                  const remainingCount = readyIds().length;
                  if (remainingCount === 0) break;
                  const { attempt, delayMs, retryAt } =
                    applyCoordinator.noteRateLimit(hit);
                  if (applyCoordinator.isApplyActive()) {
                    applyCoordinator.defer({
                      remainingCount,
                      retryAt,
                      rateLimited: true,
                    });
                    break;
                  }
                  traceEvent("fit_background_rate_limit_backoff", {
                    kind: "provider_http_429",
                    attempt,
                    delayMs,
                    retryAfterMs: hit.retryAfterMs,
                    remainingCount,
                    reason: hit.message,
                  });
                  await applyCoordinator.waitRateLimitBackoff(
                    delayMs,
                    controller.signal,
                  );
                  if (controller.signal.aborted) break;
                  if (applyCoordinator.isApplyActive()) {
                    const remainingAfterWait = readyIds().length;
                    if (remainingAfterWait > 0)
                      applyCoordinator.defer({
                        remainingCount: remainingAfterWait,
                        retryAt,
                        rateLimited: true,
                      });
                    break;
                  }
                  continue;
                }
                if (fits.yielded) {
                  const remaining = readyIds().length;
                  if (remaining > 0)
                    applyCoordinator.defer({
                      remainingCount: remaining,
                      retryAt: fits.yieldRetryAt,
                      rateLimited: fits.yieldRateLimited,
                      nextAttempt: fits.yieldNextAttempt,
                    });
                  break;
                }
                if (recoveryRefreshRequested) {
                  recoveryRefreshRequested = false;
                  continue;
                }
                break;
              }
              if (
                needsAnotherPass &&
                !controller.signal.aborted &&
                !applyCoordinator.deferred
              )
                scheduleFit(
                  FIT_RETRY_INITIAL_MS,
                  hadUnansweredJobs && totalScored === 0,
                  recovery?.selected,
                );
              return totalScored;
            },
            () => {
              if (
                recovery?.controller === controller &&
                !controller.signal.aborted
              )
                parkRejectedRequest();
            },
          ),
        )
        .catch((error: unknown) => {
          if (controller.signal.aborted) return 0;
          if (getRejectedModelRequest(error)) {
            parkRejectedRequest();
            return 0;
          }
          recoveryError =
            noteFitFailure(error) ??
            "Fit scoring did not finish. Your progress is kept; retry fit to continue.";
          throw error;
        })
        .finally(() => {
          recoveryQueue = null;
          recoveryBackgroundIds = null;
          if (recovery?.controller === controller) {
            recovery = null;
            recoveryPassScored = 0;
          }
          notify(true);
          if (applyCoordinator.deferred && !applyCoordinator.isApplyActive())
            applyCoordinator.tryResume();
        });
      recovery = {
        controller,
        result,
        revision: deps.store.fitRevision(),
        selected,
      };
      notify(true);
      return result;
    },
  } satisfies JobSearchRunner;
  if (search?.state === "running") {
    const resumed = begin(search.settings, undefined, search);
    const resumedRun = active as ActiveSearch | null;
    void resumed.catch((error: unknown) => {
      if (
        fitLifetime.signal.aborted ||
        resumedRun?.controller.signal.aborted ||
        search?.state === "stopped"
      ) {
        return;
      }
      recoveryError = errorMessage(error);
      notify(true);
    });
  } else scheduleRateLimitContinuation();
  return runner;
}
