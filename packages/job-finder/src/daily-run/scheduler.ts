import {
  isAiProviderAccessMessage,
  type AiAccessBlock,
} from "@nestor/ai-providers/access-state";
import { isActiveOpeningsListingUrl } from "@nestor/browser-agent/public-board-feed";
import {
  AiBehaviorPreferenceSchema,
  DEFAULT_APPLICATION_APPLY_MODE,
  DEFAULT_DAILY_RUN_TIME_LOCAL,
  DailyRunActionInputSchema,
  DailyRunStateSchema,
  DailyRunTimeLocalSchema,
  JobSearchSettingsSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  UpdateDailyRunInputSchema,
  dailyRunPickyForMinFit,
  normalizeEmployerKey,
  resolveDailyRunMinFit,
  writesResumesOnShortlist,
  type ApplicationApplyMode,
  type ApplicationStopCause,
  type ApplyJobsInput,
  type ApplyJobsQueueResult,
  type DailyRunActionInput,
  type DailyRunCycle,
  type DailyRunPhase,
  type DailyRunState,
  type DailyRunTimeLocal,
  type DailyRunTrigger,
  type FitCompanyApplicationHistory,
  type JobDetail,
  type JobFinderActivityControl,
  type JobFinderSettings,
  type JobSearchSettings,
  type JobSearchStatus,
  type UpdateDailyRunInput,
} from "@nestor/contracts";
import {
  createApplicationStore,
  readFitCompanyApplicationHistory,
  type ApplicationStore,
} from "@nestor/db/applications";
import {
  createActivityControlStore,
  createDailyRunStore,
  createJobSitesStore,
  createPreferencesStore,
  type DailyRunPreGateDecision,
  type DailyRunStore,
  type JobStore,
} from "@nestor/db/job-store";

import { APP_AI_ACCESS, type AiAccessWatch } from "../shared/ai-access-watch";
import { isFactuallyStaleDailyCandidate } from "./candidate-freshness";
import { resumeWriterWaitingForProfile } from "../resumes/resume-writer-profile-wait";

/** Max timer wait so DST / wall-clock jumps are re-evaluated without spinning. */
const MAX_TIMER_SLICE_MS = 60 * 60 * 1000;
const SUSPEND_PAUSE_REASON = "Paused while computer slept.";

function isSchedulerSuspendPause(control: JobFinderActivityControl): boolean {
  return (
    control.paused &&
    control.reason === SUSPEND_PAUSE_REASON &&
    (control.pauseBehavior === "finish_current" ||
      control.pauseBehavior === undefined)
  );
}

function searchMatchesDailySettings(
  candidate: JobSearchSettings,
  desired: JobSearchSettings,
): boolean {
  return (
    candidate.depth === desired.depth &&
    candidate.postedWithin === desired.postedWithin &&
    candidate.picky === desired.picky &&
    candidate.note === desired.note &&
    "all" in candidate.sites &&
    candidate.sites.all === true &&
    candidate.sites.except.length === 0
  );
}

export function parseDailyRunTimeLocal(timeLocal: DailyRunTimeLocal): {
  hours: number;
  minutes: number;
} {
  const checked = DailyRunTimeLocalSchema.parse(timeLocal);
  const [hoursStr, minutesStr] = checked.split(":");
  return {
    hours: Number.parseInt(hoursStr!, 10),
    minutes: Number.parseInt(minutesStr!, 10),
  };
}

/** Local midnight (`00:00:00.000`) for the calendar day containing `nowMs`. */
export function startOfLocalDayMs(nowMs: number): number {
  const date = new Date(nowMs);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0,
  ).getTime();
}

/**
 * Next local wall-clock occurrence strictly after `nowMs` (DST-safe via
 * local `Date(y, m, d, hh, mm, 0, 0)` construction).
 */
export function computeNextDailySlotMs(
  nowMs: number,
  timeLocal: DailyRunTimeLocal = DEFAULT_DAILY_RUN_TIME_LOCAL,
): number {
  const { hours, minutes } = parseDailyRunTimeLocal(timeLocal);
  const date = new Date(nowMs);
  const todaySlot = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    hours,
    minutes,
    0,
    0,
  ).getTime();
  if (todaySlot > nowMs) return todaySlot;
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 1,
    hours,
    minutes,
    0,
    0,
  ).getTime();
}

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

export interface DailyRunSearchPort {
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
  start(): void;
  getState(): DailyRunState;
  update(input: UpdateDailyRunInput): DailyRunState;
  action(input: DailyRunActionInput): Promise<DailyRunState>;
  onStateChange(listener: (state: DailyRunState) => void): () => void;
  whenIdle(): Promise<void>;
  dispose(): void;
}

interface ActiveRun {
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

function formatAiAccountPauseReason(block: AiAccessBlock): string {
  // A retired model or missing route is fixed in Settings > AI; its message
  // says so, and it never points at Needs you.
  if (block.owner === "nestor" || block.reason === "route")
    return block.message;
  const providerWords = block.providerMessage?.replace(/\s+/gu, " ").trim();
  if (!providerWords) return block.message;
  const trimmed =
    providerWords.length > 240
      ? `${providerWords.slice(0, 239)}…`
      : providerWords;
  if (/\b(?:Needs you|Settings\s*>\s*AI)\b/iu.test(trimmed)) {
    return trimmed;
  }
  const suffix = trimmed.endsWith(".") ? "" : ".";
  return `${trimmed}${suffix} Open Needs you or Settings > AI.`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return "Daily run stopped unexpectedly.";
}

function defaultSetTimer(
  fn: () => void,
  ms: number,
): ReturnType<typeof setTimeout> {
  const handle = setTimeout(fn, ms);
  handle.unref?.();
  return handle;
}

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

