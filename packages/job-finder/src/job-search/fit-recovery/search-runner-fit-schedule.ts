import { createFitApplyCoordinator } from "../fit-queue/fit-apply-coordinator";
import type {
  FitAccessEffects,
  FitRecoveryState,
  FitScheduleEffects,
  RunnerFitState,
  RunnerSession,
  ScoreUnscored,
  SearchProgressEffects,
} from "../run/search-runner-context";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

export const FIT_RETRY_INITIAL_MS = 5_000;
const FIT_RETRY_MAX_MS = 5 * 60_000;

export function createFitContinuation(
  fit: Pick<RunnerFitState, "continuation">,
) {
  const clearFitContinuation = () => {
    if (fit.continuation) clearTimeout(fit.continuation.timer);
    fit.continuation = null;
  };
  const armFit = (
    delay: number,
    work: () => Promise<number>,
    selected: Set<number> | null = null,
  ) => {
    clearFitContinuation();
    const timer = setTimeout(() => {
      fit.continuation = null;
      void work().catch(() => undefined);
    }, delay);
    timer.unref();
    fit.continuation = { timer, delay, selected };
  };

  return { clearFitContinuation, armFit };
}

export function createSearchFitSchedule(
  state: {
    session: Pick<RunnerSession, "active">;
    fit: RunnerFitState;
    fitLifetime: AbortController;
  },
  applyCoordinator: ReturnType<typeof createFitApplyCoordinator>,
  continuation: ReturnType<typeof createFitContinuation>,
  effects: {
    fitAccessBlocked: FitAccessEffects["fitAccessBlocked"];
    scoreUnscored: ScoreUnscored;
  },
): FitScheduleEffects {
  const { session, fit, fitLifetime } = state;
  const { armFit, clearFitContinuation } = continuation;
  const { fitAccessBlocked, scoreUnscored } = effects;
  const scheduleFit = (
    delay = 300,
    failedWithoutProgress = false,
    selected: Set<number> | null = null,
  ) => {
    if (
      fitLifetime.signal.aborted ||
      fit.fitRequestRejected ||
      fitAccessBlocked()
    )
      return;
    if (!session.active && applyCoordinator.isApplyActive()) {
      applyCoordinator.defer();
      fit.deferredSelection = selected;
      return;
    }
    // Overlapping drains can finish the same live queue. Count its wait once.
    if (failedWithoutProgress && fit.continuation) return;
    const wait = Math.max(
      failedWithoutProgress ? fit.fitRetryDelay : delay,
      applyCoordinator.remainingRateLimitDelayMs(),
    );
    if (failedWithoutProgress)
      fit.fitRetryDelay = Math.min(2 * wait, FIT_RETRY_MAX_MS);
    armFit(
      wait,
      () => scoreUnscored(false, selected ? [...selected] : undefined),
      selected,
    );
  };
  const resetFitBackoff = () => {
    fit.fitRetryDelay = FIT_RETRY_INITIAL_MS;
    if (fit.continuation && fit.continuation.delay > FIT_RETRY_INITIAL_MS)
      scheduleFit(FIT_RETRY_INITIAL_MS, false, fit.continuation.selected);
  };

  return { scheduleFit, resetFitBackoff, clearFitContinuation };
}

export function createSearchFitApplyCoordinator(
  deps: JobSearchRunnerDeps,
  state: {
    session: Pick<RunnerSession, "active">;
    fit: RunnerFitState;
    recoveryState: Pick<FitRecoveryState, "recovery">;
    fitLifetime: AbortController;
  },
  effects: Pick<FitScheduleEffects, "clearFitContinuation" | "scheduleFit"> & {
    notify: SearchProgressEffects["notify"];
    fitAccessBlocked: FitAccessEffects["fitAccessBlocked"];
    wakeDeferralWaiters: () => void;
  },
): ReturnType<typeof createFitApplyCoordinator> {
  const { session, fit, recoveryState, fitLifetime } = state;
  const {
    clearFitContinuation,
    scheduleFit,
    notify,
    fitAccessBlocked,
    wakeDeferralWaiters,
  } = effects;
  return createFitApplyCoordinator({
    store: deps.store,
    lifetimeSignal: fitLifetime.signal,
    ...(deps.isApplyActive ? { isApplyActive: deps.isApplyActive } : {}),
    ...(deps.onApplyActivityChange
      ? { onApplyActivityChange: deps.onApplyActivityChange }
      : {}),
    canResume: () =>
      !recoveryState.recovery &&
      !session.active &&
      !fit.fitRequestRejected &&
      !fitAccessBlocked(),
    onDeferred: () => {
      fit.deferredSelection = recoveryState.recovery
        ? recoveryState.recovery.selected
        : (fit.continuation?.selected ?? null);
      clearFitContinuation();
      notify(true);
    },
    onResume: (delayMs) => {
      wakeDeferralWaiters();
      scheduleFit(delayMs, false, fit.deferredSelection);
    },
  });
}
