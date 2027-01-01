import {
  type SchedulerLifeState,
  type ActiveRun,
  type SchedulerCycleState,
  type DailyRunSchedulerDeps,
  type SchedulerOperations,
  dailyWorkStopped,
} from "./scheduler-state";
import type { DailyRunStore } from "@nestor/db/job-store";
import { SUSPEND_PAUSE_REASON } from "./scheduler-power";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type { AiAccessBlock } from "@nestor/ai-providers/access-state";
import { formatAiAccountPauseReason } from "./scheduler-errors";
import { computeNextDailySlotMs } from "../cycle/scheduler-slots";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "./scheduler-bindings";
import { bindSchedulerOperation } from "../cycle/scheduler-operation";

async function waitWhilePaused(
  { life }: { life: SchedulerLifeState },
  run: ActiveRun,
): Promise<void> {
  while (
    (run.paused || run.activityPauseReason !== null) &&
    !run.stopRequested &&
    !life.disposed
  ) {
    await new Promise<void>((resolve) => {
      run.resumeWaiters.push(resolve);
    });
  }
}

export function wakePauseWaiters(run: ActiveRun): void {
  const waiters = run.resumeWaiters.splice(0, run.resumeWaiters.length);
  for (const resolve of waiters) resolve();
}

async function waitForCondition(
  { life }: { life: SchedulerLifeState },
  run: ActiveRun,
  isDone: () => boolean,
  subscribe: (notify: () => void) => () => void,
): Promise<void> {
  if (isDone() || run.stopRequested || life.disposed) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      run.controller.signal.removeEventListener("abort", finish);
      unsub?.();
      unsub = null;
      resolve();
    };
    const check = () => {
      if (settled) return;
      if (life.disposed || run.stopRequested || isDone()) finish();
    };
    run.controller.signal.addEventListener("abort", finish, { once: true });
    unsub = subscribe(check);
    check();
  });
}

async function pauseActiveRun(
  {
    cycle,
    life,
    deps,
    pauseApplications,
    relabelSchedulerActivityPause,
    emitState,
    releasePowerSaveBlocker,
    dailyRunStore,
  }: {
    cycle: SchedulerCycleState;
    life: SchedulerLifeState;
    deps: DailyRunSchedulerDeps;
    pauseApplications: SchedulerOperations["pauseApplications"];
    relabelSchedulerActivityPause: SchedulerOperations["relabelSchedulerActivityPause"];
    emitState: SchedulerOperations["emitState"];
    releasePowerSaveBlocker: SchedulerOperations["releasePowerSaveBlocker"];
    dailyRunStore: DailyRunStore;
  },
  reason: string,
  source: "manual" | "suspend" | "ai_account",
): Promise<void> {
  const run = cycle.activeRun;
  if (!run || dailyWorkStopped(run, life)) return;
  if (source === "ai_account") run.aiAccountPauseReason = reason;
  if (run.paused) {
    // Never downgrade an explicit manual pause into an auto-resumable pause.
    if (source === "manual") {
      const { wasAiAccountOnly, wasSuspendActivity } = markManualPause(
        run,
        reason,
      );
      if (wasAiAccountOnly && run.phaseBeforePause === "searching") {
        run.searchStoppedByPause = true;
        try {
          deps.search.stop();
        } catch {
          // Best-effort pause of parked search.
        }
      } else if (wasAiAccountOnly && run.phaseBeforePause === "applying") {
        await pauseApplications(run, reason);
      } else if (wasSuspendActivity) {
        await relabelSchedulerActivityPause(run, SUSPEND_PAUSE_REASON, reason);
      }
      emitState();
    } else if (source === "ai_account") {
      run.pausedByAiAccount = true;
      if (!run.pausedByManual) {
        run.pauseReason = reason;
        emitState();
      }
    } else {
      run.pausedBySuspend = true;
    }
    return;
  }
  run.paused = true;
  run.pausedByManual = source === "manual";
  run.pausedBySuspend = source === "suspend";
  run.pausedByAiAccount = source === "ai_account";
  run.pauseReason = reason;
  for (const listener of run.pauseStateListeners) listener();
  releasePowerSaveBlocker();
  dailyRunStore.updateCycle(run.cycleId, {
    status: "paused",
    phase: "paused",
  });

  if (run.phaseBeforePause === "searching" && source !== "ai_account") {
    run.searchStoppedByPause = true;
    try {
      deps.search.stop();
    } catch {
      // Best-effort pause of in-flight search.
    }
  } else if (run.phaseBeforePause === "applying" && source !== "ai_account") {
    // Reserve global activityControl pause for manual/suspend pauses:
    // ApplicationService natively parks on aiAccess.status() === "blocked"
    // while still allowing periodic onAiAccessRecheck recovery probes.
    await pauseApplications(run, reason);
  }
  emitState();
}