  const readSettingsSync = (): JobFinderSettings => preferences.settings.read();
  const readSettings = async (): Promise<JobFinderSettings> =>
    deps.readSettings ? await deps.readSettings() : readSettingsSync();
  const readActivityControl = async (): Promise<JobFinderActivityControl> =>
    deps.readActivityControl
      ? await deps.readActivityControl()
      : activityControlStore.read();
  const setActivityControl = async (input: {
    paused: boolean;
    pauseBehavior?: "finish_current";
    reason?: string | null;
  }): Promise<void> => {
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
  };

  const listeners = new Set<(state: DailyRunState) => void>();
  if (deps.onStateChange) listeners.add(deps.onStateChange);

  let started = false;
  let disposed = false;
  let timerHandle: ReturnType<typeof setTimeout> | null = null;
  let unsubscribePowerMonitor: (() => void) | null = null;
  let unsubscribeStore: (() => void) | null = null;
  let unsubscribeActivity: (() => void) | null = null;
  let unsubscribeAiRefused: (() => void) | null = null;
  let unsubscribeAiChange: (() => void) | null = null;
  let blockerId: number | null = null;
  let activeRun: ActiveRun | null = null;
  let dueCheckInFlight = false;

  const acquirePowerSaveBlocker = (): void => {
    if (disposed || blockerId !== null || !deps.powerSaveBlocker) return;
    blockerId = deps.powerSaveBlocker.acquire();
  };

  const releasePowerSaveBlocker = (): void => {
    if (blockerId === null) return;
    const id = blockerId;
    blockerId = null;
    try {
      deps.powerSaveBlocker?.release(id);
    } catch {
      // Idempotent teardown; never block shutdown if Electron already released it.
    }
  };

  const clearScheduledTimer = (): void => {
    if (timerHandle !== null) {
      clearTimer(timerHandle);
      timerHandle = null;
    }
  };

  const readApplyMode = (): ApplicationApplyMode => {
    try {
      return (
        readSettingsSync().applicationAutomationMode ??
        DEFAULT_APPLICATION_APPLY_MODE
      );
    } catch {
      return DEFAULT_APPLICATION_APPLY_MODE;
    }
  };

  const readEffectiveMinFitSync = (
    scheduleMinFit: number | null | undefined,
  ): number => {
    try {
      return resolveDailyRunMinFit(
        scheduleMinFit,
        readSettingsSync().aiBehavior?.jobSearch?.selectivity,
      );
    } catch {
      return resolveDailyRunMinFit(scheduleMinFit, undefined);
    }
  };

  const readScoringRemainingSync = (
    activeCycle: DailyRunCycle | null,
  ): number | undefined => {
    if (activeCycle?.phase !== "scoring") return undefined;
    try {
      return store.fitCounts().checking;
    } catch {
      return undefined;
    }
  };

  const buildState = (): DailyRunState => {
    const schedule = dailyRunStore.readSchedule();
    const activeCycle = dailyRunStore.getActiveCycle();
    const lastCycle = dailyRunStore.getLastCycle();
    const applyMode = readApplyMode();
    // Report the same usage the cap check uses, including this run's forms.
    const { sent: sentToday, held: heldToday } = dailyRunStore.dailySendUsage(
      startOfLocalDayMs(now()),
      activeRun && applyMode !== "autonomous_submit"
        ? [...activeRun.cycleJobIds]
        : [],
    );
    const paused = activeRun
      ? activeRun.paused || activeRun.activityPauseReason !== null
      : activeCycle?.status === "paused";
    const pauseReason =
      activeRun?.pauseReason ?? activeRun?.activityPauseReason ?? null;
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
  };

  const emitState = (): void => {
    if (disposed) return;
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
  };

  const armTimer = (): void => {
    clearScheduledTimer();
    if (disposed || !started) return;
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
    timerHandle = setTimer(() => {
      timerHandle = null;
      void handleDueCheck("scheduled");
    }, delayMs);
  };

  const refreshCycleApplicationCounters = (run: ActiveRun): void => {
    if (disposed) return;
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
  };

  const waitWhilePaused = async (run: ActiveRun): Promise<void> => {
    while (
      (run.paused || run.activityPauseReason !== null) &&
      !run.stopRequested &&
      !disposed
    ) {
      await new Promise<void>((resolve) => {
        run.resumeWaiters.push(resolve);
      });
    }
  };

  const wakePauseWaiters = (run: ActiveRun): void => {
    const waiters = run.resumeWaiters.splice(0, run.resumeWaiters.length);
    for (const resolve of waiters) resolve();
  };

  // Global activity control belongs to the application queue. Mirror it
  // while applying without giving Daily ownership of another caller's pause.
  const syncApplyingActivity = (run: ActiveRun): void => {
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
  };

  const setPhase = (run: ActiveRun, phase: DailyRunPhase): void => {
    if (disposed || run.stopRequested) return;
    run.phaseBeforePause = phase;
    if (!run.paused) {
      if (phase === "applying") syncApplyingActivity(run);
      else dailyRunStore.updateCycle(run.cycleId, { status: "running", phase });
      emitState();
    }
  };

