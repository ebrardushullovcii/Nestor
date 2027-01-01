import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
} from "@nestor/ai-providers";
import { type JobSearchRecord } from "@nestor/contracts";
import type { createFitApplyCoordinator } from "../fit-queue/fit-apply-coordinator";
import { getAiProviderRateLimit } from "../fit-queue/fit-apply-coordinator";
import { createFitQueue, createRecoveryFitLimit } from "../fit-queue";
import type {
  FitAccessEffects,
  FitRecoveryState,
  FitScheduleEffects,
  RunnerFitLifetime,
  RunnerSession,
  SearchProgressEffects,
} from "../run/search-runner-context";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

export interface FitRecoveryPass {
  rateLimited: ReturnType<typeof getAiProviderRateLimit>;
  hardFailed: boolean;
}
export interface FitRecoverySweep {
  totalScored: number;
  needsAnotherPass: boolean;
  hadUnansweredJobs: boolean;
}
type FitRecoveryQueueInput = {
  controller: AbortController;
  context: JobSearchContext;
  normalConcurrency: number;
  fitSettings: JobSearchRecord["settings"] | undefined;
};

export function createRecoveryQueueFactory(
  deps: JobSearchRunnerDeps,
  state: {
    session: Pick<RunnerSession, "active">;
    recoveryState: FitRecoveryState;
    sentFits: RunnerFitLifetime["sentFits"];
    providerWaits: Set<object>;
  },
  applyCoordinator: ReturnType<typeof createFitApplyCoordinator>,
  effects: Pick<FitScheduleEffects, "resetFitBackoff"> &
    Pick<FitAccessEffects, "parkRejectedRequest" | "noteFitFailure"> &
    Pick<SearchProgressEffects, "notify">,
) {
  const { session, recoveryState, sentFits, providerWaits } = state;
  const { resetFitBackoff, parkRejectedRequest, noteFitFailure, notify } =
    effects;
  return (
    input: FitRecoveryQueueInput,
    sweep: FitRecoverySweep,
    pass: FitRecoveryPass,
  ) => {
    const { controller, context, normalConcurrency, fitSettings } = input;
    recoveryState.recoveryRefreshRequested = false;
    const backgroundIds = new Set<number>(
      deps.store.backgroundFitJobIds(Number.MAX_SAFE_INTEGER),
    );

    const passController = new AbortController();
    const forwardAbort = () => passController.abort();
    controller.signal.addEventListener("abort", forwardAbort, {
      once: true,
    });
    const fits = createFitQueue(deps, context, passController.signal, {
      limit: normalConcurrency,
      onScored: (count) => {
        if (count > 0) resetFitBackoff();
        if (count > 0 && !passController.signal.aborted)
          applyCoordinator.noteScored();
        sweep.totalScored += count;
        recoveryState.recoveryPassScored += count;
        notify();
      },
      onError: (error) => {
        if (getRejectedModelRequest(error)) {
          pass.hardFailed = true;
          parkRejectedRequest();
          return;
        }
        const accessFailure = getAiProviderAccessFailure(error);
        if (accessFailure) {
          pass.hardFailed = true;
          recoveryState.recoveryError =
            noteFitFailure(error) ?? accessFailure.message;
          notify();
          return;
        }
        const limitHit = getAiProviderRateLimit(error);
        if (limitHit) {
          pass.rateLimited = limitHit;
          passController.abort();
          return;
        }
        pass.hardFailed = true;
        recoveryState.recoveryError =
          noteFitFailure(error) ??
          "Some saved jobs could not be scored. Your progress is kept; retry fit to continue.";
        notify();
      },
      settings: fitSettings,
      onProgress: () => notify(),
      requests: sentFits,
      options: {
        backgroundIds,
        laneLimit: createRecoveryFitLimit(
          deps.store,
          () => applyCoordinator.isRateLimited() || providerWaits.size > 0,
          applyCoordinator.isApplyActive,
        ),
        yieldControl: {
          shouldYield: () =>
            !session.active && applyCoordinator.isApplyActive(),
          onYield: (wake) => applyCoordinator.onYield(wake),
          initialAttempt: applyCoordinator.rateLimitAttempts,
        },
      },
    });
    recoveryState.recoveryQueue = fits;
    recoveryState.recoveryBackgroundIds = backgroundIds;

    const cleanup = () => {
      passController.abort();
      controller.signal.removeEventListener("abort", forwardAbort);
      if (recoveryState.recoveryQueue === fits) {
        recoveryState.recoveryQueue = null;
        recoveryState.recoveryBackgroundIds = null;
      }
    };
    return { fits, cleanup };
  };
}
