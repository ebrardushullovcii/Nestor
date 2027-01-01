import {
  createJobSitesStore,
  createSearchSourcesStore,
  createSourceAccessStore,
} from "@nestor/db/job-store";
import { errorMessage } from "./discovery/search-concurrency";
import type {
  BeginSearch,
  FitRecoveryState,
  RunnerFitState,
  RunnerSession,
  SearchProgressEffects,
} from "./run/search-runner-context";
import type {
  JobSearchRunner,
  JobSearchRunnerDeps,
} from "./discovery/job-search-runner-contracts";

import { createSearchExecution } from "./run/search-run-execution";
import { createSearchPlanning } from "./run/search-run-planning";
import { createSearchStart } from "./run/search-run-start";
import { createParkedSearch } from "./run/search-runner-access";
import {
  createSearchCommands,
  createSearchStopCommands,
} from "./run/search-runner-commands";
import { createRunnerFitRuntime } from "./fit-recovery/search-runner-fit-runtime";
import { FIT_RETRY_INITIAL_MS } from "./fit-recovery/search-runner-fit-schedule";
import { createSearchRateLimitContinuation } from "./run/search-runner-rate-limit";
import { createSearchRunStatus } from "./run/search-runner-status";
import { subscribeSearchStore } from "./run/search-runner-store-events";

export function createJobSearchRunner(
  deps: JobSearchRunnerDeps,
): JobSearchRunner {
  const siteRows = createJobSitesStore(deps.store),
    resultRows = createSearchSourcesStore(deps.store),
    access = createSourceAccessStore(deps.store);

  const stores = { siteRows, resultRows, access };
  const {
    session,
    fit,
    recoveryState,
    providerWaits,
    lastRemoteCountsAsAnyLocation,
    deferralWaiters,
    wakeDeferralWaiters,
  } = createRunnerState(deps);
  const progress = createSearchRunStatus(
    deps,
    resultRows,
    { session, recoveryState, providerWaits },
    {
      wakeDeferralWaiters,
      waitingOnApply: () => fitRuntime.applyCoordinator.deferred,
    },
  );
  const { notify, status, withProviderProgress, clearStatus, onStatus } =
    progress;
  const parkRejectedRequest = () => parkedSearch.parkRejectedRequest();
  const fitRuntime = createRunnerFitRuntime(
    deps,
    { session, fit, recoveryState, providerWaits, deferralWaiters },
    {
      notify,
      withProviderProgress,
      parkRejectedRequest,
      wakeDeferralWaiters,
    },
  );
  const { fitContext, scheduling, profile, applyCoordinator, aiAccess } =
    fitRuntime;
  const { fitLifetime, sentFits } = fitRuntime.lifetime;
  const rateLimits = createSearchRateLimitContinuation(
    deps,
    stores,
    { session, fit, fitLifetime },
    (input, forced, resume) => begin(input, forced, resume),
  );
  const { scheduleRateLimitContinuation } = rateLimits;
  const parkedSearch = createParkedSearch(
    deps,
    { session, fit, recoveryState, fitLifetime },
    {
      ...scheduling,
      notify,
      scheduleRateLimitContinuation,
      begin: (input, forced, resume) => begin(input, forced, resume),
      retryRefusedFit: fitRuntime.access.retryRefusedFit,
    },
    aiAccess,
  );
  const offAccess = parkedSearch.subscribeAccess();
  const offStoreChange = subscribeSearchStore(
    deps,
    { session, fit, recoveryState, fitLifetime, lastRemoteCountsAsAnyLocation },
    applyCoordinator,
    {
      notify,
      ...scheduling,
      ...profile,
      wakeDeferralWaiters,
    },
  );
  const execute = createSearchExecution(
    deps,
    stores,
    { session, fit, recoveryState, sentFits },
    {
      ...progress,
      ...scheduling,
      ...fitRuntime.access,
      parkRejectedRequest,
      ...rateLimits,
      enqueueSavedFits: fitContext.enqueueSavedFits,
    },
  );
  const begin = createSearchStart(
    deps,
    { session, fit, recoveryState, sentFits },
    {
      prepareTargets: createSearchPlanning(deps, resultRows),
      clearDefer: () => applyCoordinator.clearDefer(),
      execute,
    },
    { ...progress, ...fitContext, parkRejectedRequest, wakeDeferralWaiters },
  );
  const commands = createSearchCommands(deps, stores, session, {
    begin,
    resumeForPerson: parkedSearch.resumeForPerson,
    notify,
  });
  const stopCommands = createSearchStopCommands(
    deps,
    resultRows,
    { session, fit, recoveryState, fitLifetime },
    {
      ...progress,
      ...scheduling,
      ...rateLimits,
      ...profile,
      applyCoordinator,
      clearStatus,
      clearSubscriptions: () => {
        offAccess();
        offStoreChange();
      },
      clearDeferralWaiters: () => {
        wakeDeferralWaiters();
        deferralWaiters.clear();
      },
    },
  );
  const runner: JobSearchRunner = {
    ...commands,
    ...stopCommands,
    status,
    onStatus,
    isActive: () =>
      Boolean(
        session.active &&
        !session.active.controller.signal.aborted &&
        !session.parked,
      ),

    scheduleProfileFit: profile.scheduleProfileFit,
    refreshDailyFits: fitRuntime.refreshDailyFits,
    prioritizeFit: fitRuntime.prioritizeFit,
    scoreUnscored: fitRuntime.scoreUnscored,
  };
  resumeInterruptedSearch(
    session,
    { recoveryState, fitLifetime },
    { begin, notify, scheduleRateLimitContinuation },
  );
  return runner;
}

