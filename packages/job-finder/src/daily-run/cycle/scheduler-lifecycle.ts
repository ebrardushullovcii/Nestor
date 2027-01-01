import type {
  SchedulerLifeState,
  SchedulerOperations,
  SchedulerSubscriptionsState,
  DailyRunSchedulerDeps,
  SchedulerCycleState,
} from "../lifecycle/scheduler-state";
import type {
  DailyRunStore,
  createActivityControlStore,
  JobStore,
} from "@nestor/db/job-store";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import { computeNextDailySlotMs } from "./scheduler-slots";
import {
  type DailyRunState,
  type DailyRunActionInput,
  DailyRunActionInputSchema,
} from "@nestor/contracts";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "../lifecycle/scheduler-bindings";
import { bindSchedulerOperation } from "./scheduler-operation";
import { wakePauseWaiters } from "../lifecycle/scheduler-pausing";

function start({
  life,
  now,
  dailyRunStore,
  clearStaleSuspendPauseSync,
  subscriptions,
  deps,
  handlePowerSuspend,
  handlePowerResume,
  aiAccess,
  handleAiAccessRefused,
  handleAiAccessChange,
  activityControlStore,
  cycle,
  syncApplyingActivity,
  emitState,
  pauseApplications,
  wakePauseWaiters,
  store,
  armTimer,
  handleDueCheck,
}: {
  life: SchedulerLifeState;
  now: () => number;
  dailyRunStore: DailyRunStore;
  clearStaleSuspendPauseSync: SchedulerOperations["clearStaleSuspendPauseSync"];
  subscriptions: SchedulerSubscriptionsState;
  deps: DailyRunSchedulerDeps;
  handlePowerSuspend: SchedulerOperations["handlePowerSuspend"];
  handlePowerResume: SchedulerOperations["handlePowerResume"];
  aiAccess: AiAccessWatch;
  handleAiAccessRefused: SchedulerOperations["handleAiAccessRefused"];
  handleAiAccessChange: SchedulerOperations["handleAiAccessChange"];
  activityControlStore: ReturnType<typeof createActivityControlStore>;
  cycle: SchedulerCycleState;
  syncApplyingActivity: SchedulerOperations["syncApplyingActivity"];
  emitState: SchedulerOperations["emitState"];
  pauseApplications: SchedulerOperations["pauseApplications"];
  wakePauseWaiters: SchedulerOperations["wakePauseWaiters"];
  store: JobStore;
  armTimer: SchedulerOperations["armTimer"];
  handleDueCheck: SchedulerOperations["handleDueCheck"];
}): void {
  if (life.started || life.disposed) return;
  life.started = true;
  const currentNow = now();
  // Recover any cycle left open when the previous process exited, without
  // ever re-queueing applications or touching uncertain sends.
  dailyRunStore.recoverInterruptedCycles(currentNow);
  // Clear a stale scheduler-owned sleep pause left behind by a crash or
  // power loss while asleep, and wake already-queued applications. Never
  // touch intentional user pauses.
  clearStaleSuspendPauseSync();

  subscriptions.unsubscribePowerMonitor =
    deps.powerMonitor?.subscribe({
      onSuspend: handlePowerSuspend,
      onResume: handlePowerResume,
    }) ?? null;

  subscriptions.unsubscribeAiRefused = aiAccess.onRefused(
    handleAiAccessRefused,
  );
  subscriptions.unsubscribeAiChange = aiAccess.onChange(handleAiAccessChange);

  subscriptions.unsubscribeActivity = activityControlStore.onChange(() => {
    const run = cycle.activeRun;
    if (
      !run ||
      life.disposed ||
      run.stopRequested ||
      run.phaseBeforePause !== "applying"
    )
      return;
    // A subsequent global command supersedes any pause we saved.
    run.pausedActivityByScheduler = false;
    syncApplyingActivity(run);
    emitState();
    if (run.activityPauseReason === null) {
      if (run.pausedByManual || run.pausedBySuspend) {
        void pauseApplications(run, run.pauseReason ?? "Paused by you.");
      } else if (!run.paused) {
        for (const listener of run.pauseStateListeners) listener();
        wakePauseWaiters(run);
      }
    }
  });

  subscriptions.unsubscribeStore = store.onChange((change) => {
    if (life.disposed) return;
    if (change.cause === "settings") {
      armTimer();
      emitState();
    } else if (change.cause === "application") {
      emitState();
    } else if (
      change.cause === "fit" &&
      cycle.activeRun &&
      cycle.activeRun.phaseBeforePause === "scoring" &&
      !cycle.activeRun.paused &&
      !cycle.activeRun.stopRequested
    ) {
      emitState();
    }
  });

  const raw = dailyRunStore.readScheduleRaw();
  if (raw.schedule.enabled) {
    if (raw.nextRunAtMs === null) {
      dailyRunStore.saveSchedule(
        {
          nextRunAtMs: computeNextDailySlotMs(
            currentNow,
            raw.schedule.timeLocal,
          ),
        },
        currentNow,
      );
      armTimer();
    } else if (raw.nextRunAtMs <= currentNow) {
      void handleDueCheck("catch_up");
    } else {
      armTimer();
    }
  }
  emitState();
}

