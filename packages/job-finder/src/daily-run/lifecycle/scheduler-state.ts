import type {
  JobSearchSettings,
  JobSearchStatus,
  JobFinderSettings,
  JobFinderActivityControl,
  ApplyJobsInput,
  ApplicationApplyMode,
  ApplyJobsQueueResult,
  ApplicationStopCause,
  DailyRunState,
  UpdateDailyRunInput,
  DailyRunActionInput,
  DailyRunTrigger,
  DailyRunPhase,
  DailyRunCycle,
} from "@nestor/contracts";
import type {
  JobStore,
  DailyRunStore,
  DailyRunPreGateDecision,
} from "@nestor/db/job-store";
import type { ApplicationStore } from "@nestor/db/applications";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type { AiAccessBlock } from "@nestor/ai-providers/access-state";

export interface DailyRunPowerMonitor {
  subscribe(handlers: {
    onSuspend: () => void;
    onResume: () => void;
  }): () => void;
}

export interface DailyRunPowerSaveBlocker {
  acquire(): number;
  release(id: number): void;
}

interface DailyRunSearchPort {
  start(settings: JobSearchSettings): Promise<JobSearchStatus>;
  refreshDailyFits(signal: AbortSignal): Promise<string>;
  stop(): void;
  getStatus(): JobSearchStatus;
  onStatus?(listener: (status: JobSearchStatus) => void): () => void;
}

export interface DailyRunSchedulerDeps {
  store: JobStore;
  dailyRunStore?: DailyRunStore;
  applications?: ApplicationStore;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
  powerMonitor?: DailyRunPowerMonitor;
  powerSaveBlocker?: DailyRunPowerSaveBlocker;
  readSettings?: () => JobFinderSettings | Promise<JobFinderSettings>;
  readActivityControl?: () =>
    | JobFinderActivityControl
    | Promise<JobFinderActivityControl>;
  setActivityControl?: (input: {
    paused: boolean;
    pauseBehavior?: "finish_current";
    reason?: string | null;
  }) => void | Promise<unknown>;
  ensureRuntime?: () => Promise<void>;
  search: DailyRunSearchPort;
  applyJobs?: (
    input: ApplyJobsInput,
    mode: ApplicationApplyMode,
    options?: { maxApplicationsPerEmployerPerWeek?: number | null },
  ) => ApplyJobsQueueResult | Promise<ApplyJobsQueueResult>;
  wakeApplications?: () => void | Promise<void>;
  stopApplication?: (
    applicationId: number,
    cause: ApplicationStopCause,
  ) => boolean | Promise<boolean>;
  /** Called only on explicit user Run now / Resume (never on unattended ticks). */
  onExplicitStart?: () => void;
  /** True when the person deliberately closed the Job Finder browser; unattended ticks respect it. */
  isBrowserClosedByPerson?: () => boolean | Promise<boolean>;
  /** AI account refusal/recovery stream; defaults to the shared app-wide watch. */
  aiAccess?: AiAccessWatch;
  onStateChange?: (state: DailyRunState) => void;
}

export interface DailyRunScheduler {
  start(this: void): void;
  getState(this: void): DailyRunState;
  update(this: void, input: UpdateDailyRunInput): DailyRunState;
  action(this: void, input: DailyRunActionInput): Promise<DailyRunState>;
  onStateChange(
    this: void,
    listener: (state: DailyRunState) => void,
  ): () => void;
  whenIdle(this: void): Promise<void>;
  dispose(this: void): void;
}

export interface ActiveRun {
  cycleId: string;
  trigger: DailyRunTrigger;
  controller: AbortController;
  phaseBeforePause: DailyRunPhase;
  paused: boolean;
  pausedByManual: boolean;
  pausedBySuspend: boolean;
  pausedByAiAccount: boolean;
  aiAccountPauseReason: string | null;
  searchStoppedByPause: boolean;
  pauseReason: string | null;
  activityPauseReason: string | null;
  pausedActivityByScheduler: boolean;
  stopRequested: boolean;
  requestRejected: boolean;
  resumeWaiters: Array<() => void>;
  pauseStateListeners: Set<() => void>;
  cycleJobIds: Set<number>;
  shortlistedCount: number;
  skippedBlockedEmployersCount: number;
  skippedCapCount: number;
  promise: Promise<void>;
}

