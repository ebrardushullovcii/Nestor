import type { JobStore, DailyRunStore } from "@nestor/db/job-store";
import {
  type DailyRunCycle,
  type DailyRunState,
  DailyRunStateSchema,
  type DailyRunPhase,
} from "@nestor/contracts";
import type {
  SchedulerOperations,
  SchedulerCycleState,
  SchedulerLifeState,
  ActiveRun,
} from "../lifecycle/scheduler-state";
import { startOfLocalDayMs } from "./scheduler-slots";
import type { ApplicationStore } from "@nestor/db/applications";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "../lifecycle/scheduler-bindings";
import { bindSchedulerOperation } from "./scheduler-operation";

function readScoringRemainingSync(
  { store }: { store: JobStore },
  activeCycle: DailyRunCycle | null,
): number | undefined {
  if (activeCycle?.phase !== "scoring") return undefined;
  try {
    return store.fitCounts().checking;
  } catch {
    return undefined;
  }
}

function buildState({
  dailyRunStore,
  readApplyMode,
  now,
  cycle,
  readScoringRemainingSync,
  readEffectiveMinFitSync,
}: {
  dailyRunStore: DailyRunStore;
  readApplyMode: SchedulerOperations["readApplyMode"];
  now: () => number;
  cycle: SchedulerCycleState;
  readScoringRemainingSync: SchedulerOperations["readScoringRemainingSync"];
  readEffectiveMinFitSync: SchedulerOperations["readEffectiveMinFitSync"];
}): DailyRunState {
  const schedule = dailyRunStore.readSchedule();
  const activeCycle = dailyRunStore.getActiveCycle();
  const lastCycle = dailyRunStore.getLastCycle();
  const applyMode = readApplyMode();
  // Report the same usage the cap check uses, including this run's forms.
  const { sent: sentToday, held: heldToday } = dailyRunStore.dailySendUsage(
    startOfLocalDayMs(now()),
    cycle.activeRun && applyMode !== "autonomous_submit"
      ? [...cycle.activeRun.cycleJobIds]
      : [],
  );
  const paused = cycle.activeRun
    ? cycle.activeRun.paused || cycle.activeRun.activityPauseReason !== null
    : activeCycle?.status === "paused";
  const pauseReason =
    cycle.activeRun?.pauseReason ??
    cycle.activeRun?.activityPauseReason ??
    null;
  const scoringRemaining = readScoringRemainingSync(activeCycle);
  return DailyRunStateSchema.parse({
    schedule,
    activeCycle,
    lastCycle,
    sentToday,
    heldToday,
    applyMode,
    effectiveMinFit: readEffectiveMinFitSync(schedule.minFit),
    ...(scoringRemaining !== undefined ? { scoringRemaining } : {}),
    paused,
    pauseReason,
  });
}

function emitState({
  life,
  buildState,
  listeners,
}: {
  life: SchedulerLifeState;
  buildState: SchedulerOperations["buildState"];
  listeners: Set<(state: DailyRunState) => void>;
}): void {
  if (life.disposed) return;
  let snapshot: DailyRunState;
  try {
    snapshot = buildState();
  } catch {
    return;
  }
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // Isolate subscriber errors.
    }
  }
}

function refreshCycleApplicationCounters(
  {
    life,
    applications,
    dailyRunStore,
  }: {
    life: SchedulerLifeState;
    applications: ApplicationStore;
    dailyRunStore: DailyRunStore;
  },
  run: ActiveRun,
): void {
  if (life.disposed) return;
  const ids = [...run.cycleJobIds];
  const rows = ids.length > 0 ? applications.forJobs(ids) : [];
  let sentCount = 0;
  let needsYouCount = 0;
  for (const row of rows) {
    if (row.state === "submitted") sentCount += 1;
    else if (
      row.state === "needs_you" ||
      row.state === "blocked" ||
      row.state === "uncertain"
    ) {
      needsYouCount += 1;
    }
  }
  dailyRunStore.updateCycle(run.cycleId, {
    shortlistedCount: run.shortlistedCount,
    appliedCount: run.cycleJobIds.size,
    sentCount,
    needsYouCount,
    skippedBlockedEmployersCount: run.skippedBlockedEmployersCount,
    skippedCapCount: run.skippedCapCount,
  });
}

function setPhase(
  {
    life,
    syncApplyingActivity,
    dailyRunStore,
    emitState,
  }: {
    life: SchedulerLifeState;
    syncApplyingActivity: SchedulerOperations["syncApplyingActivity"];
    dailyRunStore: DailyRunStore;
    emitState: SchedulerOperations["emitState"];
  },
  run: ActiveRun,
  phase: DailyRunPhase,
): void {
  if (life.disposed || run.stopRequested) return;
  run.phaseBeforePause = phase;
  if (!run.paused) {
    if (phase === "applying") syncApplyingActivity(run);
    else dailyRunStore.updateCycle(run.cycleId, { status: "running", phase });
    emitState();
  }
}

function onStateChange(
  { listeners }: { listeners: Set<(state: DailyRunState) => void> },
  listener: (state: DailyRunState) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function bindProgressOperations(
  resources: Pick<
    SchedulerResources,
    | "store"
    | "dailyRunStore"
    | "now"
    | "cycle"
    | "life"
    | "listeners"
    | "applications"
  >,
  operations: () => Pick<
    SchedulerBindings,
    | "readApplyMode"
    | "readScoringRemainingSync"
    | "readEffectiveMinFitSync"
    | "buildState"
    | "syncApplyingActivity"
    | "emitState"
  >,
) {
  return {
    readScoringRemainingSync: bindSchedulerOperation(
      readScoringRemainingSync,
      () => ({
        store: resources.store,
      }),
    ),
    buildState: bindSchedulerOperation(buildState, () => ({
      dailyRunStore: resources.dailyRunStore,
      readApplyMode: operations().readApplyMode,
      now: resources.now,
      cycle: resources.cycle,
      readScoringRemainingSync: operations().readScoringRemainingSync,
      readEffectiveMinFitSync: operations().readEffectiveMinFitSync,
    })),
    emitState: bindSchedulerOperation(emitState, () => ({
      life: resources.life,
      buildState: operations().buildState,
      listeners: resources.listeners,
    })),
    refreshCycleApplicationCounters: bindSchedulerOperation(
      refreshCycleApplicationCounters,
      () => ({
        life: resources.life,
        applications: resources.applications,
        dailyRunStore: resources.dailyRunStore,
      }),
    ),
    setPhase: bindSchedulerOperation(setPhase, () => ({
      life: resources.life,
      syncApplyingActivity: operations().syncApplyingActivity,
      dailyRunStore: resources.dailyRunStore,
      emitState: operations().emitState,
    })),
    onStateChange: bindSchedulerOperation(onStateChange, () => ({
      listeners: resources.listeners,
    })),
  };
}