function getState({
  buildState,
}: {
  buildState: SchedulerOperations["buildState"];
}): DailyRunState {
  return buildState();
}

async function action(
  {
    life,
    buildState,
    deps,
    aiAccess,
    cycle,
    resumeActiveRun,
    clearStaleSuspendPauseSync,
    dailyRunStore,
    now,
    launchCycle,
    armTimer,
    pauseActiveRun,
    stopActiveRun,
  }: {
    life: SchedulerLifeState;
    buildState: SchedulerOperations["buildState"];
    deps: DailyRunSchedulerDeps;
    aiAccess: AiAccessWatch;
    cycle: SchedulerCycleState;
    resumeActiveRun: SchedulerOperations["resumeActiveRun"];
    clearStaleSuspendPauseSync: SchedulerOperations["clearStaleSuspendPauseSync"];
    dailyRunStore: DailyRunStore;
    now: () => number;
    launchCycle: SchedulerOperations["launchCycle"];
    armTimer: SchedulerOperations["armTimer"];
    pauseActiveRun: SchedulerOperations["pauseActiveRun"];
    stopActiveRun: SchedulerOperations["stopActiveRun"];
  },
  input: DailyRunActionInput,
): Promise<DailyRunState> {
  const { action } = DailyRunActionInputSchema.parse(input);
  if (life.disposed) return buildState();

  if (action === "run_now") {
    deps.onExplicitStart?.();
    if (aiAccess.status() === "blocked") {
      aiAccess.letCallsThrough();
    }
    if (cycle.activeRun?.paused) {
      await resumeActiveRun("manual");
      return buildState();
    }
    if (!cycle.activeRun) {
      clearStaleSuspendPauseSync();
      const raw = dailyRunStore.readScheduleRaw();
      const currentNow = now();
      const nextRunAtMs =
        raw.schedule.enabled &&
        (raw.nextRunAtMs === null || raw.nextRunAtMs <= currentNow)
          ? computeNextDailySlotMs(currentNow, raw.schedule.timeLocal)
          : undefined;
      launchCycle("manual", nextRunAtMs);
      armTimer();
    }
    return buildState();
  }

  if (action === "pause") {
    await pauseActiveRun("Paused by you.", "manual");
    return buildState();
  }

  if (action === "resume") {
    await resumeActiveRun("manual");
    return buildState();
  }

  // action === "stop"
  await stopActiveRun();
  return buildState();
}

async function whenIdle({
  cycle,
}: {
  cycle: SchedulerCycleState;
}): Promise<void> {
  while (cycle.activeRun) {
    await cycle.activeRun.promise.catch(() => undefined);
  }
}

