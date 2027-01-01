import {
  getAiProviderAccessFailure,
  isAiProviderAccessMessage,
} from "@nestor/ai-providers";
import {
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type JobSearchRecord,
} from "@nestor/contracts";
import type {
  BeginSearch,
  FitRecoveryState,
  FitScheduleEffects,
  ParkedSearch,
  RunnerFitState,
  RunnerSession,
  ScoreUnscored,
  SearchProgressEffects,
} from "./search-runner-context";
import type { createFitContinuation } from "../fit-recovery/search-runner-fit-schedule";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

type AiAccess = NonNullable<JobSearchRunnerDeps["aiAccess"]>;

export function createFitAccess(
  deps: JobSearchRunnerDeps,
  state: {
    fit: RunnerFitState;
    recoveryState: Pick<FitRecoveryState, "recovery">;
    fitLifetime: AbortController;
  },
  continuation: ReturnType<typeof createFitContinuation>,
  effects: { aiAccess: () => AiAccess; scoreUnscored: ScoreUnscored },
) {
  const { fit, recoveryState, fitLifetime } = state;
  const { clearFitContinuation, armFit } = continuation;
  const { aiAccess, scoreUnscored } = effects;
  const fitAccessBlocked = () => {
    if (aiAccess().status() === "blocked") fit.fitRefused = true;
    return fit.fitRefused;
  };
  const noteFitFailure = (error: unknown): string | null => {
    const access = getAiProviderAccessFailure(error);
    if (!access) return null;
    fit.refusedSelection = recoveryState.recovery?.selected ?? null;
    clearFitContinuation();
    fit.fitRefused = true;
    return access.message;
  };
  const retryRefusedFit = (): boolean => {
    if (!fit.fitRefused || fitLifetime.signal.aborted || fit.fitRequestRejected)
      return false;
    if (!deps.store.unscoredJobIds(1).length) {
      fit.fitRefused = false;
      return false;
    }
    // This is the account's designated recheck. It must reach the provider
    // while blocked so a real answer can release the waiting work.
    const selected = fit.refusedSelection;
    armFit(
      300,
      () =>
        scoreUnscored("accessRecheck", selected ? [...selected] : undefined),
      selected,
    );
    return true;
  };

  return { fitAccessBlocked, noteFitFailure, retryRefusedFit };
}

export function createParkedSearch(
  deps: JobSearchRunnerDeps,
  state: {
    session: RunnerSession;
    fit: RunnerFitState;
    recoveryState: Pick<FitRecoveryState, "recovery" | "recoveryError">;
    fitLifetime: AbortController;
  },
  effects: Pick<
    FitScheduleEffects,
    "clearFitContinuation" | "resetFitBackoff"
  > & {
    notify: SearchProgressEffects["notify"];
    begin: BeginSearch;
    retryRefusedFit: () => boolean;
    scheduleRateLimitContinuation: () => void;
  },
  aiAccess: AiAccess,
) {
  const { session, fit, recoveryState, fitLifetime } = state;
  const {
    clearFitContinuation,
    resetFitBackoff,
    notify,
    begin,
    retryRefusedFit,
    scheduleRateLimitContinuation,
  } = effects;
  /**
   * The AI account refused a call of the running search: it stops taking
   * new work at once, as Quit does. The record stays running and every
   * unfinished site keeps its queued listings, so nothing reads as done or
   * failed for the refusal.
   */
  const park = (block: ParkedSearch) => {
    if (fit.continuation || recoveryState.recovery) {
      if (!block.requestRejected) {
        fit.fitRefused = true;
        fit.refusedSelection = recoveryState.recovery
          ? recoveryState.recovery.selected
          : (fit.continuation?.selected ?? null);
      }
      clearFitContinuation();
      recoveryState.recoveryError = block.message;
      recoveryState.recovery?.controller.abort();
      notify();
    }
    const run = session.active;
    if (!run || run.controller.signal.aborted || run.suspended) return;
    fit.fitRefused = true;
    session.parked = {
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
      session.search = run.record;
    }
    run.suspended = true;
    run.controller.abort();
    run.setReady(null);
    session.active = null;
    notify(true);
  };
  const parkRejectedRequest = () => {
    fit.fitRequestRejected = true;
    park({
      owner: "nestor",
      requestRejected: true,
      message: NESTOR_REQUEST_REJECTED_MESSAGE,
      providerMessage: null,
    });
  };
  /** Continues a parked search from its saved queue, as a restart does. */
  const resumeParked = (): Promise<JobSearchRecord> | null => {
    if (fitLifetime.signal.aborted || !session.parked) return null;
    session.parked = null;
    notify(true);
    const record = session.search;
    if (session.active || record?.state !== "running") return null;
    // The continued search scores its unscored jobs itself.
    fit.fitRefused = false;
    return begin(record.settings, undefined, record);
  };
  const retryRefused = (): boolean => {
    if (fitLifetime.signal.aborted || fit.fitRequestRejected) return false;
    if (session.parked) {
      void resumeParked()?.catch(() => undefined);
      return true;
    }
    return retryRefusedFit();
  };

  function subscribeAccess() {
    const offAiRefused = aiAccess.onRefused(park);
    const offAiChange = aiAccess.onChange((status) => {
      if (fitLifetime.signal.aborted) return;
      if (status === "available") {
        retryRefused();
        if (
          !session.active &&
          (session.search?.state === "failed" ||
            session.search?.state === "done") &&
          isAiProviderAccessMessage(session.search.error)
        )
          scheduleRateLimitContinuation();
      }
    });
    const offAiRecheck = aiAccess.onRecheck(retryRefused, ["discovery", "fit"]);
    // A refusal saved before this start is tried again now, unless the
    // account is known to refuse still.
    if (fit.fitRefused && aiAccess.status() !== "blocked") retryRefusedFit();

    return () => {
      offAiRefused();
      offAiChange();
      offAiRecheck();
    };
  }
  /** The person said go: a parked search continues, and its calls go through now. */
  const resumeForPerson = (): Promise<JobSearchRecord> | null => {
    resetFitBackoff();
    if (aiAccess.status() === "blocked") aiAccess.letCallsThrough();
    fit.fitRequestRejected = false;
    return resumeParked();
  };

  return { parkRejectedRequest, resumeForPerson, subscribeAccess };
}
