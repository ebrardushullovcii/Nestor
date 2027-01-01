import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";
import { abortable } from "../discovery/search-concurrency";
import type { createFitApplyCoordinator } from "../fit-queue/fit-apply-coordinator";
import type {
  FitRecoveryState,
  FitScheduleEffects,
  RunnerFitState,
  RunnerSession,
  ScoreUnscored,
} from "../run/search-runner-context";
import { requestVisibleFits } from "./search-runner-fit-context";
import type {
  JobSearchRunner,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

export function createDailyFitRefresh(
  deps: JobSearchRunnerDeps,
  state: {
    session: Pick<RunnerSession, "active">;
    fit: RunnerFitState;
    recoveryState: Pick<FitRecoveryState, "recovery" | "recoveryError">;
    fitLifetime: AbortController;
    deferralWaiters: Set<() => void>;
  },
  applyCoordinator: ReturnType<typeof createFitApplyCoordinator>,
  scoreUnscored: ScoreUnscored,
) {
  const { session, fit, recoveryState, fitLifetime, deferralWaiters } = state;
  return async function refreshDailyFits(signal: AbortSignal): Promise<string> {
    // Join normal recovery without replacing viewport priorities or
    // resetting Retry-After. A joined pass may predate a saved-answer edit
    // whose invalidation has not yet reached SQLite.
    const isDeferredByOtherWork = () =>
      (applyCoordinator.deferred || Boolean(session.active)) &&
      deps.store.fitCounts().checking > 0;
    const waitForDeferralToClear = (): Promise<void> => {
      if (
        !isDeferredByOtherWork() ||
        fit.fitRequestRejected ||
        Boolean(recoveryState.recoveryError) ||
        fitLifetime.signal.aborted ||
        fit.fitRefused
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
            fit.fitRequestRejected ||
            Boolean(recoveryState.recoveryError) ||
            fit.fitRefused ||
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
      const pass = scoreUnscored();
      const revision =
        recoveryState.recovery?.revision ?? deps.store.fitRevision();
      await abortable(pass, signal);
      if (fit.fitRequestRejected)
        throw new Error(NESTOR_REQUEST_REJECTED_MESSAGE);
      if (recoveryState.recoveryError)
        throw new Error(recoveryState.recoveryError);
      if (fitLifetime.signal.aborted || fit.fitRefused)
        throw new Error("Fit scoring did not finish. Saved jobs are kept.");
      // A concurrent search (such as Continue reading) or active Apply
      // temporarily defers background fit scoring. Wait cleanly for that work
      // to finish rather than crashing Daily run, waking immediately on abort.
      if (!isDeferredByOtherWork()) return revision;
      await waitForDeferralToClear();
    }
  };
}

export function createFitPrioritization(
  deps: JobSearchRunnerDeps,
  state: {
    session: Pick<RunnerSession, "active">;
    fit: RunnerFitState;
    recoveryState: FitRecoveryState;
    fitLifetime: AbortController;
  },
  scheduleFit: FitScheduleEffects["scheduleFit"],
): JobSearchRunner["prioritizeFit"] {
  const { session, fit, recoveryState, fitLifetime } = state;
  return (ids) => {
    if (fitLifetime.signal.aborted) return;
    if (
      ids.length === fit.visibleIds.length &&
      ids.every((id, i) => id === fit.visibleIds[i])
    )
      return;
    fit.visibleIds = [...ids];
    const requested = requestVisibleFits(deps.store, fit);
    if (recoveryState.recoveryBackgroundIds) {
      for (const id of requested)
        recoveryState.recoveryBackgroundIds.delete(id);
    }
    const fits = session.active
      ? session.active.fits
      : recoveryState.recoveryQueue;
    if (fits) {
      fits.prioritize(ids);
      if (requested.length) fits.enqueue(requested, { fresh: false });
    } else if (requested.length && !fit.fitRefused && !fit.continuation) {
      scheduleFit();
    }
  };
}