  const waitForCondition = async (
    run: ActiveRun,
    isDone: () => boolean,
    subscribe: (notify: () => void) => () => void,
  ): Promise<void> => {
    if (isDone() || run.stopRequested || disposed) return;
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
        if (disposed || run.stopRequested || isDone()) finish();
      };
      run.controller.signal.addEventListener("abort", finish, { once: true });
      unsub = subscribe(check);
      check();
    });
  };

  const rejectedSearch = (status: JobSearchStatus): boolean =>
    status.parked?.requestRejected === true ||
    (status.search?.state === "running" &&
      status.search.error === NESTOR_REQUEST_REJECTED_MESSAGE);

  const isColdPersistedRunningSearch = (status: JobSearchStatus): boolean =>
    status.search?.state === "running" &&
    status.fitRunning === false &&
    !status.parked &&
    status.sourceRevision === 0 &&
    !rejectedSearch(status);

  const readActivityControlStoreSafe = (): JobFinderActivityControl | null => {
    try {
      return activityControlStore.read();
    } catch {
      return null;
    }
  };

  const clearStaleSuspendPauseSync = (): boolean => {
    if (activeRun !== null || disposed) return false;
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
  };

  const countActiveApplications = (
    run: ActiveRun,
    jobIds: readonly number[],
    includeQuotaPending = false,
  ): number => {
    if (jobIds.length === 0) return 0;
    const rows = applications.forJobs(jobIds);
    let active = 0;
    for (const row of rows) {
      if (
        row.state === "queued" &&
        row.error === NESTOR_REQUEST_REJECTED_MESSAGE
      ) {
        run.requestRejected = true;
        continue;
      }
      if (
        row.state === "queued" ||
        row.state === "running" ||
        row.state === "submitting" ||
        (includeQuotaPending &&
          row.state === "failed" &&
          isAiProviderAccessMessage(row.error))
      ) {
        active += 1;
      }
    }
    return active;
  };

  const runSearchPhase = async (run: ActiveRun): Promise<void> => {
    const enabledSites = sitesStore.list({ filter: "enabled", limit: 1 });
    const schedule = dailyRunStore.readSchedule();
    const settings = await readSettings();
    const minFit = resolveDailyRunMinFit(
      schedule.minFit,
      settings.aiBehavior?.jobSearch?.selectivity,
    );
    const picky = dailyRunPickyForMinFit(minFit);
    if (enabledSites.enabledTotal === 0) {
      dailyRunStore.updateCycle(run.cycleId, {
        foundCount: 0,
        error: "No job sites are enabled in Find jobs.",
      });
      emitState();
      return;
    }

    const searchSettings = JobSearchSettingsSchema.parse({
      depth: "quick",
      postedWithin: schedule.postedWithin,
      sites: { all: true, except: [] },
      picky,
      note: "",
    });

    let cycleSearchId: string | null = null;

    for (;;) {
      await waitWhilePaused(run);
      if (run.stopRequested || disposed) return;

      let searchId: string | null = null;
      let lastReportedSearchId: string | null = null;
      let lastReportedFoundCount = 0;

      if (cycleSearchId !== null) {
        const current = deps.search.getStatus();
        const matchingCurrent =
          current.search && current.search.id === cycleSearchId
            ? current.search
            : null;
        const persisted = matchingCurrent ?? store.searches.get(cycleSearchId);
        if (persisted?.state === "running") {
          searchId = persisted.id;
          lastReportedSearchId = persisted.id;
          lastReportedFoundCount = persisted.found;
          setPhase(run, "searching");
          dailyRunStore.updateCycle(run.cycleId, {
            searchId,
            foundCount: lastReportedFoundCount,
          });
          emitState();
        } else if (persisted && persisted.state !== "stopped") {
          const foundCount = persisted.found;
          const searchError =
            persisted.state === "failed" && foundCount === 0
              ? (persisted.error ?? "Search failed.")
              : null;
          dailyRunStore.updateCycle(run.cycleId, {
            searchId: persisted.id,
            foundCount,
          });
          emitState();
          if (searchError) throw new Error(searchError);
          return;
        } else {
          cycleSearchId = null;
        }
      }

      if (searchId === null) {
        const prior = deps.search.getStatus();
        const priorSearch = prior.search;
        const priorIsRunning = priorSearch?.state === "running";
        const priorIsColdPersisted = isColdPersistedRunningSearch(prior);
        const priorIsRejected = rejectedSearch(prior);
        const priorOwnedByDaily = Boolean(
          priorSearch && dailyRunStore.ownsSearch(priorSearch.id),
        );

        if (
          priorIsRunning &&
          priorSearch &&
          !priorIsColdPersisted &&
          !priorIsRejected &&
          !prior.parked &&
          searchMatchesDailySettings(priorSearch.settings, searchSettings)
        ) {
          // A live runner is already running a search with Daily's exact
          // settings (for example, resuming an interrupted search on startup).
          // Adopt it and use its results instead of starting a redundant run.
          searchId = priorSearch.id;
          cycleSearchId = searchId;
          lastReportedSearchId = searchId;
          lastReportedFoundCount = priorSearch.found;
          run.searchStoppedByPause = false;
          setPhase(run, "searching");
          dailyRunStore.updateCycle(run.cycleId, {
            searchId,
            foundCount: lastReportedFoundCount,
          });
          emitState();
        } else {
          // Never adopt an active manual search with different scope/settings;
          // wait cleanly for it to finish before launching Daily run's search.
          // Cold persisted running rows have no booted runner yet, so never
          // stall on them — let search.start() boot the runner to resume.
          // start() also resumes a parked Daily-owned queue on a later slot.
          if (
            priorIsRunning &&
            !priorIsColdPersisted &&
            !(priorIsRejected && priorOwnedByDaily) &&
            !(
              prior.parked &&
              !priorIsRejected &&
              (priorOwnedByDaily ||
                (priorSearch !== null &&
                  searchMatchesDailySettings(
                    priorSearch.settings,
                    searchSettings,
                  )))
            )
          ) {
            let pausedWhileWaiting = false;
            await waitForCondition(
              run,
              () => {
                if (run.paused) {
                  pausedWhileWaiting = true;
                  return true;
                }
                const status = deps.search.getStatus();
                return (
                  rejectedSearch(status) ||
                  status.search?.state !== "running" ||
                  (!isColdPersistedRunningSearch(status) &&
                    !status.parked &&
                    status.search !== null &&
                    searchMatchesDailySettings(
                      status.search.settings,
                      searchSettings,
                    ))
                );
              },
              (notify) => {
                const unsubStatus = deps.search.onStatus?.(() => notify());
                run.pauseStateListeners.add(notify);
                return () => {
                  run.pauseStateListeners.delete(notify);
                  unsubStatus?.();
                };
              },
            );
            if (run.stopRequested || disposed) return;
            if (pausedWhileWaiting || run.paused) continue;
            const afterWait = deps.search.getStatus();
            if (rejectedSearch(afterWait))
              throw new Error(NESTOR_REQUEST_REJECTED_MESSAGE);
            if (afterWait.search?.state === "running") continue;
          }

          if (
            run.trigger !== "manual" &&
            deps.isBrowserClosedByPerson &&
            (await Promise.resolve(deps.isBrowserClosedByPerson()).catch(
              () => false,
            ))
          ) {
            run.stopRequested = true;
            return;
          }

          setPhase(run, "searching");
          run.searchStoppedByPause = false;
          const priorColdSearchId =
            priorIsColdPersisted && priorSearch ? priorSearch.id : null;
          const startedStatus = await deps.search.start(searchSettings);
          if (
            priorColdSearchId !== null &&
            startedStatus.search?.id === priorColdSearchId &&
            !searchMatchesDailySettings(
              startedStatus.search.settings,
              searchSettings,
            ) &&
            !isColdPersistedRunningSearch(startedStatus)
          ) {
            // Booting the runner resumed an interrupted non-matching search
            // (for example, a narrow manual search). Wait for it cleanly, then
            // launch Daily's own search.
            continue;
          }
          searchId = startedStatus.search?.id ?? null;
          cycleSearchId = searchId;
          lastReportedSearchId = searchId;
          lastReportedFoundCount = startedStatus.search?.found ?? 0;
          if (searchId) {
            dailyRunStore.updateCycle(run.cycleId, {
              searchId,
              foundCount: lastReportedFoundCount,
            });
            emitState();
          }
        }
      }

      const reportSearchProgress = (
        nextSearchId: string,
        nextFoundCount: number,
      ): void => {
        if (
          nextSearchId === lastReportedSearchId &&
          nextFoundCount === lastReportedFoundCount
        ) {
          return;
        }
        lastReportedSearchId = nextSearchId;
        lastReportedFoundCount = nextFoundCount;
        dailyRunStore.updateCycle(run.cycleId, {
          searchId: nextSearchId,
          foundCount: nextFoundCount,
        });
        emitState();
      };

      let pausedDuringSearch = false;
      let rejected = false;
      await waitForCondition(
        run,
        () => {
          if (run.paused) {
            pausedDuringSearch = true;
            return true;
          }
          const current = deps.search.getStatus();
          if (
            rejectedSearch(current) &&
            (!searchId || current.search?.id === searchId)
          ) {
            rejected = true;
            return true;
          }
          if (current.search && (!searchId || current.search.id === searchId)) {
            reportSearchProgress(current.search.id, current.search.found);
            return current.search.state !== "running";
          }
          const persisted = searchId
            ? store.searches.get(searchId)
            : store.searches.latest();
          if (!persisted) return true;
          if (
            persisted.state === "running" &&
            persisted.error === NESTOR_REQUEST_REJECTED_MESSAGE
          ) {
            rejected = true;
            return true;
          }
          reportSearchProgress(persisted.id, persisted.found);
          return persisted.state !== "running";
        },
        (notify) => {
          const unsubStatus = deps.search.onStatus?.(() => notify());
          const unsubStore = store.onChange((change) => {
            if (change.cause === "found" || change.cause === "fit") notify();
          });
          run.pauseStateListeners.add(notify);
          return () => {
            run.pauseStateListeners.delete(notify);
            unsubStatus?.();
            unsubStore();
          };
        },
      );

      if (run.stopRequested || disposed) return;
      if (rejected) throw new Error(NESTOR_REQUEST_REJECTED_MESSAGE);
      if (pausedDuringSearch || run.paused) {
        // An AI-account pause keeps the parked search queue intact so recovery
        // resumes unfinished sites; manual/suspend pauses stop search cleanly.
        if (run.searchStoppedByPause) {
          cycleSearchId = null;
          run.searchStoppedByPause = false;
        }
        continue;
      }

      const finalSearch = searchId
        ? store.searches.get(searchId)
        : store.searches.latest();
      const foundCount = finalSearch?.found ?? 0;
      const searchError =
        finalSearch?.state === "failed" && foundCount === 0
          ? (finalSearch.error ?? "Search failed.")
          : null;
      dailyRunStore.updateCycle(run.cycleId, {
        searchId: finalSearch?.id ?? searchId,
        foundCount,
      });
      emitState();
      // If the person explicitly clicked Stop on the Search owned by this
      // Daily run (not a scheduler pause), stop the cycle cleanly instead of
      // silently advancing into scoring/shortlisting/applying.
      if (finalSearch?.state === "stopped") {
        run.stopRequested = true;
        return;
      }
      if (searchError) throw new Error(searchError);
      return;
    }
  };

  const isBlockedPreGateDecision = (
    decision: DailyRunPreGateDecision,
  ): boolean =>
    decision === "site_quota_cooldown" || decision === "employer_pacing_limit";

  const eligibleJobs = (
    settings: JobFinderSettings,
    searchId: string | null,
    wave?: { cycleId: string; ids: readonly number[] },
  ) => {
    const schedule = dailyRunStore.readSchedule();
    return dailyRunStore.findEligibleFoundJobCandidatesForCycle({
      searchId,
      ...(wave ? { wave } : {}),
      minFit: resolveDailyRunMinFit(
        schedule.minFit,
        settings.aiBehavior?.jobSearch?.selectivity,
      ),
      postedAfterMs:
        schedule.postedWithin === "any"
          ? null
          : now() - (schedule.postedWithin === "week" ? 7 : 30) * 86_400_000,
      isActiveOpeningsJob: ({ url, applyUrl, sightingUrls, sourceUrls }) =>
        [url, applyUrl, ...sightingUrls, ...sourceUrls].some(
          (candidateUrl) =>
            !!candidateUrl && isActiveOpeningsListingUrl(candidateUrl),
        ),
    });
  };

  const runShortlistAndApplyWaves = async (run: ActiveRun): Promise<void> => {
    const searchId = dailyRunStore.getCycle(run.cycleId)?.searchId ?? null;
    const handled = new Set<number>();
    // A failed, closed or paused preparation is not a filled form. Count only
    // durable forms in this cycle, together with actual sends across the day.
    // Re-reading also picks up a confirmation while another wave was writing.
    const remainingSlots = (cap: number, mode: ApplicationApplyMode) => {
      const { confirmed, inFlight } = dailyRunStore.sendUsageSince(
        startOfLocalDayMs(now()),
        mode === "autonomous_submit" ? [] : [...run.cycleJobIds],
      );
      return Math.max(0, cap - confirmed - inFlight);
    };
    let syncedRevision: string | undefined;
    const refreshedStale = new Set<number>();
    let refreshedStaleRevision: string | undefined;
    while (!run.stopRequested && !disposed) {
      await waitWhilePaused(run);
      if (run.stopRequested || disposed) return;

      const settings = await readSettings();
      if (run.stopRequested || disposed) return;
      if (run.paused) continue;
      // Sync even without a search (no enabled sites). A joined pass may
      // predate another request or a profile edit, so re-read durable work.
      if (
        syncedRevision !== store.fitRevision() ||
        dailyRunStore.hasPendingFits()
      ) {
        if (run.phaseBeforePause !== "scoring") setPhase(run, "scoring");
        if (run.stopRequested || disposed) return;
        try {
          syncedRevision = await deps.search.refreshDailyFits(
            run.controller.signal,
          );
        } catch (error) {
          if (run.pausedByAiAccount) continue;
          throw error;
        }
        continue;
      }
      if (run.phaseBeforePause !== "shortlisting")
        setPhase(run, "shortlisting");
      if (run.stopRequested || disposed) return;
      const candidates = eligibleJobs(settings, searchId).filter(
        ({ id }) => !handled.has(id),
      );
      if (!candidates.length) break;
      let cursor = 0;
      const employerWeeklyLimit = AiBehaviorPreferenceSchema.parse(
        settings.aiBehavior ?? {},
      ).applying.maxApplicationsPerEmployerPerWeek;
      const schedule = dailyRunStore.readSchedule();
      const cap = schedule.dailySendCap;

      const preGate = dailyRunStore.createCyclePreGate({
        nowMs: now(),
        employerWeeklyLimit,
        queuedThisCycle: [...run.cycleJobIds],
      });

      const waveBudget =
        cap === null
          ? Number.POSITIVE_INFINITY
          : remainingSlots(
              cap,
              settings.applicationAutomationMode ??
                DEFAULT_APPLICATION_APPLY_MODE,
            );

      if (waveBudget <= 0) {
        // Daily send cap is already reached: classify deferred candidates without
        // shortlisting them or writing wasted resumes.
        while (cursor < candidates.length) {
          const candidate = candidates[cursor++]!;
          if (candidate.refreshOnly) continue;
          const decision = preGate.evaluate(candidate, false);
          if (isBlockedPreGateDecision(decision)) {
            run.skippedBlockedEmployersCount += 1;
          } else if (decision === "allow") {
            run.skippedCapCount += 1;
          }
        }
        refreshCycleApplicationCounters(run);
        emitState();
        break;
      }

      const selected: number[] = [];
      // A posting can close or fail verification before it ever enters Apply.
      // Reconsider siblings held for those reservations after this wave.
      const waitingForQueue = new Set<number>();
      let blocked = 0;
      while (cursor < candidates.length && selected.length < waveBudget) {
        const candidate = candidates[cursor++]!;
        const decision = preGate.evaluate(candidate, true);
        if (decision === "allow") {
          selected.push(candidate.id);
        } else if (decision === "employer_reserved") {
          waitingForQueue.add(candidate.id);
        } else if (
          !candidate.refreshOnly &&
          isBlockedPreGateDecision(decision)
        ) {
          blocked++;
        }
      }

      // Only a prospective wave counts as viewed. Never promote the rest
      // of the catalog or commit pacing reservations against earlier fits.
      if (store.requestDeferredFits(selected).length) continue;
      if (syncedRevision !== refreshedStaleRevision) {
        refreshedStale.clear();
        refreshedStaleRevision = syncedRevision;
      }
      const prospectiveFound = selected
        .filter((id) => !refreshedStale.has(id))
        .map((id) => store.getJob(id))
        .filter((job): job is JobDetail =>
          Boolean(
            job &&
            job.stage === "found" &&
            !job.fitStale &&
            job.fitScore !== null,
          ),
        );
      if (prospectiveFound.length) {
        const fitContextKey = dailyRunStore.fitContextFingerprint();
        const assessmentDate = new Date(now()).toISOString().slice(0, 10);
        const companyHistory = fitContextKey
          ? readFitCompanyApplicationHistory(
              store,
              prospectiveFound.map((job) => job.company),
            )
          : new Map<string, FitCompanyApplicationHistory>();
        const staleSelectedIds = prospectiveFound
          .filter((job) =>
            isFactuallyStaleDailyCandidate(
              job,
              fitContextKey,
              companyHistory.get(normalizeEmployerKey(job.company)),
              assessmentDate,
            ),
          )
          .map((job) => job.id);
        if (staleSelectedIds.length) {
          for (const id of staleSelectedIds) refreshedStale.add(id);
          if (dailyRunStore.requestStaleFits(staleSelectedIds).length) continue;
        }
      }
      if (
        syncedRevision !== store.fitRevision() ||
        dailyRunStore.hasPendingFits()
      ) {
        continue;
      }
      run.skippedBlockedEmployersCount += blocked;
      for (let i = 0; i < cursor; i++) {
        const id = candidates[i]!.id;
        if (!waitingForQueue.has(id)) handled.add(id);
      }

      if (selected.length === 0) {
        refreshCycleApplicationCounters(run);
        emitState();
        break;
      }

      // 2. Auto-shortlist only the unblocked, cap-bounded wave so blocked/paced
      //    or over-cap siblings never trigger wasted resume writing.
      if (run.stopRequested || disposed) return;
      const waveIds = dailyRunStore.shortlistWave(run.cycleId, selected);
      run.shortlistedCount += waveIds.length;
      refreshCycleApplicationCounters(run);
      emitState();

      if (run.stopRequested || disposed) return;

      // 3. Wait for shortlist resume writing when `writeResumesOnShortlist` is enabled.
      let freshSettings: JobFinderSettings;
      let rejected: Set<number>;
      if (writesResumesOnShortlist(settings)) setPhase(run, "writing_resumes");
      for (;;) {
        await waitWhilePaused(run);
        if (run.stopRequested || disposed) return;
        freshSettings = await readSettings();
        if (run.stopRequested || disposed) return;
        if (run.paused) continue;
        const work = dailyRunStore.waveResumeWork(run.cycleId, waveIds);
        if (!writesResumesOnShortlist(freshSettings) || work.pending === 0) {
          rejected = work.rejected;
          break;
        }
        if (resumeWriterWaitingForProfile(store)) {
          throw new Error(
            "Daily couldn't write resumes because the profile has no resume or work history. Add a resume or profile details, then run Daily again.",
          );
        }
        if (run.phaseBeforePause !== "writing_resumes") {
          setPhase(run, "writing_resumes");
          continue;
        }
        let settingsChanged = false;
        await waitForCondition(
          run,
          () => {
            // A refused write is briefly failed before the writer requeues
            // it on recovery. Re-read the wave after all recovery listeners.
            if (run.paused) return false;
            return (
              settingsChanged ||
              resumeWriterWaitingForProfile(store) ||
              dailyRunStore.waveResumeWork(run.cycleId, waveIds).pending === 0
            );
          },
          (notify) => {
            const unsubscribe = store.onChange((change) => {
              if (change.cause === "settings") settingsChanged = true;
              if (
                change.cause === "resume" ||
                change.cause === "move" ||
                change.cause === "stage" ||
                change.cause === "undo" ||
                change.cause === "application" ||
                change.cause === "settings"
              ) {
                notify();
              }
            });
            run.pauseStateListeners.add(notify);
            return () => {
              run.pauseStateListeners.delete(notify);
              unsubscribe();
            };
          },
        );
      }

      // 4. Apply this wave under the current settings and send limits.
      const freshApplyMode: ApplicationApplyMode =
        freshSettings.applicationAutomationMode ??
        DEFAULT_APPLICATION_APPLY_MODE;
      const freshEmployerWeeklyLimit = AiBehaviorPreferenceSchema.parse(
        freshSettings.aiBehavior ?? {},
      ).applying.maxApplicationsPerEmployerPerWeek;
      const freshSchedule = dailyRunStore.readSchedule();
      const freshCap = freshSchedule.dailySendCap;

      if (rejected.size) run.requestRejected = true;
      const retiredFailedIds = new Set(
        dailyRunStore.retireFailedWavePreparations(run.cycleId, waveIds),
      );
      let safeWaveIds = eligibleJobs(freshSettings, null, {
        cycleId: run.cycleId,
        ids: waveIds,
      })
        .map((candidate) => candidate.id)
        .filter((id) => !rejected.has(id) && !retiredFailedIds.has(id));
      if (safeWaveIds.length === 0) continue;

      // Re-verify dailySendCap headroom immediately before queueing in case
      // manual sends or concurrent runs consumed slots while waiting for resumes.
      if (freshCap !== null) {
        const freshRemaining = remainingSlots(freshCap, freshApplyMode);
        if (freshRemaining < safeWaveIds.length) {
          const deferredWaveIds = safeWaveIds.slice(freshRemaining);
          // Move deferred jobs that never entered Apply back to `found` so they
          // remain eligible for the next Daily run cycle without losing written resumes.
          if (deferredWaveIds.length > 0) {
            dailyRunStore.deferWave(run.cycleId, deferredWaveIds);
            run.shortlistedCount = Math.max(
              0,
              run.shortlistedCount - deferredWaveIds.length,
            );
            run.skippedCapCount += deferredWaveIds.length;
          }
          safeWaveIds = safeWaveIds.slice(0, freshRemaining);
        }
      }

      if (safeWaveIds.length === 0) {
        // Re-read the remaining candidates with the current cap. This also
        // includes any sibling held provisionally while this wave was writing.
        refreshCycleApplicationCounters(run);
        emitState();
        continue;
      }

      setPhase(run, "applying");
      if (run.stopRequested || disposed) return;

      const applyInput: ApplyJobsInput = {
        selection: { ids: safeWaveIds },
        bulk: true,
        quietNeedsYou: true,
      };
      const queueResult = deps.applyJobs
        ? await deps.applyJobs(applyInput, freshApplyMode, {
            maxApplicationsPerEmployerPerWeek: freshEmployerWeeklyLimit,
          })
        : applications.applyJobs(applyInput, freshApplyMode, undefined, {
            maxApplicationsPerEmployerPerWeek: freshEmployerWeeklyLimit,
          });

      dailyRunStore.recordUnqueued(run.cycleId, queueResult.skipped ?? []);
      run.skippedBlockedEmployersCount += (queueResult.skipped ?? []).filter(
        (entry) =>
          entry.reason === "employer_pacing_limit" ||
          entry.reason === "site_quota_cooldown",
      ).length;
      const failedResume = queueResult.skipped?.find(
        (entry) => entry.reason === "resume_failed" && !entry.postingResult,
      );
      if (failedResume) {
        dailyRunStore.updateCycle(run.cycleId, {
          error:
            failedResume.detail ?? "A shortlisted resume could not be written.",
        });
      }
      const queuedJobIds =
        queueResult.queuedJobIds ??
        applications
          .forJobs(safeWaveIds)
          .filter(
            (row) =>
              row.state === "queued" ||
              row.state === "running" ||
              row.state === "submitting" ||
              row.state === "submitted" ||
              row.state === "ready" ||
              row.state === "needs_you" ||
              row.state === "blocked",
          )
          .map((row) => row.jobId);

      const queuedInWave: number[] = [];
      for (const jobId of queuedJobIds) {
        run.cycleJobIds.add(jobId);
        queuedInWave.push(jobId);
      }
      refreshCycleApplicationCounters(run);
      emitState();

      if (queueResult.queued > 0) {
        await deps.wakeApplications?.();
      }

      if (queuedInWave.length > 0) {
        await waitForCondition(
          run,
          () => {
            refreshCycleApplicationCounters(run);
            if (run.paused || run.activityPauseReason !== null) return false;
            const awaitingQuotaRecovery =
              run.pausedByAiAccount || aiAccess.status() === "blocked";
            return (
              countActiveApplications(
                run,
                queuedInWave,
                awaitingQuotaRecovery,
              ) === 0
            );
          },
          (notify) => {
            const unsubStore = store.onChange((change) => {
              // Stage changes can stop an application via a SQLite trigger
              // without a separate application notification.
              if (
                change.cause === "application" ||
                change.cause === "move" ||
                change.cause === "stage" ||
                change.cause === "undo"
              ) {
                refreshCycleApplicationCounters(run);
                emitState();
                notify();
              }
            });
            run.pauseStateListeners.add(notify);
            return () => {
              run.pauseStateListeners.delete(notify);
              unsubStore();
            };
          },
        );
      }

      refreshCycleApplicationCounters(run);
      emitState();
    }
  };

  const executeCycle = async (run: ActiveRun): Promise<void> => {
    try {
      acquirePowerSaveBlocker();
      emitState();

      if (deps.ensureRuntime) {
        await deps.ensureRuntime();
      }
      if (run.stopRequested || disposed) {
        return;
      }

      // 1. Search (Quick across enabled sites using schedule.postedWithin)
      await runSearchPhase(run);
      if (run.stopRequested || disposed) return;

      await waitWhilePaused(run);
      if (run.stopRequested || disposed) return;

      // 2–4. Include unfinished Daily shortlists under today's settings.
      await runShortlistAndApplyWaves(run);
      if (run.requestRejected) throw new Error(NESTOR_REQUEST_REJECTED_MESSAGE);
    } catch (error) {
      if (!disposed && !run.stopRequested) {
        dailyRunStore.finishCycle(run.cycleId, {
          status: "failed",
          finishedAtMs: now(),
          error: errorMessage(error),
        });
      }
    } finally {
      releasePowerSaveBlocker();
      if (run.pausedActivityByScheduler && !disposed) {
        run.pausedActivityByScheduler = false;
        await setActivityControl({ paused: false }).catch(() => undefined);
      }
      if (!disposed) {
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
      if (activeRun === run) {
        activeRun = null;
      }
      if (!disposed) {
        emitState();
        armTimer();
      }
    }
  };

  const launchCycle = (
    trigger: DailyRunTrigger,
    nextRunAtMs?: number | null,
  ): DailyRunCycle | null => {
    if (disposed || activeRun !== null) return null;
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
    activeRun = run;
    run.promise = executeCycle(run);
    return cycle;
  };

  const releaseOwnedActivityPause = async (run: ActiveRun): Promise<void> => {
    run.pausedActivityByScheduler = false;
    if (disposed) {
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
  };

  const relabelSchedulerActivityPause = async (
    run: ActiveRun,
    expectedReason: string,
    nextReason: string,
  ): Promise<void> => {
    const current = deps.readActivityControl
      ? await readActivityControl().catch(() => null)
      : readActivityControlStoreSafe();
    if (
      !current ||
      !current.paused ||
      current.reason !== expectedReason ||
      !run.paused ||
      disposed ||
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
    if (disposed || run.stopRequested || !run.paused) {
      if (ownedByUs) await releaseOwnedActivityPause(run);
      return;
    }
    run.pausedActivityByScheduler = ownedByUs;
  };

  const pauseApplications = async (run: ActiveRun, reason: string) => {
    const current = deps.readActivityControl
      ? await readActivityControl().catch(() => null)
      : readActivityControlStoreSafe();
    if (
      !current ||
      current.paused ||
      !run.paused ||
      disposed ||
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
    if (disposed || run.stopRequested || !run.paused) {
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
  };

  const pauseActiveRun = async (
    reason: string,
    source: "manual" | "suspend" | "ai_account",
  ): Promise<void> => {
    const run = activeRun;
    if (!run || run.stopRequested || disposed) return;
    if (source === "ai_account") run.aiAccountPauseReason = reason;
    if (run.paused) {
      // Never downgrade an explicit manual pause into an auto-resumable pause.
      if (source === "manual") {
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
          await relabelSchedulerActivityPause(
            run,
            SUSPEND_PAUSE_REASON,
            reason,
          );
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
  };

  const resumeActiveRun = async (
    trigger: "manual" | "suspend" | "ai_account",
  ): Promise<void> => {
    const run = activeRun;
    if (!run || !run.paused || run.stopRequested || disposed) return;
    if (trigger === "suspend") {
      if (!run.pausedBySuspend) return;
      run.pausedBySuspend = false;
      if (run.pausedByManual || run.pausedByAiAccount) return;
    } else if (trigger === "ai_account") {
      if (!run.pausedByAiAccount) return;
      run.pausedByAiAccount = false;
      if (run.pausedByManual || run.pausedBySuspend) return;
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
            run.aiAccountPauseReason ??
            "Waiting for the AI account to recover.";
          emitState();
          return;
        }
      }
    }

    run.paused = false;
    run.pauseReason = null;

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
          nextRunAtMs: computeNextDailySlotMs(
            currentNow,
            raw.schedule.timeLocal,
          ),
        },
        currentNow,
      );
    }

    if (run.pausedActivityByScheduler) {
      run.pausedActivityByScheduler = false;
      await setActivityControl({ paused: false }).catch(() => undefined);
    }
    if (disposed || run.stopRequested || run.paused) return;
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
  };

  const stopActiveRun = async (): Promise<void> => {
    const run = activeRun;
    if (!run || disposed) return;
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
  };

  const handleDueCheck = async (
    trigger: "scheduled" | "catch_up",
  ): Promise<void> => {
    if (disposed || !started || dueCheckInFlight) return;
    dueCheckInFlight = true;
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

      if (activeRun !== null) {
        // Already running at the next slot: advance nextRunAt and let current cycle continue.
        dailyRunStore.saveSchedule(
          { nextRunAtMs: nextFutureSlotMs },
          currentNow,
        );
        armTimer();
        emitState();
        return;
      }

      let control = await readActivityControl().catch(() => null);
      if (control && isSchedulerSuspendPause(control) && activeRun === null) {
        await setActivityControl({ paused: false }).catch(() => undefined);
        await Promise.resolve(deps.wakeApplications?.()).catch(() => undefined);
        control = await readActivityControl().catch(() => null);
      }
      const browserClosed = deps.isBrowserClosedByPerson
        ? await Promise.resolve(deps.isBrowserClosedByPerson()).catch(
            () => false,
          )
        : false;
      if (disposed || activeRun !== null) return;
      const aiBlocked = aiAccess.status() === "blocked";
      const aiBlockedUntilMs = aiBlocked
        ? (aiAccess.nextRetryAtMs?.() ?? null)
        : null;
      const aiReadyForScheduledProbe =
        aiBlocked &&
        aiBlockedUntilMs !== null &&
        currentNow >= aiBlockedUntilMs;
      if (
        control?.paused ||
        browserClosed ||
        (aiBlocked && !aiReadyForScheduledProbe)
      ) {
        // Respect the person's global pause, deliberate browser close, or an
        // active AI account block whose reset window has not elapsed yet;
        // advance slot without starting doomed work.
        dailyRunStore.saveSchedule(
          { nextRunAtMs: nextFutureSlotMs },
          currentNow,
        );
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
      dueCheckInFlight = false;
    }
  };

  const handlePowerSuspend = (): void => {
    if (disposed) return;
    if (activeRun && !activeRun.stopRequested) {
      void pauseActiveRun(SUSPEND_PAUSE_REASON, "suspend");
    }
  };

  const handlePowerResume = (): void => {
    if (disposed) return;
    if (activeRun) {
      if (activeRun.paused && activeRun.pausedBySuspend) {
        void resumeActiveRun("suspend");
      } else {
        // Still running (or manually/AI-account paused): advance nextRunAt if elapsed without stacking.
        void handleDueCheck("catch_up");
      }
      return;
    }
    void handleDueCheck("catch_up");
  };

  const handleAiAccessRefused = (block: AiAccessBlock): void => {
    if (disposed) return;
    if (activeRun && !activeRun.stopRequested) {
      void pauseActiveRun(formatAiAccountPauseReason(block), "ai_account");
    }
  };

  const handleAiAccessChange = (
    status: ReturnType<AiAccessWatch["status"]>,
  ): void => {
    if (disposed) return;
    if (
      status === "available" &&
      activeRun?.paused &&
      activeRun.pausedByAiAccount
    ) {
      void resumeActiveRun("ai_account");
    }
  };

  return {
    start(): void {
      if (started || disposed) return;
      started = true;
      const currentNow = now();
      // Recover any cycle left open when the previous process exited, without
      // ever re-queueing applications or touching uncertain sends.
      dailyRunStore.recoverInterruptedCycles(currentNow);
      // Clear a stale scheduler-owned sleep pause left behind by a crash or
      // power loss while asleep, and wake already-queued applications. Never
      // touch intentional user pauses.
      clearStaleSuspendPauseSync();

      unsubscribePowerMonitor =
        deps.powerMonitor?.subscribe({
          onSuspend: handlePowerSuspend,
          onResume: handlePowerResume,
        }) ?? null;

      unsubscribeAiRefused = aiAccess.onRefused(handleAiAccessRefused);
      unsubscribeAiChange = aiAccess.onChange(handleAiAccessChange);

      unsubscribeActivity = activityControlStore.onChange(() => {
        const run = activeRun;
        if (
          !run ||
          disposed ||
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

      unsubscribeStore = store.onChange((change) => {
        if (disposed) return;
        if (change.cause === "settings") {
          armTimer();
          emitState();
        } else if (change.cause === "application") {
          emitState();
        } else if (
          change.cause === "fit" &&
          activeRun &&
          activeRun.phaseBeforePause === "scoring" &&
          !activeRun.paused &&
          !activeRun.stopRequested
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
    },

    getState(): DailyRunState {
      return buildState();
    },

    update(input: UpdateDailyRunInput): DailyRunState {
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
    },

    async action(input: DailyRunActionInput): Promise<DailyRunState> {
      const { action } = DailyRunActionInputSchema.parse(input);
      if (disposed) return buildState();

      if (action === "run_now") {
        deps.onExplicitStart?.();
        if (aiAccess.status() === "blocked") {
          aiAccess.letCallsThrough();
        }
        if (activeRun?.paused) {
          await resumeActiveRun("manual");
          return buildState();
        }
        if (!activeRun) {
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
    },

    onStateChange(listener: (state: DailyRunState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async whenIdle(): Promise<void> {
      while (activeRun) {
        await activeRun.promise.catch(() => undefined);
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      clearScheduledTimer();
      unsubscribePowerMonitor?.();
      unsubscribePowerMonitor = null;
      unsubscribeAiRefused?.();
      unsubscribeAiRefused = null;
      unsubscribeAiChange?.();
      unsubscribeAiChange = null;
      unsubscribeStore?.();
      unsubscribeStore = null;
      unsubscribeActivity?.();
      unsubscribeActivity = null;
      releasePowerSaveBlocker();

      const run = activeRun;
      activeRun = null;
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
    },
  };
}
