import {
  type SchedulerOperations,
  type DailyRunSchedulerDeps,
  type SchedulerLifeState,
  type SchedulerCycleState,
  type ActiveRun,
  dailyWorkStopped,
} from "../lifecycle/scheduler-state";
import type { DailyRunStore } from "@nestor/db/job-store";
import {
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type DailyRunTrigger,
  type DailyRunCycle,
} from "@nestor/contracts";
import { errorMessage } from "../lifecycle/scheduler-errors";
import type { ApplicationStore } from "@nestor/db/applications";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "../lifecycle/scheduler-bindings";
import { bindSchedulerOperation } from "./scheduler-operation";
import { wakePauseWaiters } from "../lifecycle/scheduler-pausing";

async function executeCycle(
  {
    acquirePowerSaveBlocker,
    emitState,
    deps,
    life,
    runSearchPhase,
    waitWhilePaused,
    runShortlistAndApplyWaves,
    dailyRunStore,
    now,
    releasePowerSaveBlocker,
    setActivityControl,
    refreshCycleApplicationCounters,
    cycle: schedulerCycle,
    armTimer,
  }: {
    acquirePowerSaveBlocker: SchedulerOperations["acquirePowerSaveBlocker"];
    emitState: SchedulerOperations["emitState"];
    deps: DailyRunSchedulerDeps;
    life: SchedulerLifeState;
    runSearchPhase: SchedulerOperations["runSearchPhase"];
    waitWhilePaused: SchedulerOperations["waitWhilePaused"];
    runShortlistAndApplyWaves: SchedulerOperations["runShortlistAndApplyWaves"];
    dailyRunStore: DailyRunStore;
    now: () => number;
    releasePowerSaveBlocker: SchedulerOperations["releasePowerSaveBlocker"];
    setActivityControl: SchedulerOperations["setActivityControl"];
    refreshCycleApplicationCounters: SchedulerOperations["refreshCycleApplicationCounters"];
    cycle: SchedulerCycleState;
    armTimer: SchedulerOperations["armTimer"];
  },
  run: ActiveRun,
): Promise<void> {
  try {
    acquirePowerSaveBlocker();
    emitState();

    if (deps.ensureRuntime) {
      await deps.ensureRuntime();
    }
    if (dailyWorkStopped(run, life)) {
      return;
    }

    // 1. Search (Quick across enabled sites using schedule.postedWithin)
    await runSearchPhase(run);
    if (run.stopRequested || life.disposed) return;

    await waitWhilePaused(run);
    if (run.stopRequested || life.disposed) return;

    // 2–4. Include unfinished Daily shortlists under today's settings.
    await runShortlistAndApplyWaves(run);
    if (run.requestRejected) throw new Error(NESTOR_REQUEST_REJECTED_MESSAGE);
  } catch (error) {
    if (!life.disposed && !run.stopRequested) {
      dailyRunStore.finishCycle(run.cycleId, {
        status: "failed",
        finishedAtMs: now(),
        error: errorMessage(error),
      });
    }
  } finally {
    releasePowerSaveBlocker();
    if (run.pausedActivityByScheduler && !life.disposed) {
      run.pausedActivityByScheduler = false;
      await setActivityControl({ paused: false }).catch(() => undefined);
    }
    if (!life.disposed) {
      const persisted = dailyRunStore.getCycle(run.cycleId);
      if (
        persisted &&
        (persisted.status === "running" || persisted.status === "paused")
      ) {
        refreshCycleApplicationCounters(run);
        dailyRunStore.finishCycle(run.cycleId, {
          status: run.stopRequested ? "stopped" : "completed",
          finishedAtMs: now(),
        });
      }
    }
    if (schedulerCycle.activeRun === run) {
      schedulerCycle.activeRun = null;
    }
    if (!life.disposed) {
      emitState();
      armTimer();
    }
  }
}

function launchCycle(
  {
    life,
    cycle: schedulerCycle,
    now,
    dailyRunStore,
    executeCycle,
  }: {
    life: SchedulerLifeState;
    cycle: SchedulerCycleState;
    now: () => number;
    dailyRunStore: DailyRunStore;
    executeCycle: SchedulerOperations["executeCycle"];
  },
  trigger: DailyRunTrigger,
  nextRunAtMs?: number | null,
): DailyRunCycle | null {
  if (life.disposed || schedulerCycle.activeRun !== null) return null;
  const startedAtMs = now();
  const cycle = dailyRunStore.startCycle({
    trigger,
    startedAtMs,
    ...(nextRunAtMs !== undefined ? { nextRunAtMs } : {}),
  });
  const controller = new AbortController();
  const run: ActiveRun = {
    cycleId: cycle.id,
    trigger,
    controller,
    phaseBeforePause: "searching",
    paused: false,
    pausedByManual: false,
    pausedBySuspend: false,
    pausedByAiAccount: false,
    aiAccountPauseReason: null,
    searchStoppedByPause: false,
    pauseReason: null,
    activityPauseReason: null,
    pausedActivityByScheduler: false,
    stopRequested: false,
    requestRejected: false,
    resumeWaiters: [],
    pauseStateListeners: new Set<() => void>(),
    cycleJobIds: new Set<number>(),
    shortlistedCount: 0,
    skippedBlockedEmployersCount: 0,
    skippedCapCount: 0,
    promise: Promise.resolve(),
  };
  schedulerCycle.activeRun = run;
  run.promise = executeCycle(run);
  return cycle;
}

