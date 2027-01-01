import type {
  DailyRunSchedulerDeps,
  DailyRunScheduler,
  SchedulerLifeState,
  SchedulerTimerState,
  SchedulerPowerState,
  SchedulerCycleState,
  SchedulerSubscriptionsState,
} from "./lifecycle/scheduler-state";
import {
  createDailyRunStore,
  createPreferencesStore,
  createActivityControlStore,
  createJobSitesStore,
} from "@nestor/db/job-store";
import { createApplicationStore } from "@nestor/db/applications";
import { APP_AI_ACCESS } from "../shared/ai-access-watch";
import type { DailyRunState } from "@nestor/contracts";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "./lifecycle/scheduler-bindings";
import { bindSettingsOperations } from "./lifecycle/scheduler-settings";
import { bindActivityControlOperations } from "./lifecycle/scheduler-activity-control";
import { bindPowerOperations } from "./lifecycle/scheduler-power";
import { bindScheduleOperations } from "./lifecycle/scheduler-schedule";
import { bindProgressOperations } from "./cycle/scheduler-progress";
import { bindPausingOperations } from "./lifecycle/scheduler-pausing";
import { bindSearchPhaseOperations } from "./search/scheduler-search-phase";
import { bindApplicationPhaseOperations } from "./cycle/scheduler-application-phase";
import { bindCycleOperations } from "./cycle/scheduler-cycle";
import { bindLifecycleOperations } from "./cycle/scheduler-lifecycle";

export function createDailyRunScheduler(
  deps: DailyRunSchedulerDeps,
): DailyRunScheduler {
  const { store } = deps;
  const dailyRunStore = deps.dailyRunStore ?? createDailyRunStore(store);
  const applications = deps.applications ?? createApplicationStore(store);
  const preferences = createPreferencesStore(store);
  const activityControlStore = createActivityControlStore(store);
  const sitesStore = createJobSitesStore(store);
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? defaultSetTimer;
  const clearTimer = deps.clearTimer ?? clearTimeout;
  const aiAccess = deps.aiAccess ?? APP_AI_ACCESS;
  const listeners = new Set<(state: DailyRunState) => void>();
  if (deps.onStateChange) listeners.add(deps.onStateChange);
  const life: SchedulerLifeState = { started: false, disposed: false };
  const timer: SchedulerTimerState = {
    timerHandle: null,
    dueCheckInFlight: false,
  };
  const power: SchedulerPowerState = { blockerId: null };
  const cycle: SchedulerCycleState = { activeRun: null };
  const subscriptions: SchedulerSubscriptionsState = {
    unsubscribePowerMonitor: null,
    unsubscribeStore: null,
    unsubscribeActivity: null,
    unsubscribeAiRefused: null,
    unsubscribeAiChange: null,
  };
  const resources: SchedulerResources = {
    deps,
    store,
    dailyRunStore,
    applications,
    preferences,
    activityControlStore,
    sitesStore,
    now,
    setTimer,
    clearTimer,
    aiAccess,
    listeners,
    life,
    timer,
    power,
    cycle,
    subscriptions,
  };
  const operations: SchedulerBindings = {
    ...bindSettingsOperations(resources, () => operations),
    ...bindActivityControlOperations(resources, () => operations),
    ...bindPowerOperations(resources, () => operations),
    ...bindScheduleOperations(resources, () => operations),
    ...bindProgressOperations(resources, () => operations),
    ...bindPausingOperations(resources, () => operations),
    ...bindSearchPhaseOperations(resources, () => operations),
    ...bindApplicationPhaseOperations(resources, () => operations),
    ...bindCycleOperations(resources, () => operations),
    ...bindLifecycleOperations(resources, () => operations),
  };
  const { start, getState, update, action, onStateChange, whenIdle, dispose } =
    operations;
  return { start, getState, update, action, onStateChange, whenIdle, dispose };
}

function defaultSetTimer(
  fn: () => void,
  ms: number,
): ReturnType<typeof setTimeout> {
  const handle = setTimeout(fn, ms);
  handle.unref?.();
  return handle;
}

export { startOfLocalDayMs } from "./cycle/scheduler-slots";

export {
  type DailyRunPowerMonitor,
  type DailyRunPowerSaveBlocker,
  type DailyRunScheduler,
} from "./lifecycle/scheduler-state";