export interface SchedulerOperations {
  readSettingsSync: () => JobFinderSettings;
  readSettings: () => Promise<JobFinderSettings>;
  readActivityControl: () => Promise<JobFinderActivityControl>;
  setActivityControl: (input: {
    paused: boolean;
    pauseBehavior?: "finish_current";
    reason?: string | null;
  }) => Promise<void>;
  acquirePowerSaveBlocker: () => void;
  releasePowerSaveBlocker: () => void;
  clearScheduledTimer: () => void;
  readApplyMode: () => ApplicationApplyMode;
  readEffectiveMinFitSync: (
    scheduleMinFit: number | null | undefined,
  ) => number;
  readScoringRemainingSync: (
    activeCycle: DailyRunCycle | null,
  ) => number | undefined;
  buildState: () => DailyRunState;
  emitState: () => void;
  armTimer: () => void;
  refreshCycleApplicationCounters: (run: ActiveRun) => void;
  waitWhilePaused: (run: ActiveRun) => Promise<void>;
  wakePauseWaiters: (run: ActiveRun) => void;
  syncApplyingActivity: (run: ActiveRun) => void;
  setPhase: (run: ActiveRun, phase: DailyRunPhase) => void;
  waitForCondition: (
    run: ActiveRun,
    isDone: () => boolean,
    subscribe: (notify: () => void) => () => void,
  ) => Promise<void>;
  rejectedSearch: (status: JobSearchStatus) => boolean;
  isColdPersistedRunningSearch: (status: JobSearchStatus) => boolean;
  readActivityControlStoreSafe: () => JobFinderActivityControl | null;
  clearStaleSuspendPauseSync: () => boolean;
  countActiveApplications: (
    run: ActiveRun,
    jobIds: readonly number[],
    includeQuotaPending?: boolean,
  ) => number;
  runSearchPhase: (run: ActiveRun) => Promise<void>;
  isBlockedPreGateDecision: (decision: DailyRunPreGateDecision) => boolean;
  eligibleJobs: (
    settings: JobFinderSettings,
    searchId: string | null,
    wave?: { cycleId: string; ids: readonly number[] },
  ) => ReturnType<DailyRunStore["findEligibleFoundJobCandidatesForCycle"]>;
  runShortlistAndApplyWaves: (run: ActiveRun) => Promise<void>;
  executeCycle: (run: ActiveRun) => Promise<void>;
  launchCycle: (
    trigger: DailyRunTrigger,
    nextRunAtMs?: number | null,
  ) => DailyRunCycle | null;
  releaseOwnedActivityPause: (run: ActiveRun) => Promise<void>;
  relabelSchedulerActivityPause: (
    run: ActiveRun,
    expectedReason: string,
    nextReason: string,
  ) => Promise<void>;
  pauseApplications: (run: ActiveRun, reason: string) => Promise<void>;
  pauseActiveRun: (
    reason: string,
    source: "manual" | "suspend" | "ai_account",
  ) => Promise<void>;
  resumeActiveRun: (
    trigger: "manual" | "suspend" | "ai_account",
  ) => Promise<void>;
  stopActiveRun: () => Promise<void>;
  handleDueCheck: (trigger: "scheduled" | "catch_up") => Promise<void>;
  handlePowerSuspend: () => void;
  handlePowerResume: () => void;
  handleAiAccessRefused: (block: AiAccessBlock) => void;
  handleAiAccessChange: (status: ReturnType<AiAccessWatch["status"]>) => void;
}

export type SchedulerLifeState = { started: boolean; disposed: boolean };

export type SchedulerTimerState = {
  timerHandle: ReturnType<typeof setTimeout> | null;
  dueCheckInFlight: boolean;
};

export type SchedulerPowerState = { blockerId: number | null };

export type SchedulerCycleState = { activeRun: ActiveRun | null };

export type SchedulerSubscriptionsState = {
  unsubscribePowerMonitor: (() => void) | null;
  unsubscribeStore: (() => void) | null;
  unsubscribeActivity: (() => void) | null;
  unsubscribeAiRefused: (() => void) | null;
  unsubscribeAiChange: (() => void) | null;
};

export function dailyWorkStopped(run: ActiveRun, life: SchedulerLifeState) {
  return run.stopRequested || life.disposed;
}
