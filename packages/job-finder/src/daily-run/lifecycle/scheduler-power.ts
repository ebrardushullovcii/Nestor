import type { JobFinderActivityControl } from "@nestor/contracts";
import type {
  SchedulerLifeState,
  SchedulerPowerState,
  DailyRunSchedulerDeps,
  SchedulerCycleState,
  SchedulerOperations,
} from "./scheduler-state";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "./scheduler-bindings";
import { bindSchedulerOperation } from "../cycle/scheduler-operation";

export const SUSPEND_PAUSE_REASON = "Paused while computer slept.";

export function isSchedulerSuspendPause(
  control: JobFinderActivityControl,
): boolean {
  return (
    control.paused &&
    control.reason === SUSPEND_PAUSE_REASON &&
    (control.pauseBehavior === "finish_current" ||
      control.pauseBehavior === undefined)
  );
}

function acquirePowerSaveBlocker({
  life,
  power,
  deps,
}: {
  life: SchedulerLifeState;
  power: SchedulerPowerState;
  deps: DailyRunSchedulerDeps;
}): void {
  if (life.disposed || power.blockerId !== null || !deps.powerSaveBlocker)
    return;
  power.blockerId = deps.powerSaveBlocker.acquire();
}

function releasePowerSaveBlocker({
  power,
  deps,
}: {
  power: SchedulerPowerState;
  deps: DailyRunSchedulerDeps;
}): void {
  if (power.blockerId === null) return;
  const id = power.blockerId;
  power.blockerId = null;
  try {
    deps.powerSaveBlocker?.release(id);
  } catch {
    // Idempotent teardown; never block shutdown if Electron already released it.
  }
}

function handlePowerSuspend({
  life,
  cycle,
  pauseActiveRun,
}: {
  life: SchedulerLifeState;
  cycle: SchedulerCycleState;
  pauseActiveRun: SchedulerOperations["pauseActiveRun"];
}): void {
  if (life.disposed) return;
  if (cycle.activeRun && !cycle.activeRun.stopRequested) {
    void pauseActiveRun(SUSPEND_PAUSE_REASON, "suspend");
  }
}

function handlePowerResume({
  life,
  cycle,
  resumeActiveRun,
  handleDueCheck,
}: {
  life: SchedulerLifeState;
  cycle: SchedulerCycleState;
  resumeActiveRun: SchedulerOperations["resumeActiveRun"];
  handleDueCheck: SchedulerOperations["handleDueCheck"];
}): void {
  if (life.disposed) return;
  if (cycle.activeRun) {
    if (cycle.activeRun.paused && cycle.activeRun.pausedBySuspend) {
      void resumeActiveRun("suspend");
    } else {
      // Still running (or manually/AI-account paused): advance nextRunAt if elapsed without stacking.
      void handleDueCheck("catch_up");
    }
    return;
  }
  void handleDueCheck("catch_up");
}

export function bindPowerOperations(
  resources: Pick<SchedulerResources, "life" | "power" | "deps" | "cycle">,
  operations: () => Pick<
    SchedulerBindings,
    "pauseActiveRun" | "resumeActiveRun" | "handleDueCheck"
  >,
) {
  return {
    acquirePowerSaveBlocker: bindSchedulerOperation(
      acquirePowerSaveBlocker,
      () => ({
        life: resources.life,
        power: resources.power,
        deps: resources.deps,
      }),
    ),
    releasePowerSaveBlocker: bindSchedulerOperation(
      releasePowerSaveBlocker,
      () => ({
        power: resources.power,
        deps: resources.deps,
      }),
    ),
    handlePowerSuspend: bindSchedulerOperation(handlePowerSuspend, () => ({
      life: resources.life,
      cycle: resources.cycle,
      pauseActiveRun: operations().pauseActiveRun,
    })),
    handlePowerResume: bindSchedulerOperation(handlePowerResume, () => ({
      life: resources.life,
      cycle: resources.cycle,
      resumeActiveRun: operations().resumeActiveRun,
      handleDueCheck: operations().handleDueCheck,
    })),
  };
}
