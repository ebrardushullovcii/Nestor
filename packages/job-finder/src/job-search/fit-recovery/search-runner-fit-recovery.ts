import { getRejectedModelRequest } from "@nestor/ai-providers";
import type { createFitApplyCoordinator } from "../fit-queue/fit-apply-coordinator";
import type {
  FitAccessEffects,
  FitContextEffects,
  FitRecoveryState,
  FitScheduleEffects,
  RunnerFitState,
  RunnerSession,
  ScoreUnscored,
  SearchStatusEffects,
} from "../run/search-runner-context";
import type { createFitRecoveryWork } from "./search-runner-fit-recovery-work";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

export function createScoreUnscored(
  deps: JobSearchRunnerDeps,
  state: {
    session: RunnerSession;
    fit: RunnerFitState;
    recoveryState: FitRecoveryState;
    fitLifetime: AbortController;
  },
  coordination: {
    applyCoordinator: ReturnType<typeof createFitApplyCoordinator>;
    aiAccess: NonNullable<JobSearchRunnerDeps["aiAccess"]>;
    runRecovery: ReturnType<typeof createFitRecoveryWork>;
  },
  effects: Pick<SearchStatusEffects, "withProviderProgress" | "notify"> &
    FitAccessEffects &
    Pick<FitScheduleEffects, "resetFitBackoff" | "clearFitContinuation"> &
    Pick<FitContextEffects, "enqueueSavedFits">,
): ScoreUnscored {
  const { session, fit, recoveryState, fitLifetime } = state;
  const { applyCoordinator, aiAccess, runRecovery } = coordination;
  const {
    withProviderProgress,
    notify,
    fitAccessBlocked,
    noteFitFailure,
    parkRejectedRequest,
    resetFitBackoff,
    clearFitContinuation,
    enqueueSavedFits,
  } = effects;
  const refreshRecovery = (requested: readonly number[] | undefined) => {
    if (!requested) recoveryState.recovery!.selected = null;
    else for (const id of requested) recoveryState.recovery!.selected?.add(id);
    recoveryState.recoveryRefreshRequested = true;
    const live = recoveryState.recoveryQueue;
    if (live) {
      const refreshedIds =
        requested ?? deps.store.unscoredJobIds(Number.MAX_SAFE_INTEGER);
      if (recoveryState.recoveryBackgroundIds) {
        for (const id of deps.store.backgroundFitJobIds(
          Number.MAX_SAFE_INTEGER,
        ))
          recoveryState.recoveryBackgroundIds.add(id);
      }
      if (refreshedIds.length) live.refresh(refreshedIds, fit.visibleIds, true);
    } else if (
      session.active?.fits &&
      !session.active.controller.signal.aborted
    ) {
      if (requested)
        session.active.fits.refresh(requested, fit.visibleIds, true);
      else enqueueSavedFits(session.active.fits, true, true);
    }
  };

  return (trigger = false, requested) => {
    if (requested?.length === 0) return Promise.resolve(0);
    if (trigger === true) {
      fit.viewScoringStopped = false;
      resetFitBackoff();
      applyCoordinator.resetRateLimit();
      if (!session.parked?.requestRejected) fit.fitRequestRejected = false;
    }
    if (fitLifetime.signal.aborted || fit.fitRequestRejected)
      return Promise.resolve(0);
    if (recoveryState.recovery) {
      if (trigger === true) {
        refreshRecovery(requested);
      }
      return recoveryState.recovery.result;
    }
    if (trigger === false) {
      if (fitAccessBlocked()) return Promise.resolve(0);
    } else {
      if (trigger === true && aiAccess.status() === "blocked")
        aiAccess.letCallsThrough();
      fit.fitRefused = false;
    }
    const selected = mergeRequestedFits(requested);
    clearFitContinuation();
    recoveryState.recoveryError = null;
    recoveryState.recoveryPassScored = 0;
    const controller = new AbortController();
    // Coalesce concurrent selected requests without waking unrelated ready
    // rows. A regular recovery that was already running keeps its own work.
    const readyIds = () => {
      const ids = deps.store.unscoredJobIds(Number.MAX_SAFE_INTEGER);
      const scope = recoveryState.recovery?.selected;
      return scope ? ids.filter((id) => scope.has(id)) : ids;
    };
    const result = startRecovery(controller, trigger, readyIds);
    recoveryState.recovery = {
      controller,
      result,
      revision: deps.store.fitRevision(),
      selected,
    };
    notify(true);
    return result;
  };

  function startRecovery(
    controller: AbortController,
    trigger: NonNullable<Parameters<ScoreUnscored>[0]>,
    readyIds: () => number[],
  ) {
    return Promise.resolve()
      .then(() =>
        withProviderProgress(runRecovery(controller, trigger, readyIds), () => {
          if (
            recoveryState.recovery?.controller === controller &&
            !controller.signal.aborted
          )
            parkRejectedRequest();
        }),
      )
      .catch((error: unknown) => {
        if (controller.signal.aborted) return 0;
        if (getRejectedModelRequest(error)) {
          parkRejectedRequest();
          return 0;
        }
        recoveryState.recoveryError =
          noteFitFailure(error) ??
          "Fit scoring did not finish. Your progress is kept; retry fit to continue.";
        throw error;
      })
      .finally(() => {
        recoveryState.recoveryQueue = null;
        recoveryState.recoveryBackgroundIds = null;
        if (recoveryState.recovery?.controller === controller) {
          recoveryState.recovery = null;
          recoveryState.recoveryPassScored = 0;
        }
        notify(true);
        if (applyCoordinator.deferred && !applyCoordinator.isApplyActive())
          applyCoordinator.tryResume();
      });
  }

  function mergeRequestedFits(requested: readonly number[] | undefined) {
    // An explicit second selection may arrive before a retry of the first.
    // Keep both groups, including across an Apply pause.
    const selected = requested ? new Set(requested) : null;
    if (selected) {
      for (const id of fit.continuation?.selected ?? []) selected.add(id);
      if (applyCoordinator.deferred)
        for (const id of fit.deferredSelection ?? []) selected.add(id);
    }
    return selected;
  }
}
