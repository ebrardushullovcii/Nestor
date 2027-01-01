import { isAiProviderAccessMessage } from "@nestor/ai-providers";
import { setMaxListeners } from "node:events";
import { APP_AI_ACCESS } from "../../shared/ai-access-watch";
import { createFitRequests } from "../fit-queue";
import type {
  FitContextEffects,
  FitRecoveryState,
  FitScheduleEffects,
  RunnerFitLifetime,
  RunnerFitState,
  RunnerSession,
  ScoreUnscored,
  SearchStatusEffects,
} from "../run/search-runner-context";
import type {
  JobSearchRunner,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

import { createFitAccess } from "../run/search-runner-access";
import {
  createDailyFitRefresh,
  createFitPrioritization,
} from "./search-runner-daily-fit";
import {
  createProfileFitRefresh,
  createSearchFitContext,
} from "./search-runner-fit-context";
import { createScoreUnscored } from "./search-runner-fit-recovery";
import { createRecoveryQueueFactory } from "./search-runner-fit-recovery-queue";
import { createFitRecoveryWork } from "./search-runner-fit-recovery-work";
import {
  createFitContinuation,
  createSearchFitApplyCoordinator,
  createSearchFitSchedule,
} from "./search-runner-fit-schedule";

interface RunnerFitRuntime {
  lifetime: RunnerFitLifetime;
  fitContext: FitContextEffects;
  scheduling: FitScheduleEffects;
  access: ReturnType<typeof createFitAccess>;
  aiAccess: NonNullable<JobSearchRunnerDeps["aiAccess"]>;
  applyCoordinator: ReturnType<typeof createSearchFitApplyCoordinator>;
  profile: ReturnType<typeof createProfileFitRefresh>;
  scoreUnscored: ScoreUnscored;
  refreshDailyFits: JobSearchRunner["refreshDailyFits"];
  prioritizeFit: JobSearchRunner["prioritizeFit"];
}

export function createRunnerFitRuntime(
  deps: JobSearchRunnerDeps,
  state: {
    session: RunnerSession;
    fit: RunnerFitState;
    recoveryState: FitRecoveryState;
    providerWaits: Set<object>;
    deferralWaiters: Set<() => void>;
  },
  effects: Pick<SearchStatusEffects, "notify" | "withProviderProgress"> & {
    parkRejectedRequest: () => void;
    wakeDeferralWaiters: () => void;
  },
): RunnerFitRuntime {
  const { session, fit, recoveryState, providerWaits, deferralWaiters } = state;
  const {
    notify,
    withProviderProgress,
    parkRejectedRequest,
    wakeDeferralWaiters,
  } = effects;
  const fitContext = createSearchFitContext(deps, fit);
  // Only quitting cancels a fit request already sent; Stop and a new search
  // end what each queue takes next.
  const fitLifetime = new AbortController();
  setMaxListeners(0, fitLifetime.signal);
  const sentFits = createFitRequests(fitLifetime.signal);

  const lifetime = { fitLifetime, sentFits };
  const continuation = createFitContinuation(fit);
  const score: ScoreUnscored = (trigger, requested) =>
    scoreUnscored(trigger, requested);
  const access = createFitAccess(
    deps,
    { fit, recoveryState, fitLifetime },
    continuation,
    {
      aiAccess: () => aiAccess,
      scoreUnscored: score,
    },
  );
  const applyCoordinator = createSearchFitApplyCoordinator(
    deps,
    { session, fit, recoveryState, fitLifetime },
    {
      notify,
      wakeDeferralWaiters,
      fitAccessBlocked: access.fitAccessBlocked,
      clearFitContinuation: continuation.clearFitContinuation,
      scheduleFit: (delay, failed, selected) =>
        scheduling.scheduleFit(delay, failed, selected),
    },
  );
  const scheduling = createSearchFitSchedule(
    { session, fit, fitLifetime },
    applyCoordinator,
    continuation,
    { fitAccessBlocked: access.fitAccessBlocked, scoreUnscored: score },
  );
  const profile = createProfileFitRefresh(
    { session, recoveryState },
    lifetime,
    fitContext,
    { notify, scoreUnscored: score },
  );
  // Fit the AI account refused: the unscored jobs stay saved and are scored
  // once calls go through again, at the queue's normal pace. A search saved
  // with that refusal (before a restart) waits the same way.
  fit.fitRefused = isAiProviderAccessMessage(session.search?.error);
  const aiAccess = deps.aiAccess ?? APP_AI_ACCESS;
  const createQueue = createRecoveryQueueFactory(
    deps,
    { session, recoveryState, sentFits, providerWaits },
    applyCoordinator,
    {
      resetFitBackoff: scheduling.resetFitBackoff,
      parkRejectedRequest,
      noteFitFailure: access.noteFitFailure,
      notify,
    },
  );
  const runRecovery = createFitRecoveryWork(
    deps,
    { session, fit, recoveryState, sentFits },
    { applyCoordinator, createQueue },
    { ...fitContext, scheduleFit: scheduling.scheduleFit },
  );
  const scoreUnscored = createScoreUnscored(
    deps,
    { session, fit, recoveryState, fitLifetime },
    { applyCoordinator, aiAccess, runRecovery },
    {
      ...scheduling,
      ...access,
      notify,
      withProviderProgress,
      parkRejectedRequest,
      enqueueSavedFits: fitContext.enqueueSavedFits,
    },
  );
  const refreshDailyFits = createDailyFitRefresh(
    deps,
    { session, fit, recoveryState, fitLifetime, deferralWaiters },
    applyCoordinator,
    scoreUnscored,
  );
  const prioritizeFit = createFitPrioritization(
    deps,
    { session, fit, recoveryState, fitLifetime },
    scheduling.scheduleFit,
  );
  return {
    lifetime,
    fitContext,
    scheduling,
    access,
    aiAccess,
    applyCoordinator,
    profile,
    scoreUnscored,
    refreshDailyFits,
    prioritizeFit,
  };
}