async function stopActiveRun({
  cycle,
  life,
  releasePowerSaveBlocker,
  dailyRunStore,
  emitState,
  deps,
  applications,
  setActivityControl,
  wakePauseWaiters,
}: {
  cycle: SchedulerCycleState;
  life: SchedulerLifeState;
  releasePowerSaveBlocker: SchedulerOperations["releasePowerSaveBlocker"];
  dailyRunStore: DailyRunStore;
  emitState: SchedulerOperations["emitState"];
  deps: DailyRunSchedulerDeps;
  applications: ApplicationStore;
  setActivityControl: SchedulerOperations["setActivityControl"];
  wakePauseWaiters: SchedulerOperations["wakePauseWaiters"];
}): Promise<void> {
  const run = cycle.activeRun;
  if (!run || life.disposed) return;
  run.stopRequested = true;
  run.paused = false;
  run.pausedByManual = false;
  run.pausedBySuspend = false;
  run.pausedByAiAccount = false;
  run.pauseReason = null;
  run.activityPauseReason = null;
  releasePowerSaveBlocker();
  dailyRunStore.updateCycle(run.cycleId, { phase: "stopping" });
  emitState();

  try {
    deps.search.stop();
  } catch {
    // Best-effort search stop.
  }

  // Stop only still-queued or running cycle applications — never touch
  // submitting, submitted, ready, needs_you, or uncertain rows.
  if (run.cycleJobIds.size > 0) {
    const rows = applications.forJobs([...run.cycleJobIds]);
    for (const row of rows) {
      if (row.state === "queued" || row.state === "running") {
        if (deps.stopApplication) {
          await Promise.resolve(
            deps.stopApplication(row.id, "daily_run_stop"),
          ).catch(() => undefined);
        } else {
          applications.stopByCause(row.id, "daily_run_stop");
        }
      }
    }
  }

  if (run.pausedActivityByScheduler) {
    run.pausedActivityByScheduler = false;
    await setActivityControl({ paused: false }).catch(() => undefined);
  }

  run.controller.abort();
  wakePauseWaiters(run);
  await run.promise.catch(() => undefined);
}

export function bindCycleOperations(
  resources: Pick<
    SchedulerResources,
    "deps" | "life" | "dailyRunStore" | "now" | "cycle" | "applications"
  >,
  operations: () => Pick<
    SchedulerBindings,
    | "acquirePowerSaveBlocker"
    | "emitState"
    | "runSearchPhase"
    | "waitWhilePaused"
    | "runShortlistAndApplyWaves"
    | "releasePowerSaveBlocker"
    | "setActivityControl"
    | "refreshCycleApplicationCounters"
    | "armTimer"
    | "executeCycle"
  >,
) {
  return {
    executeCycle: bindSchedulerOperation(executeCycle, () => ({
      acquirePowerSaveBlocker: operations().acquirePowerSaveBlocker,
      emitState: operations().emitState,
      deps: resources.deps,
      life: resources.life,
      runSearchPhase: operations().runSearchPhase,
      waitWhilePaused: operations().waitWhilePaused,
      runShortlistAndApplyWaves: operations().runShortlistAndApplyWaves,
      dailyRunStore: resources.dailyRunStore,
      now: resources.now,
      releasePowerSaveBlocker: operations().releasePowerSaveBlocker,
      setActivityControl: operations().setActivityControl,
      refreshCycleApplicationCounters:
        operations().refreshCycleApplicationCounters,
      cycle: resources.cycle,
      armTimer: operations().armTimer,
    })),
    launchCycle: bindSchedulerOperation(launchCycle, () => ({
      life: resources.life,
      cycle: resources.cycle,
      now: resources.now,
      dailyRunStore: resources.dailyRunStore,
      executeCycle: operations().executeCycle,
    })),
    stopActiveRun: bindSchedulerOperation(stopActiveRun, () => ({
      cycle: resources.cycle,
      life: resources.life,
      releasePowerSaveBlocker: operations().releasePowerSaveBlocker,
      dailyRunStore: resources.dailyRunStore,
      emitState: operations().emitState,
      deps: resources.deps,
      applications: resources.applications,
      setActivityControl: operations().setActivityControl,
      wakePauseWaiters,
    })),
  };
}