async function resumeActiveRun(
  {
    cycle,
    life,
    deps,
    aiAccess,
    emitState,
    dailyRunStore,
    now,
    setActivityControl,
    setPhase,
    acquirePowerSaveBlocker,
    wakePauseWaiters,
    armTimer,
  }: {
    cycle: SchedulerCycleState;
    life: SchedulerLifeState;
    deps: DailyRunSchedulerDeps;
    aiAccess: AiAccessWatch;
    emitState: SchedulerOperations["emitState"];
    dailyRunStore: DailyRunStore;
    now: () => number;
    setActivityControl: SchedulerOperations["setActivityControl"];
    setPhase: SchedulerOperations["setPhase"];
    acquirePowerSaveBlocker: SchedulerOperations["acquirePowerSaveBlocker"];
    wakePauseWaiters: SchedulerOperations["wakePauseWaiters"];
    armTimer: SchedulerOperations["armTimer"];
  },
  trigger: "manual" | "suspend" | "ai_account",
): Promise<void> {
  const run = cycle.activeRun;
  if (!run || !run.paused || run.stopRequested || life.disposed) return;
  if (!clearResumePauseReason({ deps, aiAccess, emitState }, run, trigger))
    return;

  run.paused = false;
  run.pauseReason = null;

  advanceScheduleOnResume(dailyRunStore, now);

  if (run.pausedActivityByScheduler) {
    run.pausedActivityByScheduler = false;
    await setActivityControl({ paused: false }).catch(() => undefined);
  }
  if (life.disposed || run.stopRequested || run.paused) return;
  setPhase(run, run.phaseBeforePause);
  if (run.phaseBeforePause !== "applying") acquirePowerSaveBlocker();
  else if (run.activityPauseReason === null) {
    await deps.wakeApplications?.();
  }
  // Yield one microtask so synchronous aiAccess.onChange subscribers (such as
  // ApplicationService re-queueing quota-failed rows) commit before wave waits
  // re-evaluate.
  await Promise.resolve();
  for (const listener of run.pauseStateListeners) listener();
  wakePauseWaiters(run);
  emitState();
  armTimer();
}

function handleAiAccessRefused(
  {
    life,
    cycle,
    pauseActiveRun,
  }: {
    life: SchedulerLifeState;
    cycle: SchedulerCycleState;
    pauseActiveRun: SchedulerOperations["pauseActiveRun"];
  },
  block: AiAccessBlock,
): void {
  if (life.disposed) return;
  if (cycle.activeRun && !cycle.activeRun.stopRequested) {
    void pauseActiveRun(formatAiAccountPauseReason(block), "ai_account");
  }
}

function handleAiAccessChange(
  {
    life,
    cycle,
    resumeActiveRun,
  }: {
    life: SchedulerLifeState;
    cycle: SchedulerCycleState;
    resumeActiveRun: SchedulerOperations["resumeActiveRun"];
  },
  status: ReturnType<AiAccessWatch["status"]>,
): void {
  if (life.disposed) return;
  if (
    status === "available" &&
    cycle.activeRun?.paused &&
    cycle.activeRun.pausedByAiAccount
  ) {
    void resumeActiveRun("ai_account");
  }
}

function markManualPause(run: ActiveRun, reason: string) {
  const wasAiAccountOnly =
    run.pausedByAiAccount && !run.pausedByManual && !run.pausedBySuspend;
  const wasSuspendActivity =
    run.pausedBySuspend &&
    !run.pausedByManual &&
    run.pausedActivityByScheduler &&
    run.phaseBeforePause === "applying";
  run.pausedByManual = true;
  run.pausedBySuspend = false;
  run.pausedByAiAccount = false;
  run.pauseReason = reason;

  return { wasAiAccountOnly, wasSuspendActivity };
}

