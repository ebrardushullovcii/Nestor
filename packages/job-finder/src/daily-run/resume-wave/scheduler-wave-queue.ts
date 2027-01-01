import type { WavePhasePorts, WaveSlots } from "./scheduler-wave-selection";
import type { ActiveRun, DailyRunSchedulerDeps } from "../lifecycle/scheduler-state";
import {
  type JobFinderSettings,
  type ApplicationApplyMode,
  DEFAULT_APPLICATION_APPLY_MODE,
  AiBehaviorPreferenceSchema,
} from "@nestor/contracts";

export function planWaveApplication(
  {
    dailyRunStore,
    eligibleJobs,
    refreshCycleApplicationCounters,
    emitState,
  }: Pick<
    WavePhasePorts,
    | "dailyRunStore"
    | "eligibleJobs"
    | "refreshCycleApplicationCounters"
    | "emitState"
  >,
  run: ActiveRun,
  {
    freshSettings,
    waveIds,
    rejected,
    remainingSlots,
  }: {
    freshSettings: JobFinderSettings;
    waveIds: number[];
    rejected: Set<number>;
    remainingSlots: WaveSlots;
  },
) {
  // 4. Apply this wave under the current settings and send limits.
  const freshApplyMode: ApplicationApplyMode =
    freshSettings.applicationAutomationMode ?? DEFAULT_APPLICATION_APPLY_MODE;
  const freshEmployerWeeklyLimit = AiBehaviorPreferenceSchema.parse(
    freshSettings.aiBehavior ?? {},
  ).applying.maxApplicationsPerEmployerPerWeek;
  const freshSchedule = dailyRunStore.readSchedule();
  const freshCap = freshSchedule.dailySendCap;

  if (rejected.size) run.requestRejected = true;
  const retiredFailedIds = new Set(
    dailyRunStore.retireFailedWavePreparations(run.cycleId, waveIds),
  );
  let safeWaveIds = eligibleJobs(freshSettings, null, {
    cycleId: run.cycleId,
    ids: waveIds,
  })
    .map((candidate) => candidate.id)
    .filter((id) => !rejected.has(id) && !retiredFailedIds.has(id));
  if (safeWaveIds.length === 0) return null;

  // Re-verify dailySendCap headroom immediately before queueing in case
  // manual sends or concurrent runs consumed slots while waiting for resumes.
  if (freshCap !== null) {
    const freshRemaining = remainingSlots(freshCap, freshApplyMode);
    if (freshRemaining < safeWaveIds.length) {
      const deferredWaveIds = safeWaveIds.slice(freshRemaining);
      // Move deferred jobs that never entered Apply back to `found` so they
      // remain eligible for the next Daily run cycle without losing written resumes.
      if (deferredWaveIds.length > 0) {
        dailyRunStore.deferWave(run.cycleId, deferredWaveIds);
        run.shortlistedCount = Math.max(
          0,
          run.shortlistedCount - deferredWaveIds.length,
        );
        run.skippedCapCount += deferredWaveIds.length;
      }
      safeWaveIds = safeWaveIds.slice(0, freshRemaining);
    }
  }

  if (safeWaveIds.length === 0) {
    // Re-read the remaining candidates with the current cap. This also
    // includes any sibling held provisionally while this wave was writing.
    refreshCycleApplicationCounters(run);
    emitState();
    return null;
  }
  return { safeWaveIds, freshApplyMode, freshEmployerWeeklyLimit };
}

export function recordQueuedWave(
  {
    dailyRunStore,
    applications,
    refreshCycleApplicationCounters,
    emitState,
  }: Pick<
    WavePhasePorts,
    | "dailyRunStore"
    | "applications"
    | "refreshCycleApplicationCounters"
    | "emitState"
  >,
  run: ActiveRun,
  safeWaveIds: number[],
  queueResult: ApplyJobsQueueResult,
) {
  dailyRunStore.recordUnqueued(run.cycleId, queueResult.skipped ?? []);
  run.skippedBlockedEmployersCount += (queueResult.skipped ?? []).filter(
    (entry) =>
      entry.reason === "employer_pacing_limit" ||
      entry.reason === "site_quota_cooldown",
  ).length;
  const failedResume = queueResult.skipped?.find(
    (entry) => entry.reason === "resume_failed" && !entry.postingResult,
  );
  if (failedResume) {
    dailyRunStore.updateCycle(run.cycleId, {
      error:
        failedResume.detail ?? "A shortlisted resume could not be written.",
    });
  }
  const queuedJobIds =
    queueResult.queuedJobIds ??
    applications
      .forJobs(safeWaveIds)
      .filter(
        (row) =>
          row.state === "queued" ||
          row.state === "running" ||
          row.state === "submitting" ||
          row.state === "submitted" ||
          row.state === "ready" ||
          row.state === "needs_you" ||
          row.state === "blocked",
      )
      .map((row) => row.jobId);

  const queuedInWave: number[] = [];
  for (const jobId of queuedJobIds) {
    run.cycleJobIds.add(jobId);
    queuedInWave.push(jobId);
  }
  refreshCycleApplicationCounters(run);
  emitState();
  return queuedInWave;
}

export function watchQueuedWave(
  {
    store,
    aiAccess,
    countActiveApplications,
    refreshCycleApplicationCounters,
    emitState,
  }: Pick<
    WavePhasePorts,
    | "store"
    | "aiAccess"
    | "countActiveApplications"
    | "refreshCycleApplicationCounters"
    | "emitState"
  >,
  run: ActiveRun,
  queuedInWave: number[],
) {
  return {
    condition: () => {
      refreshCycleApplicationCounters(run);
      if (run.paused || run.activityPauseReason !== null) return false;
      const awaitingQuotaRecovery =
        run.pausedByAiAccount || aiAccess.status() === "blocked";
      return (
        countActiveApplications(run, queuedInWave, awaitingQuotaRecovery) === 0
      );
    },
    subscribe: (notify: () => void) => {
      const unsubStore = store.onChange((change) => {
        // Stage changes can stop an application via a SQLite trigger
        // without a separate application notification.
        if (
          change.cause === "application" ||
          change.cause === "move" ||
          change.cause === "stage" ||
          change.cause === "undo"
        ) {
          refreshCycleApplicationCounters(run);
          emitState();
          notify();
        }
      });
      run.pauseStateListeners.add(notify);
      return () => {
        run.pauseStateListeners.delete(notify);
        unsubStore();
      };
    },
  };
}

type ApplyJobsQueueResult = Awaited<
  ReturnType<NonNullable<DailyRunSchedulerDeps["applyJobs"]>>
>;