function resumeInterruptedSearch(
  session: Pick<RunnerSession, "search" | "active">,
  state: {
    recoveryState: Pick<FitRecoveryState, "recoveryError">;
    fitLifetime: AbortController;
  },
  effects: {
    begin: BeginSearch;
    notify: SearchProgressEffects["notify"];
    scheduleRateLimitContinuation: () => void;
  },
) {
  const { recoveryState, fitLifetime } = state;
  const { begin, notify, scheduleRateLimitContinuation } = effects;
  if (session.search?.state === "running") {
    const resumed = begin(session.search.settings, undefined, session.search);
    const resumedRun = session.active;
    void resumed.catch((error: unknown) => {
      if (
        fitLifetime.signal.aborted ||
        resumedRun?.controller.signal.aborted ||
        session.search?.state === "stopped"
      ) {
        return;
      }
      recoveryState.recoveryError = errorMessage(error);
      notify(true);
    });
  } else scheduleRateLimitContinuation();
}

function createRunnerState(deps: JobSearchRunnerDeps) {
  const session: RunnerSession = {
    search: deps.store.searches.latest(),
    active: null,
    revision: 0,
    siteDirty: false,
    rateLimitContinuation: null,
    parked: null,
  };
  const fit: RunnerFitState = {
    continuation: null,
    deferredSelection: null,
    refusedSelection: null,
    fitRetryDelay: FIT_RETRY_INITIAL_MS,
    fitRequestRejected: false,
    visibleIds: [],
    viewScoringStopped: false,
    fitRefused: false,
  };
  const recoveryState: FitRecoveryState = {
    recovery: null,
    recoveryQueue: null,
    recoveryBackgroundIds: null,
    recoveryRefreshRequested: false,
    recoveryPassScored: 0,
    recoveryError: null,
  };
  const providerWaits = new Set<object>();
  const lastRemoteCountsAsAnyLocation = deps.readRemoteCountsAsAnyLocation?.();
  const deferralWaiters = new Set<() => void>();
  const wakeDeferralWaiters = () => {
    for (const wake of [...deferralWaiters]) wake();
  };

  return {
    session,
    fit,
    recoveryState,
    providerWaits,
    lastRemoteCountsAsAnyLocation,
    deferralWaiters,
    wakeDeferralWaiters,
  };
}
