import type {
  DailyRunSchedulerDeps,
  SchedulerOperations,
  ActiveRun,
  SchedulerCycleState,
  SchedulerLifeState,
} from "./scheduler-state";
import type {
  createActivityControlStore,
  DailyRunStore,
} from "@nestor/db/job-store";
import type { JobFinderActivityControl } from "@nestor/contracts";
import { isSchedulerSuspendPause } from "./scheduler-power";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "./scheduler-bindings";
import { bindSchedulerOperation } from "../cycle/scheduler-operation";

async function readActivityControl({
  deps,
  activityControlStore,
}: {
  deps: DailyRunSchedulerDeps;
  activityControlStore: ReturnType<typeof createActivityControlStore>;
}): Promise<JobFinderActivityControl> {
  return deps.readActivityControl
    ? await deps.readActivityControl()
    : activityControlStore.read();
}

async function setActivityControl(
  {
    deps,
    activityControlStore,
    now,
  }: {
    deps: DailyRunSchedulerDeps;
    activityControlStore: ReturnType<typeof createActivityControlStore>;
    now: () => number;
  },
  input: {
    paused: boolean;
    pauseBehavior?: "finish_current";
    reason?: string | null;
  },
): Promise<void> {
  if (deps.setActivityControl) {
    await deps.setActivityControl(input);
    return;
  }
  activityControlStore.save({
    paused: input.paused,
    pausedAt: input.paused ? new Date(now()).toISOString() : null,
    reason: input.paused ? (input.reason ?? null) : null,
    ...(input.paused
      ? { pauseBehavior: input.pauseBehavior ?? "finish_current" }
      : {}),
  });
}

// Global activity control belongs to the application queue. Mirror it
// while applying without giving Daily ownership of another caller's pause.
function syncApplyingActivity(
  {
    activityControlStore,
    releasePowerSaveBlocker,
    acquirePowerSaveBlocker,
    dailyRunStore,
  }: {
    activityControlStore: ReturnType<typeof createActivityControlStore>;
    releasePowerSaveBlocker: SchedulerOperations["releasePowerSaveBlocker"];
    acquirePowerSaveBlocker: SchedulerOperations["acquirePowerSaveBlocker"];
    dailyRunStore: DailyRunStore;
  },
  run: ActiveRun,
): void {
  const control = activityControlStore.read();
  run.activityPauseReason = control.paused
    ? control.reason ||
      "Background work is paused. Resume it in Browser, here or with the assistant, wherever you paused it."
    : null;
  if (run.paused) return;
  if (control.paused) releasePowerSaveBlocker();
  else acquirePowerSaveBlocker();
  dailyRunStore.updateCycle(
    run.cycleId,
    control.paused
      ? { status: "paused", phase: "paused" }
      : { status: "running", phase: "applying" },
  );
}

function readActivityControlStoreSafe({
  activityControlStore,
}: {
  activityControlStore: ReturnType<typeof createActivityControlStore>;
}): JobFinderActivityControl | null {
  try {
    return activityControlStore.read();
  } catch {
    return null;
  }
}

function clearStaleSuspendPauseSync({
  cycle,
  life,
  readActivityControlStoreSafe,
  activityControlStore,
  deps,
}: {
  cycle: SchedulerCycleState;
  life: SchedulerLifeState;
  readActivityControlStoreSafe: SchedulerOperations["readActivityControlStoreSafe"];
  activityControlStore: ReturnType<typeof createActivityControlStore>;
  deps: DailyRunSchedulerDeps;
}): boolean {
  if (cycle.activeRun !== null || life.disposed) return false;
  const saved = readActivityControlStoreSafe();
  if (!saved || !isSchedulerSuspendPause(saved)) return false;
  try {
    activityControlStore.save({
      paused: false,
      pausedAt: null,
      reason: null,
    });
  } catch {
    return false;
  }
  void Promise.resolve(deps.wakeApplications?.()).catch(() => undefined);
  return true;
}

async function releaseOwnedActivityPause(
  {
    life,
    activityControlStore,
    setActivityControl,
    deps,
  }: {
    life: SchedulerLifeState;
    activityControlStore: ReturnType<typeof createActivityControlStore>;
    setActivityControl: SchedulerOperations["setActivityControl"];
    deps: DailyRunSchedulerDeps;
  },
  run: ActiveRun,
): Promise<void> {
  run.pausedActivityByScheduler = false;
  if (life.disposed) {
    try {
      activityControlStore.save({
        paused: false,
        pausedAt: null,
        reason: null,
      });
    } catch {
      // Store may already be closing during forced teardown.
    }
    return;
  }
  await setActivityControl({ paused: false }).catch(() => undefined);
  await Promise.resolve(deps.wakeApplications?.()).catch(() => undefined);
}

async function relabelSchedulerActivityPause(
  {
    deps,
    readActivityControl,
    readActivityControlStoreSafe,
    life,
    setActivityControl,
    releaseOwnedActivityPause,
  }: {
    deps: DailyRunSchedulerDeps;
    readActivityControl: SchedulerOperations["readActivityControl"];
    readActivityControlStoreSafe: SchedulerOperations["readActivityControlStoreSafe"];
    life: SchedulerLifeState;
    setActivityControl: SchedulerOperations["setActivityControl"];
    releaseOwnedActivityPause: SchedulerOperations["releaseOwnedActivityPause"];
  },
  run: ActiveRun,
  expectedReason: string,
  nextReason: string,
): Promise<void> {
  const current = deps.readActivityControl
    ? await readActivityControl().catch(() => null)
    : readActivityControlStoreSafe();
  if (
    !current ||
    !current.paused ||
    current.reason !== expectedReason ||
    !run.paused ||
    life.disposed ||
    run.stopRequested
  ) {
    return;
  }
  await setActivityControl({
    paused: true,
    pauseBehavior: "finish_current",
    reason: nextReason,
  }).catch(() => undefined);
  const saved = readActivityControlStoreSafe();
  if (!saved) return;
  const ownedByUs =
    saved.paused &&
    saved.reason === nextReason &&
    saved.pauseBehavior === "finish_current";
  if (life.disposed || run.stopRequested || !run.paused) {
    if (ownedByUs) await releaseOwnedActivityPause(run);
    return;
  }
  run.pausedActivityByScheduler = ownedByUs;
}