function dispose({
  life,
  clearScheduledTimer,
  subscriptions,
  releasePowerSaveBlocker,
  cycle,
  wakePauseWaiters,
  activityControlStore,
  deps,
  dailyRunStore,
  now,
  listeners,
}: {
  life: SchedulerLifeState;
  clearScheduledTimer: SchedulerOperations["clearScheduledTimer"];
  subscriptions: SchedulerSubscriptionsState;
  releasePowerSaveBlocker: SchedulerOperations["releasePowerSaveBlocker"];
  cycle: SchedulerCycleState;
  wakePauseWaiters: SchedulerOperations["wakePauseWaiters"];
  activityControlStore: ReturnType<typeof createActivityControlStore>;
  deps: DailyRunSchedulerDeps;
  dailyRunStore: DailyRunStore;
  now: () => number;
  listeners: Set<(state: DailyRunState) => void>;
}): void {
  if (life.disposed) return;
  life.disposed = true;
  clearScheduledTimer();
  subscriptions.unsubscribePowerMonitor?.();
  subscriptions.unsubscribePowerMonitor = null;
  subscriptions.unsubscribeAiRefused?.();
  subscriptions.unsubscribeAiRefused = null;
  subscriptions.unsubscribeAiChange?.();
  subscriptions.unsubscribeAiChange = null;
  subscriptions.unsubscribeStore?.();
  subscriptions.unsubscribeStore = null;
  subscriptions.unsubscribeActivity?.();
  subscriptions.unsubscribeActivity = null;
  releasePowerSaveBlocker();

  const run = cycle.activeRun;
  cycle.activeRun = null;
  if (run) {
    run.stopRequested = true;
    run.paused = false;
    run.controller.abort();
    wakePauseWaiters(run);
    if (run.pausedActivityByScheduler) {
      run.pausedActivityByScheduler = false;
      try {
        activityControlStore.save({
          paused: false,
          pausedAt: null,
          reason: null,
        });
      } catch {
        // Store may already be closing during forced teardown.
      }
    }
    try {
      deps.search.stop();
    } catch {
      // Best-effort synchronous teardown.
    }
    try {
      dailyRunStore.finishCycle(run.cycleId, {
        status: "stopped",
        finishedAtMs: now(),
        error: "Stopped when Nestor closed.",
      });
    } catch {
      // Store may already be closing during forced teardown.
    }
  }
  listeners.clear();
}

export function bindLifecycleOperations(
  resources: Pick<
    SchedulerResources,
    | "life"
    | "now"
    | "dailyRunStore"
    | "subscriptions"
    | "deps"
    | "aiAccess"
    | "activityControlStore"
    | "cycle"
    | "store"
    | "listeners"
  >,
  operations: () => Pick<
    SchedulerBindings,
    | "clearStaleSuspendPauseSync"
    | "handlePowerSuspend"
    | "handlePowerResume"
    | "handleAiAccessRefused"
    | "handleAiAccessChange"
    | "syncApplyingActivity"
    | "emitState"
    | "pauseApplications"
    | "armTimer"
    | "handleDueCheck"
    | "buildState"
    | "resumeActiveRun"
    | "launchCycle"
    | "pauseActiveRun"
    | "stopActiveRun"
    | "clearScheduledTimer"
    | "releasePowerSaveBlocker"
  >,
) {
  return {
    start: bindSchedulerOperation(start, () => ({
      life: resources.life,
      now: resources.now,
      dailyRunStore: resources.dailyRunStore,
      clearStaleSuspendPauseSync: operations().clearStaleSuspendPauseSync,
      subscriptions: resources.subscriptions,
      deps: resources.deps,
      handlePowerSuspend: operations().handlePowerSuspend,
      handlePowerResume: operations().handlePowerResume,
      aiAccess: resources.aiAccess,
      handleAiAccessRefused: operations().handleAiAccessRefused,
      handleAiAccessChange: operations().handleAiAccessChange,
      activityControlStore: resources.activityControlStore,
      cycle: resources.cycle,
      syncApplyingActivity: operations().syncApplyingActivity,
      emitState: operations().emitState,
      pauseApplications: operations().pauseApplications,
      wakePauseWaiters,
      store: resources.store,
      armTimer: operations().armTimer,
      handleDueCheck: operations().handleDueCheck,
    })),
    getState: bindSchedulerOperation(getState, () => ({
      buildState: operations().buildState,
    })),
    action: bindSchedulerOperation(action, () => ({
      life: resources.life,
      buildState: operations().buildState,
      deps: resources.deps,
      aiAccess: resources.aiAccess,
      cycle: resources.cycle,
      resumeActiveRun: operations().resumeActiveRun,
      clearStaleSuspendPauseSync: operations().clearStaleSuspendPauseSync,
      dailyRunStore: resources.dailyRunStore,
      now: resources.now,
      launchCycle: operations().launchCycle,
      armTimer: operations().armTimer,
      pauseActiveRun: operations().pauseActiveRun,
      stopActiveRun: operations().stopActiveRun,
    })),
    whenIdle: bindSchedulerOperation(whenIdle, () => ({
      cycle: resources.cycle,
    })),
    dispose: bindSchedulerOperation(dispose, () => ({
      life: resources.life,
      clearScheduledTimer: operations().clearScheduledTimer,
      subscriptions: resources.subscriptions,
      releasePowerSaveBlocker: operations().releasePowerSaveBlocker,
      cycle: resources.cycle,
      wakePauseWaiters,
      activityControlStore: resources.activityControlStore,
      deps: resources.deps,
      dailyRunStore: resources.dailyRunStore,
      now: resources.now,
      listeners: resources.listeners,
    })),
  };
}
