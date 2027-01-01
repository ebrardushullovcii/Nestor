import type {
  SchedulerTimerState,
  DailyRunSchedulerDeps,
  SchedulerOperations,
  SchedulerLifeState,
  SchedulerCycleState,
} from "./scheduler-state";
import type { DailyRunStore } from "@nestor/db/job-store";
import { computeNextDailySlotMs } from "../cycle/scheduler-slots";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import { isSchedulerSuspendPause } from "./scheduler-power";
import {
  type UpdateDailyRunInput,
  type DailyRunState,
  UpdateDailyRunInputSchema,
} from "@nestor/contracts";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "./scheduler-bindings";
import { bindSchedulerOperation } from "../cycle/scheduler-operation";

/** Max timer wait so DST / wall-clock jumps are re-evaluated without spinning. */
const MAX_TIMER_SLICE_MS = 60 * 60 * 1000;

function clearScheduledTimer({
  timer,
  clearTimer,
}: {
  timer: SchedulerTimerState;
  clearTimer: NonNullable<DailyRunSchedulerDeps["clearTimer"]>;
}): void {
  if (timer.timerHandle !== null) {
    clearTimer(timer.timerHandle);
    timer.timerHandle = null;
  }
}

function armTimer({
  clearScheduledTimer,
  life,
  dailyRunStore,
  now,
  timer,
  setTimer,
  handleDueCheck,
}: {
  clearScheduledTimer: SchedulerOperations["clearScheduledTimer"];
  life: SchedulerLifeState;
  dailyRunStore: DailyRunStore;
  now: () => number;
  timer: SchedulerTimerState;
  setTimer: NonNullable<DailyRunSchedulerDeps["setTimer"]>;
  handleDueCheck: SchedulerOperations["handleDueCheck"];
}): void {
  clearScheduledTimer();
  if (life.disposed || !life.started) return;
  let raw: ReturnType<DailyRunStore["readScheduleRaw"]>;
  try {
    raw = dailyRunStore.readScheduleRaw();
  } catch {
    return;
  }
  if (!raw.schedule.enabled) return;
  const currentNow = now();
  let nextRunAtMs = raw.nextRunAtMs;
  if (nextRunAtMs === null) {
    nextRunAtMs = computeNextDailySlotMs(currentNow, raw.schedule.timeLocal);
    dailyRunStore.saveSchedule({ nextRunAtMs }, currentNow);
  }
  const delayMs = Math.max(
    0,
    Math.min(nextRunAtMs - currentNow, MAX_TIMER_SLICE_MS),
  );
  timer.timerHandle = setTimer(() => {
    timer.timerHandle = null;
    void handleDueCheck("scheduled");
  }, delayMs);
}

async function handleDueCheck(
  {
    life,
    timer,
    dailyRunStore,
    now,
    armTimer,
    emitState,
    cycle,
    readActivityControl,
    setActivityControl,
    deps,
    aiAccess,
    launchCycle,
  }: {
    life: SchedulerLifeState;
    timer: SchedulerTimerState;
    dailyRunStore: DailyRunStore;
    now: () => number;
    armTimer: SchedulerOperations["armTimer"];
    emitState: SchedulerOperations["emitState"];
    cycle: SchedulerCycleState;
    readActivityControl: SchedulerOperations["readActivityControl"];
    setActivityControl: SchedulerOperations["setActivityControl"];
    deps: DailyRunSchedulerDeps;
    aiAccess: AiAccessWatch;
    launchCycle: SchedulerOperations["launchCycle"];
  },
  trigger: "scheduled" | "catch_up",
): Promise<void> {
  if (life.disposed || !life.started || timer.dueCheckInFlight) return;
  timer.dueCheckInFlight = true;
  try {
    let raw: ReturnType<DailyRunStore["readScheduleRaw"]>;
    try {
      raw = dailyRunStore.readScheduleRaw();
    } catch {
      return;
    }
    if (!raw.schedule.enabled) return;

    const currentNow = now();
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
      emitState();
      return;
    }

    if (currentNow < raw.nextRunAtMs) {
      armTimer();
      return;
    }

    // Missed or due slot: always advance to strictly next future slot so
    // multiple missed days/ticks coalesce into at most ONE run and never stack.
    const nextFutureSlotMs = computeNextDailySlotMs(
      currentNow,
      raw.schedule.timeLocal,
    );

    if (cycle.activeRun !== null) {
      // Already running at the next slot: advance nextRunAt and let current cycle continue.
      dailyRunStore.saveSchedule({ nextRunAtMs: nextFutureSlotMs }, currentNow);
      armTimer();
      emitState();
      return;
    }

    let control = await readActivityControl().catch(() => null);
    if (
      control &&
      isSchedulerSuspendPause(control) &&
      cycle.activeRun === null
    ) {
      await setActivityControl({ paused: false }).catch(() => undefined);
      await Promise.resolve(deps.wakeApplications?.()).catch(() => undefined);
      control = await readActivityControl().catch(() => null);
    }
    const browserClosed = deps.isBrowserClosedByPerson
      ? await Promise.resolve(deps.isBrowserClosedByPerson()).catch(() => false)
      : false;
    if (life.disposed || cycle.activeRun !== null) return;
    const { skip, aiReadyForScheduledProbe } = assessScheduledAiAccess(
      aiAccess,
      currentNow,
      control,
      browserClosed,
    );
    if (skip) {
      // Respect the person's global pause, deliberate browser close, or an
      // active AI account block whose reset window has not elapsed yet;
      // advance slot without starting doomed work.
      dailyRunStore.saveSchedule({ nextRunAtMs: nextFutureSlotMs }, currentNow);
      armTimer();
      emitState();
      return;
    }
    if (aiReadyForScheduledProbe) {
      // The known quota reset / retry window has elapsed: let the scheduled
      // run probe recovery so a stale block never suppresses future slots.
      aiAccess.letCallsThrough();
    }

    launchCycle(trigger, nextFutureSlotMs);
    armTimer();
  } finally {
    timer.dueCheckInFlight = false;
  }
}