async function pauseApplications(
  {
    deps,
    readActivityControl,
    readActivityControlStoreSafe,
    life,
    setActivityControl,
    releaseOwnedActivityPause,
    relabelSchedulerActivityPause,
  }: {
    deps: DailyRunSchedulerDeps;
    readActivityControl: SchedulerOperations["readActivityControl"];
    readActivityControlStoreSafe: SchedulerOperations["readActivityControlStoreSafe"];
    life: SchedulerLifeState;
    setActivityControl: SchedulerOperations["setActivityControl"];
    releaseOwnedActivityPause: SchedulerOperations["releaseOwnedActivityPause"];
    relabelSchedulerActivityPause: SchedulerOperations["relabelSchedulerActivityPause"];
  },
  run: ActiveRun,
  reason: string,
): Promise<void> {
  const current = deps.readActivityControl
    ? await readActivityControl().catch(() => null)
    : readActivityControlStoreSafe();
  if (
    !current ||
    current.paused ||
    !run.paused ||
    life.disposed ||
    run.stopRequested
  )
    return;
  await setActivityControl({
    paused: true,
    pauseBehavior: "finish_current",
    reason,
  }).catch(() => undefined);
  const saved = readActivityControlStoreSafe();
  if (!saved) return;
  const ownedByUs =
    saved.paused &&
    saved.reason === reason &&
    saved.pauseBehavior === "finish_current";
  if (life.disposed || run.stopRequested || !run.paused) {
    if (ownedByUs) await releaseOwnedActivityPause(run);
    return;
  }
  run.pausedActivityByScheduler = ownedByUs;
  if (
    ownedByUs &&
    run.pausedByManual &&
    run.pauseReason &&
    run.pauseReason !== reason
  ) {
    await relabelSchedulerActivityPause(run, reason, run.pauseReason);
  }
}

export function bindActivityControlOperations(
  resources: Pick<
    SchedulerResources,
    "deps" | "activityControlStore" | "now" | "dailyRunStore" | "cycle" | "life"
  >,
  operations: () => Pick<
    SchedulerBindings,
    | "releasePowerSaveBlocker"
    | "acquirePowerSaveBlocker"
    | "readActivityControlStoreSafe"
    | "setActivityControl"
    | "readActivityControl"
    | "releaseOwnedActivityPause"
    | "relabelSchedulerActivityPause"
  >,
) {
  return {
    readActivityControl: bindSchedulerOperation(readActivityControl, () => ({
      deps: resources.deps,
      activityControlStore: resources.activityControlStore,
    })),
    setActivityControl: bindSchedulerOperation(setActivityControl, () => ({
      deps: resources.deps,
      activityControlStore: resources.activityControlStore,
      now: resources.now,
    })),
    syncApplyingActivity: bindSchedulerOperation(syncApplyingActivity, () => ({
      activityControlStore: resources.activityControlStore,
      releasePowerSaveBlocker: operations().releasePowerSaveBlocker,
      acquirePowerSaveBlocker: operations().acquirePowerSaveBlocker,
      dailyRunStore: resources.dailyRunStore,
    })),
    readActivityControlStoreSafe: bindSchedulerOperation(
      readActivityControlStoreSafe,
      () => ({
        activityControlStore: resources.activityControlStore,
      }),
    ),
    clearStaleSuspendPauseSync: bindSchedulerOperation(
      clearStaleSuspendPauseSync,
      () => ({
        cycle: resources.cycle,
        life: resources.life,
        readActivityControlStoreSafe: operations().readActivityControlStoreSafe,
        activityControlStore: resources.activityControlStore,
        deps: resources.deps,
      }),
    ),
    releaseOwnedActivityPause: bindSchedulerOperation(
      releaseOwnedActivityPause,
      () => ({
        life: resources.life,
        activityControlStore: resources.activityControlStore,
        setActivityControl: operations().setActivityControl,
        deps: resources.deps,
      }),
    ),
    relabelSchedulerActivityPause: bindSchedulerOperation(
      relabelSchedulerActivityPause,
      () => ({
        deps: resources.deps,
        readActivityControl: operations().readActivityControl,
        readActivityControlStoreSafe: operations().readActivityControlStoreSafe,
        life: resources.life,
        setActivityControl: operations().setActivityControl,
        releaseOwnedActivityPause: operations().releaseOwnedActivityPause,
      }),
    ),
    pauseApplications: bindSchedulerOperation(pauseApplications, () => ({
      deps: resources.deps,
      readActivityControl: operations().readActivityControl,
      readActivityControlStoreSafe: operations().readActivityControlStoreSafe,
      life: resources.life,
      setActivityControl: operations().setActivityControl,
      releaseOwnedActivityPause: operations().releaseOwnedActivityPause,
      relabelSchedulerActivityPause: operations().relabelSchedulerActivityPause,
    })),
  };
}
