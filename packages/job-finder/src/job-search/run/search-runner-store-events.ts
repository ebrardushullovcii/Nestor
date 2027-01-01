import type { createFitApplyCoordinator } from "../fit-queue/fit-apply-coordinator";
import type {
  FitRecoveryState,
  FitScheduleEffects,
  RunnerFitState,
  RunnerSession,
  SearchProgressEffects,
} from "./search-runner-context";
import { requestVisibleFits } from "../fit-recovery/search-runner-fit-context";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

export function subscribeSearchStore(
  deps: JobSearchRunnerDeps,
  state: {
    session: Pick<RunnerSession, "active">;
    fit: Pick<RunnerFitState, "visibleIds" | "viewScoringStopped">;
    recoveryState: Pick<FitRecoveryState, "recovery">;
    fitLifetime: AbortController;
    lastRemoteCountsAsAnyLocation: boolean | undefined;
  },
  applyCoordinator: ReturnType<typeof createFitApplyCoordinator>,
  effects: {
    notify: SearchProgressEffects["notify"];
    scheduleFit: FitScheduleEffects["scheduleFit"];
    scheduleProfileFit: () => void;
    wakeDeferralWaiters: () => void;
  },
) {
  const { session, fit, recoveryState, fitLifetime } = state;
  const { notify, scheduleFit, scheduleProfileFit, wakeDeferralWaiters } =
    effects;
  let { lastRemoteCountsAsAnyLocation } = state;
  return deps.store.onChange((change) => {
    if (fitLifetime.signal.aborted) return;
    if (change.cause === "application") {
      handleApplyActivity();
      return;
    }
    if (change.cause === "profile") {
      scheduleProfileFit();
      return;
    }
    if (change.cause === "settings") {
      session.active?.wakeBrowserPool?.();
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
    if (change.cause === "application_fit") requestVisibleFits(deps.store, fit);
    if (!continueFitAfterChange(change)) return;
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

  function continueFitAfterChange(
    change: Parameters<
      Parameters<JobSearchRunnerDeps["store"]["onChange"]>[0]
    >[0],
  ) {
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
        return false;
      }
      if (!session.active && applyCoordinator.isApplyActive()) {
        applyCoordinator.defer({
          needsContextSync: change.cause === "saved_answers",
        });
        return false;
      }
      if (recoveryState.recovery) {
        const pending = recoveryState.recovery;
        const continueFit = () => {
          if (!pending.controller.signal.aborted) scheduleFit();
        };
        void pending.result.then(continueFit, continueFit);
      } else scheduleFit();
    }
    return true;
  }

  function handleApplyActivity() {
    if (applyCoordinator.deferred && !applyCoordinator.isApplyActive())
      applyCoordinator.tryResume();
    else if (applyCoordinator.isApplyActive()) applyCoordinator.noteApplyBusy();
    wakeDeferralWaiters();
  }
}
