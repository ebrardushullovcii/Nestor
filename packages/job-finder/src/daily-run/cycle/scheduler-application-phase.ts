import type { ApplicationStore } from "@nestor/db/applications";
import {
  type ActiveRun,
  dailyWorkStopped,
  type SchedulerOperations,
  type DailyRunSchedulerDeps,
} from "../lifecycle/scheduler-state";
import {
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type JobFinderSettings,
  resolveDailyRunMinFit,
  type ApplyJobsInput,
  writesResumesOnShortlist,
} from "@nestor/contracts";
import { isAiProviderAccessMessage } from "@nestor/ai-providers/access-state";
import type {
  DailyRunPreGateDecision,
  DailyRunStore,
} from "@nestor/db/job-store";
import { isActiveOpeningsListingUrl } from "@nestor/browser-agent/public-board-feed";
import {
  type WavePhasePorts,
  createWaveSlots,
  type WaveFitState,
  dailyFitsNeedRefresh,
  shortlistNextWave,
} from "../resume-wave/scheduler-wave-selection";
import {
  resumeWorkForWave,
  watchWaveResumeWork,
} from "../resume-wave/scheduler-wave-resumes";
import {
  planWaveApplication,
  recordQueuedWave,
  watchQueuedWave,
} from "../resume-wave/scheduler-wave-queue";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "../lifecycle/scheduler-bindings";
import { bindSchedulerOperation } from "./scheduler-operation";

function countActiveApplications(
  { applications }: { applications: ApplicationStore },
  run: ActiveRun,
  jobIds: readonly number[],
  includeQuotaPending = false,
): number {
  if (jobIds.length === 0) return 0;
  const rows = applications.forJobs(jobIds);
  let active = 0;
  for (const row of rows) {
    if (
      row.state === "queued" &&
      row.error === NESTOR_REQUEST_REJECTED_MESSAGE
    ) {
      run.requestRejected = true;
      continue;
    }
    if (
      row.state === "queued" ||
      row.state === "running" ||
      row.state === "submitting" ||
      (includeQuotaPending &&
        row.state === "failed" &&
        isAiProviderAccessMessage(row.error))
    ) {
      active += 1;
    }
  }
  return active;
}

function isBlockedPreGateDecision(decision: DailyRunPreGateDecision): boolean {
  return (
    decision === "site_quota_cooldown" || decision === "employer_pacing_limit"
  );
}

function eligibleJobs(
  { dailyRunStore, now }: { dailyRunStore: DailyRunStore; now: () => number },
  settings: JobFinderSettings,
  searchId: string | null,
  wave?: { cycleId: string; ids: readonly number[] },
): ReturnType<DailyRunStore["findEligibleFoundJobCandidatesForCycle"]> {
  const schedule = dailyRunStore.readSchedule();
  return dailyRunStore.findEligibleFoundJobCandidatesForCycle({
    searchId,
    ...(wave ? { wave } : {}),
    minFit: resolveDailyRunMinFit(
      schedule.minFit,
      settings.aiBehavior?.jobSearch?.selectivity,
    ),
    postedAfterMs:
      schedule.postedWithin === "any"
        ? null
        : now() - (schedule.postedWithin === "week" ? 7 : 30) * 86_400_000,
    isActiveOpeningsJob: ({ url, applyUrl, sightingUrls, sourceUrls }) =>
      [url, applyUrl, ...sightingUrls, ...sourceUrls].some(
        (candidateUrl) =>
          !!candidateUrl && isActiveOpeningsListingUrl(candidateUrl),
      ),
  });
}

