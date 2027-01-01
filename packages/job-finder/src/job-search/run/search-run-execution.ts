import { getRejectedModelRequest } from "@nestor/ai-providers";
import { createHostQueue } from "@nestor/browser-runtime";
import type { JobSearchRecord } from "@nestor/contracts";
import { setMaxListeners } from "node:events";
import {
  abortable,
  concurrency,
  errorMessage,
} from "../discovery/search-concurrency";
import { createFitQueue } from "../fit-queue";
import { createSearchPipeline } from "../pipeline";
import type { ActiveSearch } from "./search-run-state";
import type {
  ExecuteSearch,
  FitAccessEffects,
  FitContextEffects,
  FitRecoveryState,
  FitScheduleEffects,
  RunnerFitLifetime,
  RunnerFitState,
  RunnerSession,
  RunnerStores,
  SearchExecution,
  SearchExecutionCounters,
  SearchProgressEffects,
  SearchRateLimitEffects,
} from "./search-runner-context";
import { type SourceWork } from "./source-work";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

import { createSearchBrowserPool } from "./search-run-browser-pool";
import { createSourceCollector } from "./search-run-collection";
import {
  createBrowserSourceDispatch,
  createSourceEnqueue,
  planInitialSourceDispatch,
} from "./search-run-dispatch";
import { finishSearchExecution } from "./search-run-finish";
import { createSourceAccess } from "./search-run-source-access";
import { createSourceProgress } from "./search-run-source-progress";
import { createSourceSettlement } from "./search-run-source-settlement";
import { createRunRateLimitProgress } from "./search-runner-rate-limit";

type ExecutionState = {
  session: Pick<RunnerSession, "revision" | "siteDirty">;
  fit: Pick<RunnerFitState, "visibleIds">;
  recoveryState: Pick<FitRecoveryState, "recoveryError">;
  sentFits: RunnerFitLifetime["sentFits"];
};
type ExecutionEffects = SearchProgressEffects &
  Pick<FitScheduleEffects, "scheduleFit" | "resetFitBackoff"> &
  Pick<FitContextEffects, "enqueueSavedFits"> &
  FitAccessEffects &
  SearchRateLimitEffects;

export function createSearchExecution(
  deps: JobSearchRunnerDeps,
  stores: RunnerStores,
  state: ExecutionState,
  effects: ExecutionEffects,
): ExecuteSearch {
  return async (run, context, targets, forced) => {
    const { recoveryState, sentFits } = state;
    const {
      finish,
      scheduleFit,
      scheduleRateLimitContinuation,
      enqueueSavedFits,
    } = effects;
    if (run.controller.signal.aborted) return;
    recoveryState.recoveryError = null;
    setMaxListeners(0, run.controller.signal);
    const {
      signal,
      rateLimits,
      http,
      browserPool,
      counters,
      fits,
      flush,
      pipeline,
      enqueue,
      states,
    } = setupSearchExecution({ deps, stores }, state, effects, {
      run,
      context,
      forced,
    });
    try {
      planInitialSourceDispatch(
        deps,
        run,
        { targets, forced },
        { enqueue, flush },
      );
      await pipeline.start();
      run.setReady(fits);
      if (!sentFits.paused) enqueueSavedFits(fits, false, true);
      for (;;) {
        // A retry can collect and queue new cards entirely during fits.drain().
        // Idle collectors alone don't mean those cards have been processed.
        const pass = counters.enqueued;
        await abortable(Promise.all([http.idle(), browserPool.idle()]), signal);
        await pipeline.drain();
        if (http.active || browserPool.active) continue;
        await abortable(Promise.all([http.idle(), browserPool.idle()]), signal);
        await pipeline.drain();
        await fits.drain();
        if (pass === counters.enqueued && !http.active && !browserPool.active)
          break;
      }
      signal.throwIfAborted();
      flush();

      rateLimits.finishRateLimitProgress();
      finishSearchExecution(
        deps,
        stores,
        { run, states, counters, fits },
        { finish, scheduleFit, scheduleRateLimitContinuation },
      );
    } catch (error) {
      flush();
      failSearchExecution(run, signal, error, effects);
    }
  };
}

