import type {
  DailyRunSchedulerDeps,
  SchedulerLifeState,
  SchedulerTimerState,
  SchedulerPowerState,
  SchedulerCycleState,
  SchedulerSubscriptionsState,
  SchedulerOperations,
  DailyRunScheduler,
} from "./scheduler-state";
import type {
  createDailyRunStore,
  createPreferencesStore,
  createActivityControlStore,
  createJobSitesStore,
} from "@nestor/db/job-store";
import type { createApplicationStore } from "@nestor/db/applications";
import type { APP_AI_ACCESS } from "../../shared/ai-access-watch";
import type { DailyRunState } from "@nestor/contracts";

export type SchedulerResources = {
  deps: DailyRunSchedulerDeps;
  store: DailyRunSchedulerDeps["store"];
  dailyRunStore: ReturnType<typeof createDailyRunStore>;
  applications: ReturnType<typeof createApplicationStore>;
  preferences: ReturnType<typeof createPreferencesStore>;
  activityControlStore: ReturnType<typeof createActivityControlStore>;
  sitesStore: ReturnType<typeof createJobSitesStore>;
  now: () => number;
  setTimer: NonNullable<DailyRunSchedulerDeps["setTimer"]>;
  clearTimer: NonNullable<DailyRunSchedulerDeps["clearTimer"]>;
  aiAccess: typeof APP_AI_ACCESS;
  listeners: Set<(state: DailyRunState) => void>;
  life: SchedulerLifeState;
  timer: SchedulerTimerState;
  power: SchedulerPowerState;
  cycle: SchedulerCycleState;
  subscriptions: SchedulerSubscriptionsState;
};

export type SchedulerBindings = Omit<
  SchedulerOperations,
  "rejectedSearch" | "wakePauseWaiters" | "isBlockedPreGateDecision"
> &
  DailyRunScheduler;