async function runShortlistAndApplyWaves(
  ports: WavePhasePorts,
  run: ActiveRun,
): Promise<void> {
  const {
    dailyRunStore,
    life,
    waitWhilePaused,
    readSettings,
    setPhase,
    deps,
    refreshCycleApplicationCounters,
    emitState,
    waitForCondition,
    applications,
  } = ports;
  const searchId = searchIdForWave(dailyRunStore, run);
  const handled = new Set<number>();
  const remainingSlots = createWaveSlots(ports, run);
  const fits: WaveFitState = {
    syncedRevision: undefined,
    refreshedStale: new Set<number>(),
    refreshedStaleRevision: undefined,
  };
  while (dailyWorkCanContinue(run, life)) {
    await waitWhilePaused(run);
    if (dailyWorkStopped(run, life)) return;

    const settings = await readSettings();
    if (dailyWorkStopped(run, life)) return;
    if (run.paused) continue;
    // Sync even without a search (no enabled sites). A joined pass may
    // predate another request or a profile edit, so re-read durable work.
    if (dailyFitsNeedRefresh(ports, fits)) {
      showWaveScoring(run, setPhase);
      if (dailyWorkStopped(run, life)) return;
      try {
        fits.syncedRevision = await deps.search.refreshDailyFits(
          run.controller.signal,
        );
      } catch (error) {
        rethrowUnlessAiAccountPause(run, error);
      }
      continue;
    }
    const selection = shortlistNextWave(ports, run, {
      settings,
      searchId,
      handled,
      fits,
      remainingSlots,
    });
    if (selection === "retry") continue;
    if (waveSelectionEnded(selection)) return;
    const waveIds = selection;

    // 3. Wait for shortlist resume writing when `writeResumesOnShortlist` is enabled.
    let freshSettings: JobFinderSettings;
    let rejected: Set<number>;
    showResumeWritingIfEnabled(run, settings, setPhase);
    for (;;) {
      await waitWhilePaused(run);
      if (dailyWorkStopped(run, life)) return;
      freshSettings = await readSettings();
      if (dailyWorkStopped(run, life)) return;
      const resumeWork = resumeWorkForWave(ports, run, freshSettings, waveIds);
      if (resumeWork === "retry") continue;
      if (resumeWork) {
        rejected = resumeWork.rejected;
        break;
      }
      const watchResume = watchWaveResumeWork(ports, run, waveIds);
      await waitForCondition(run, watchResume.condition, watchResume.subscribe);
    }

    const queuePlan = planWaveApplication(ports, run, {
      freshSettings,
      waveIds,
      rejected,
      remainingSlots,
    });
    if (!queuePlan) continue;
    const { safeWaveIds, freshApplyMode, freshEmployerWeeklyLimit } = queuePlan;

    setPhase(run, "applying");
    if (dailyWorkStopped(run, life)) return;

    const applyInput: ApplyJobsInput = {
      selection: { ids: safeWaveIds },
      bulk: true,
      quietNeedsYou: true,
    };
    const queueResult = deps.applyJobs
      ? await deps.applyJobs(applyInput, freshApplyMode, {
          maxApplicationsPerEmployerPerWeek: freshEmployerWeeklyLimit,
        })
      : applications.applyJobs(applyInput, freshApplyMode, undefined, {
          maxApplicationsPerEmployerPerWeek: freshEmployerWeeklyLimit,
        });

    const queuedInWave = recordQueuedWave(ports, run, safeWaveIds, queueResult);

    if (queueResult.queued > 0) {
      await wakeWaveApplications(deps);
    }

    if (queuedInWave.length > 0) {
      const watchQueued = watchQueuedWave(ports, run, queuedInWave);
      await waitForCondition(run, watchQueued.condition, watchQueued.subscribe);
    }

    refreshCycleApplicationCounters(run);
    emitState();
  }
}

function showWaveScoring(
  run: ActiveRun,
  setPhase: SchedulerOperations["setPhase"],
) {
  if (run.phaseBeforePause !== "scoring") setPhase(run, "scoring");
}

function dailyWorkCanContinue(run: ActiveRun, life: WavePhasePorts["life"]) {
  return !run.stopRequested && !life.disposed;
}

function wakeWaveApplications(deps: DailyRunSchedulerDeps) {
  return deps.wakeApplications?.();
}

function searchIdForWave(
  dailyRunStore: WavePhasePorts["dailyRunStore"],
  run: ActiveRun,
) {
  return dailyRunStore.getCycle(run.cycleId)?.searchId ?? null;
}

function rethrowUnlessAiAccountPause(run: ActiveRun, error: unknown) {
  if (!run.pausedByAiAccount) throw error;
}

function showResumeWritingIfEnabled(
  run: ActiveRun,
  settings: JobFinderSettings,
  setPhase: SchedulerOperations["setPhase"],
) {
  if (writesResumesOnShortlist(settings)) setPhase(run, "writing_resumes");
}

function waveSelectionEnded(
  selection: ReturnType<typeof shortlistNextWave>,
): selection is "stop" | null {
  return selection === "stop" || selection === null;
}

export function bindApplicationPhaseOperations(
  resources: Pick<
    SchedulerResources,
    | "applications"
    | "dailyRunStore"
    | "now"
    | "life"
    | "store"
    | "deps"
    | "aiAccess"
  >,
  operations: () => Pick<
    SchedulerBindings,
    | "waitWhilePaused"
    | "readSettings"
    | "setPhase"
    | "eligibleJobs"
    | "refreshCycleApplicationCounters"
    | "emitState"
    | "waitForCondition"
    | "countActiveApplications"
  >,
) {
  return {
    countActiveApplications: bindSchedulerOperation(
      countActiveApplications,
      () => ({
        applications: resources.applications,
      }),
    ),
    eligibleJobs: bindSchedulerOperation(eligibleJobs, () => ({
      dailyRunStore: resources.dailyRunStore,
      now: resources.now,
    })),
    runShortlistAndApplyWaves: bindSchedulerOperation(
      runShortlistAndApplyWaves,
      () => ({
        dailyRunStore: resources.dailyRunStore,
        now: resources.now,
        life: resources.life,
        waitWhilePaused: operations().waitWhilePaused,
        readSettings: operations().readSettings,
        store: resources.store,
        setPhase: operations().setPhase,
        deps: resources.deps,
        eligibleJobs: operations().eligibleJobs,
        isBlockedPreGateDecision,
        refreshCycleApplicationCounters:
          operations().refreshCycleApplicationCounters,
        emitState: operations().emitState,
        waitForCondition: operations().waitForCondition,
        applications: resources.applications,
        aiAccess: resources.aiAccess,
        countActiveApplications: operations().countActiveApplications,
      }),
    ),
  };
}