function clearResumePauseReason(
  {
    deps,
    aiAccess,
    emitState,
  }: {
    deps: DailyRunSchedulerDeps;
    aiAccess: AiAccessWatch;
    emitState: SchedulerOperations["emitState"];
  },
  run: ActiveRun,
  trigger: "manual" | "suspend" | "ai_account",
) {
  if (trigger === "suspend") {
    if (!run.pausedBySuspend) return false;
    run.pausedBySuspend = false;
    if (run.pausedByManual || run.pausedByAiAccount) return false;
  } else if (trigger === "ai_account") {
    if (!run.pausedByAiAccount) return false;
    run.pausedByAiAccount = false;
    if (run.pausedByManual || run.pausedBySuspend) return false;
  } else {
    deps.onExplicitStart?.();
    const wasAiAccount = run.pausedByAiAccount;
    run.pausedByManual = false;
    run.pausedBySuspend = false;
    run.pausedByAiAccount = false;
    if (wasAiAccount || aiAccess.status() === "blocked") {
      aiAccess.letCallsThrough();
      aiAccess.checkAgain?.();
      // Letting one probe through does not clear a real account block.
      if (
        run.phaseBeforePause === "writing_resumes" &&
        aiAccess.status() === "blocked"
      ) {
        run.pausedByAiAccount = true;
        run.pauseReason =
          run.aiAccountPauseReason ?? "Waiting for the AI account to recover.";
        emitState();
        return false;
      }
    }
  }
  return true;
}

function advanceScheduleOnResume(
  dailyRunStore: DailyRunStore,
  now: () => number,
) {
  // If a scheduled slot elapsed while paused, advance nextRunAt past now so
  // resuming never triggers a stacked catch-up run.
  const raw = dailyRunStore.readScheduleRaw();
  const currentNow = now();
  if (
    raw.schedule.enabled &&
    raw.nextRunAtMs !== null &&
    raw.nextRunAtMs <= currentNow
  ) {
    dailyRunStore.saveSchedule(
      {
        nextRunAtMs: computeNextDailySlotMs(currentNow, raw.schedule.timeLocal),
      },
      currentNow,
    );
  }
}

export function bindPausingOperations(
  resources: Pick<
    SchedulerResources,
    "life" | "cycle" | "deps" | "dailyRunStore" | "aiAccess" | "now"
  >,
  operations: () => Pick<
    SchedulerBindings,
    | "pauseApplications"
    | "relabelSchedulerActivityPause"
    | "emitState"
    | "releasePowerSaveBlocker"
    | "setActivityControl"
    | "setPhase"
    | "acquirePowerSaveBlocker"
    | "armTimer"
    | "pauseActiveRun"
    | "resumeActiveRun"
  >,
) {
  return {
    waitWhilePaused: bindSchedulerOperation(waitWhilePaused, () => ({
      life: resources.life,
    })),
    waitForCondition: bindSchedulerOperation(waitForCondition, () => ({
      life: resources.life,
    })),
    pauseActiveRun: bindSchedulerOperation(pauseActiveRun, () => ({
      cycle: resources.cycle,
      life: resources.life,
      deps: resources.deps,
      pauseApplications: operations().pauseApplications,
      relabelSchedulerActivityPause: operations().relabelSchedulerActivityPause,
      emitState: operations().emitState,
      releasePowerSaveBlocker: operations().releasePowerSaveBlocker,
      dailyRunStore: resources.dailyRunStore,
    })),
    resumeActiveRun: bindSchedulerOperation(resumeActiveRun, () => ({
      cycle: resources.cycle,
      life: resources.life,
      deps: resources.deps,
      aiAccess: resources.aiAccess,
      emitState: operations().emitState,
      dailyRunStore: resources.dailyRunStore,
      now: resources.now,
      setActivityControl: operations().setActivityControl,
      setPhase: operations().setPhase,
      acquirePowerSaveBlocker: operations().acquirePowerSaveBlocker,
      wakePauseWaiters,
      armTimer: operations().armTimer,
    })),
    handleAiAccessRefused: bindSchedulerOperation(
      handleAiAccessRefused,
      () => ({
        life: resources.life,
        cycle: resources.cycle,
        pauseActiveRun: operations().pauseActiveRun,
      }),
    ),
    handleAiAccessChange: bindSchedulerOperation(handleAiAccessChange, () => ({
      life: resources.life,
      cycle: resources.cycle,
      resumeActiveRun: operations().resumeActiveRun,
    })),
  };
}