function setupSearchExecution(
  ports: { deps: JobSearchRunnerDeps; stores: RunnerStores },
  state: ExecutionState,
  effects: ExecutionEffects,
  input: {
    run: ActiveSearch;
    context: JobSearchContext;
    forced: SearchExecution;
  },
) {
  const { deps, stores } = ports;
  const { run, context, forced } = input;
  const { session, fit, sentFits } = state;
  const { notify, update, parkRejectedRequest } = effects;
  const signal = run.controller.signal,
    settings = run.record!.settings;
  const states = new Map<string, SourceWork>();

  const rateLimits = createRunRateLimitProgress(
    run,
    states,
    stores.resultRows,
    forced,
  );
  const http = createHostQueue({
    limit: concurrency(deps.concurrency?.sources, 12),
    perHost: concurrency(deps.concurrency?.perHost, 2),
  });

  const browserPool = createSearchBrowserPool(deps);
  const counters: SearchExecutionCounters = {
    fitError: null,
    providerAccessError: null,
    enqueued: 0,
  };
  const fits = createRunFitQueue(
    deps,
    { run, context, settings, signal },
    { fit, sentFits, counters },
    effects,
  );
  run.wakeBrowserPool = () => browserPool.wake();
  run.queueProgress = () => ({
    httpActive: http.active,
    httpQueued: http.queued,
    browserActive: browserPool.active,
    browserQueued: browserPool.queued,
    fitActive: fits.activeCount,
    fitQueued: fits.pendingCount,
  });

  const progress = createSourceProgress(
    deps,
    stores.resultRows,
    { run, states, signal, session },
    notify,
  );
  const { write, flush } = progress;
  const markDone = createSourceSettlement(
    deps,
    stores,
    { run, settings, session, progress },
    {
      update,
      ...rateLimits,
      hasPendingDirectories: (source) => pipeline.hasPendingDirectories(source),
      releaseCardEvidence: (source) => pipeline.releaseCardEvidence(source),
    },
  );
  const { needsAccess, failedSource, createFailureHandler } =
    createSourceAccess({ deps, signal, stores }, session, progress, counters);
  const attemptFailed = createFailureHandler(effects);
  const browserTask = createBrowserSourceDispatch(
    browserPool,
    signal,
    progress,
    { attemptFailed, markDone },
  );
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

    onPersistentRateLimit: rateLimits.onPersistentRateLimit,
  });
  const collect = createSourceCollector(
    { deps, context, settings, session, stores },
    pipeline,
    progress,
    { browserTask, markDone, needsAccess, failedSource },
  );
  const enqueue = createSourceEnqueue(
    { deps, run, context, signal, stores },
    { states, counters, pipeline, http },
    progress,
    {
      attemptFailed,
      markDone,
      browserTask,
      update,
      parkRejectedRequest,
      collect,
    },
  );
  return {
    signal,
    rateLimits,
    http,
    browserPool,
    counters,
    fits,
    flush,
    pipeline,
    enqueue,
    states,
  };
}

function createRunFitQueue(
  deps: JobSearchRunnerDeps,
  input: {
    run: ActiveSearch;
    context: JobSearchContext;
    settings: JobSearchRecord["settings"];
    signal: AbortSignal;
  },
  state: {
    fit: ExecutionState["fit"];
    sentFits: ExecutionState["sentFits"];
    counters: Pick<SearchExecutionCounters, "fitError">;
  },
  effects: Pick<
    ExecutionEffects,
    | "notify"
    | "update"
    | "resetFitBackoff"
    | "noteFitFailure"
    | "parkRejectedRequest"
  >,
) {
  const { run, context, settings, signal } = input;
  const { fit, sentFits, counters } = state;
  const {
    notify,
    update,
    resetFitBackoff,
    noteFitFailure,
    parkRejectedRequest,
  } = effects;
  const fits = createFitQueue(deps, context, signal, {
    limit: concurrency(deps.concurrency?.fit ?? deps.fitRequests?.(), 6),
    onScored: (n) => {
      if (n > 0) resetFitBackoff();
      update(run, { scored: n });
    },
    onError: (error) => {
      if (getRejectedModelRequest(error)) {
        parkRejectedRequest();
        return;
      }
      counters.fitError = noteFitFailure(error) ?? errorMessage(error);
    },
    settings,
    onProgress: () => notify(),
    requests: sentFits,
  });
  if (fit.visibleIds.length) fits.prioritize(fit.visibleIds);
  run.fits = fits;
  return fits;
}

function failSearchExecution(
  run: ActiveSearch,
  signal: AbortSignal,
  error: unknown,
  effects: ExecutionEffects,
) {
  const {
    finish,
    noteFitFailure,
    parkRejectedRequest,
    clearRateLimitContinuationTimer,
    scheduleRateLimitContinuation,
  } = effects;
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