function update(
  {
    now,
    dailyRunStore,
    armTimer,
    buildState,
    emitState,
  }: {
    now: () => number;
    dailyRunStore: DailyRunStore;
    armTimer: SchedulerOperations["armTimer"];
    buildState: SchedulerOperations["buildState"];
    emitState: SchedulerOperations["emitState"];
  },
  input: UpdateDailyRunInput,
): DailyRunState {
  const parsed = UpdateDailyRunInputSchema.parse(input);
  const currentNow = now();
  const raw = dailyRunStore.readScheduleRaw();
  const nextEnabled = parsed.enabled ?? raw.schedule.enabled;
  const nextTimeLocal = parsed.timeLocal ?? raw.schedule.timeLocal;
  const nextCadence = parsed.cadence ?? raw.schedule.cadence;
  const nextDailySendCap =
    parsed.dailySendCap !== undefined
      ? parsed.dailySendCap
      : raw.schedule.dailySendCap;
  const nextMinFit =
    parsed.minFit !== undefined ? parsed.minFit : raw.schedule.minFit;
  const nextPostedWithin = parsed.postedWithin ?? raw.schedule.postedWithin;

  let nextRunAtMs = raw.nextRunAtMs;
  if (!nextEnabled) {
    nextRunAtMs = null;
  } else if (
    !raw.schedule.enabled ||
    parsed.timeLocal !== undefined ||
    raw.nextRunAtMs === null ||
    raw.nextRunAtMs <= currentNow
  ) {
    nextRunAtMs = computeNextDailySlotMs(currentNow, nextTimeLocal);
  }

  dailyRunStore.saveSchedule(
    {
      enabled: nextEnabled,
      cadence: nextCadence,
      timeLocal: nextTimeLocal,
      dailySendCap: nextDailySendCap,
      minFit: nextMinFit,
      postedWithin: nextPostedWithin,
      nextRunAtMs,
    },
    currentNow,
  );
  armTimer();
  const state = buildState();
  emitState();
  return state;
}

function assessScheduledAiAccess(
  aiAccess: AiAccessWatch,
  currentNow: number,
  control: Awaited<
    ReturnType<SchedulerOperations["readActivityControl"]>
  > | null,
  browserClosed: boolean,
) {
  const aiBlocked = aiAccess.status() === "blocked";
  const aiBlockedUntilMs = aiBlocked
    ? (aiAccess.nextRetryAtMs?.() ?? null)
    : null;
  const aiReadyForScheduledProbe =
    aiBlocked && aiBlockedUntilMs !== null && currentNow >= aiBlockedUntilMs;
  const skip =
    control?.paused ||
    browserClosed ||
    (aiBlocked && !aiReadyForScheduledProbe);
  return { skip, aiReadyForScheduledProbe };
}

export function bindScheduleOperations(
  resources: Pick<
    SchedulerResources,
    | "timer"
    | "clearTimer"
    | "life"
    | "dailyRunStore"
    | "now"
    | "setTimer"
    | "cycle"
    | "deps"
    | "aiAccess"
  >,
  operations: () => Pick<
    SchedulerBindings,
    | "clearScheduledTimer"
    | "handleDueCheck"
    | "armTimer"
    | "emitState"
    | "readActivityControl"
    | "setActivityControl"
    | "launchCycle"
    | "buildState"
  >,
) {
  return {
    clearScheduledTimer: bindSchedulerOperation(clearScheduledTimer, () => ({
      timer: resources.timer,
      clearTimer: resources.clearTimer,
    })),
    armTimer: bindSchedulerOperation(armTimer, () => ({
      clearScheduledTimer: operations().clearScheduledTimer,
      life: resources.life,
      dailyRunStore: resources.dailyRunStore,
      now: resources.now,
      timer: resources.timer,
      setTimer: resources.setTimer,
      handleDueCheck: operations().handleDueCheck,
    })),
    handleDueCheck: bindSchedulerOperation(handleDueCheck, () => ({
      life: resources.life,
      timer: resources.timer,
      dailyRunStore: resources.dailyRunStore,
      now: resources.now,
      armTimer: operations().armTimer,
      emitState: operations().emitState,
      cycle: resources.cycle,
      readActivityControl: operations().readActivityControl,
      setActivityControl: operations().setActivityControl,
      deps: resources.deps,
      aiAccess: resources.aiAccess,
      launchCycle: operations().launchCycle,
    })),
    update: bindSchedulerOperation(update, () => ({
      now: resources.now,
      dailyRunStore: resources.dailyRunStore,
      armTimer: operations().armTimer,
      buildState: operations().buildState,
      emitState: operations().emitState,
    })),
  };
}
