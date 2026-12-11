import {
  isAiProviderAccessMessage,
  type AiAccessBlock,
} from "@nestor/ai-providers";
import { isActiveOpeningsListingUrl } from "@nestor/browser-agent";
import {
  AiBehaviorPreferenceSchema,
  DEFAULT_APPLICATION_APPLY_MODE,
  DEFAULT_DAILY_RUN_TIME_LOCAL,
  DailyRunActionInputSchema,
  DailyRunStateSchema,
  DailyRunTimeLocalSchema,
  JobSearchSettingsSchema,
  UpdateDailyRunInputSchema,
  dailyRunPickyForMinFit,
  resolveDailyRunMinFit,
  writesResumesOnShortlist,
  type ApplicationApplyMode,
  type ApplyJobsInput,
  type ApplyJobsQueueResult,
  type DailyRunActionInput,
  type DailyRunCycle,
  type DailyRunPhase,
  type DailyRunState,
  type DailyRunTimeLocal,
  type DailyRunTrigger,
  type JobFinderActivityControl,
  type JobFinderSettings,
  type JobSearchSettings,
  type JobSearchStatus,
  type UpdateDailyRunInput,
} from "@nestor/contracts";
import {
  createApplicationStore,
  type ApplicationStore,
} from "@nestor/db/applications";
import {
  createActivityControlStore,
  createDailyRunStore,
  createJobSitesStore,
  createPreferencesStore,
  type DailyRunEligibleJobCandidate,
  type DailyRunPreGateDecision,
  type DailyRunStore,
  type JobStore,
} from "@nestor/db/job-store";

import { APP_AI_ACCESS, type AiAccessWatch } from "../internal/ai-access-watch";

/** Max timer wait so DST / wall-clock jumps are re-evaluated without spinning. */
const MAX_TIMER_SLICE_MS = 60 * 60 * 1000;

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
  stopApplication?: (applicationId: number) => boolean | Promise<boolean>;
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
  searchStoppedByPause: boolean;
  pauseReason: string | null;
  pausedActivityByScheduler: boolean;
  stopRequested: boolean;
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

  const buildState = (): DailyRunState => {
    const schedule = dailyRunStore.readSchedule();
    const activeCycle = dailyRunStore.getActiveCycle();
    const lastCycle = dailyRunStore.getLastCycle();
    const sentToday = dailyRunStore.countConfirmedSendsSince(
      startOfLocalDayMs(now()),
    );
    const paused =
      activeRun !== null ? activeRun.paused : activeCycle?.status === "paused";
    const pauseReason = activeRun?.pauseReason ?? null;
    return DailyRunStateSchema.parse({
      schedule,
      activeCycle,
      lastCycle,
      sentToday,
      applyMode: readApplyMode(),
      effectiveMinFit: readEffectiveMinFitSync(schedule.minFit),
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
    while (run.paused && !run.stopRequested && !disposed) {
      await new Promise<void>((resolve) => {
        run.resumeWaiters.push(resolve);
      });
    }
  };

  const wakePauseWaiters = (run: ActiveRun): void => {
    const waiters = run.resumeWaiters.splice(0, run.resumeWaiters.length);
    for (const resolve of waiters) resolve();
  };

  const setPhase = (run: ActiveRun, phase: DailyRunPhase): void => {
    if (disposed || run.stopRequested) return;
    run.phaseBeforePause = phase;
    if (!run.paused) {
      dailyRunStore.updateCycle(run.cycleId, { status: "running", phase });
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

  const countPendingResumes = (jobIds: readonly number[]): number => {
    if (jobIds.length === 0) return 0;
    const row = store
      .sql(
        `SELECT COUNT(*) AS n
         FROM jobs j
         LEFT JOIN resumes r ON r.job_id = j.id
         WHERE j.id IN (SELECT value FROM json_each(?))
           AND j.stage IN ('shortlisted', 'resume')
           AND (r.job_id IS NULL OR r.state IN ('queued', 'writing'))`,
      )
      .get(JSON.stringify(jobIds)) as { n: number };
    return row.n;
  };

  const countActiveApplications = (
    jobIds: readonly number[],
    includeQuotaPending = false,
  ): number => {
    if (jobIds.length === 0) return 0;
    const rows = applications.forJobs(jobIds);
    let active = 0;
    for (const row of rows) {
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

  const runSearchPhase = async (
    run: ActiveRun,
  ): Promise<{
    searchId: string | null;
    minFit: number;
    searchError: string | null;
  }> => {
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
      return { searchId: null, minFit, searchError: null };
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
      if (run.stopRequested || disposed)
        return { searchId: cycleSearchId, minFit, searchError: null };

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
          return {
            searchId: persisted.id,
            minFit,
            searchError,
          };
        } else {
          cycleSearchId = null;
        }
      }

      if (searchId === null) {
        // Never adopt an already-running manual search (different sites/date range);
        // wait cleanly for it to finish before launching Daily run's own search.
        if (deps.search.getStatus().search?.state === "running") {
          let pausedWhileWaiting = false;
          await waitForCondition(
            run,
            () => {
              if (run.paused) {
                pausedWhileWaiting = true;
                return true;
              }
              return deps.search.getStatus().search?.state !== "running";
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
          if (run.stopRequested || disposed)
            return { searchId: null, minFit, searchError: null };
          if (pausedWhileWaiting || run.paused) continue;
        }

        if (
          run.trigger !== "manual" &&
          deps.isBrowserClosedByPerson &&
          (await Promise.resolve(deps.isBrowserClosedByPerson()).catch(
            () => false,
          ))
        ) {
          run.stopRequested = true;
          return { searchId: null, minFit, searchError: null };
        }

        setPhase(run, "searching");
        run.searchStoppedByPause = false;
        const startedStatus = await deps.search.start(searchSettings);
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
      await waitForCondition(
        run,
        () => {
          if (run.paused) {
            pausedDuringSearch = true;
            return true;
          }
          const current = deps.search.getStatus();
          if (current.search && (!searchId || current.search.id === searchId)) {
            reportSearchProgress(current.search.id, current.search.found);
            return current.search.state !== "running";
          }
          const persisted = searchId
            ? store.searches.get(searchId)
            : store.searches.latest();
          if (!persisted) return true;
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

      if (run.stopRequested || disposed)
        return { searchId, minFit, searchError: null };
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
      return {
        searchId: finalSearch?.id ?? searchId,
        minFit,
        searchError,
      };
    }
  };

  const isBlockedPreGateDecision = (
    decision: DailyRunPreGateDecision,
  ): boolean =>
    decision === "employer_needs_you" ||
    decision === "site_quota_cooldown" ||
    decision === "employer_pacing_limit";

  const runShortlistAndApplyWaves = async (
    run: ActiveRun,
    candidates: readonly DailyRunEligibleJobCandidate[],
  ): Promise<void> => {
    let cursor = 0;

    while (cursor < candidates.length && !run.stopRequested && !disposed) {
      await waitWhilePaused(run);
      if (run.stopRequested || disposed) return;

      const settings = await readSettings();
      const employerWeeklyLimit = AiBehaviorPreferenceSchema.parse(
        settings.aiBehavior ?? {},
      ).applying.maxApplicationsPerEmployerPerWeek;
      const schedule = dailyRunStore.readSchedule();
      const cap = schedule.dailySendCap;

      const preGate = dailyRunStore.createCyclePreGate({
        nowMs: now(),
        employerWeeklyLimit,
      });

      let waveBudget = Number.POSITIVE_INFINITY;
      if (cap !== null) {
        const sentToday = dailyRunStore.countConfirmedSendsSince(
          startOfLocalDayMs(now()),
        );
        const inFlight = dailyRunStore.countInFlightAutonomousSends();
        waveBudget = Math.max(0, cap - sentToday - inFlight);
      }

      if (waveBudget <= 0) {
        // Daily send cap is already reached: classify deferred candidates without
        // shortlisting them or writing wasted resumes.
        while (cursor < candidates.length) {
          const candidate = candidates[cursor++]!;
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

      const waveIds: number[] = [];
      while (cursor < candidates.length && waveIds.length < waveBudget) {
        const candidate = candidates[cursor++]!;
        const decision = preGate.evaluate(candidate, true);
        if (decision === "allow") {
          waveIds.push(candidate.id);
        } else if (isBlockedPreGateDecision(decision)) {
          run.skippedBlockedEmployersCount += 1;
        }
      }

      if (waveIds.length === 0) {
        refreshCycleApplicationCounters(run);
        emitState();
        break;
      }

      // 2. Auto-shortlist only the unblocked, cap-bounded wave so blocked/paced
      //    or over-cap siblings never trigger wasted resume writing.
      setPhase(run, "shortlisting");
      store.moveJobs({
        selection: { ids: waveIds },
        to: "shortlisted",
      });
      run.shortlistedCount += waveIds.length;
      refreshCycleApplicationCounters(run);
      emitState();

      if (run.stopRequested || disposed) return;

      // 3. Wait for shortlist resume writing when `writeResumesOnShortlist` is enabled.
      if (writesResumesOnShortlist(settings)) {
        setPhase(run, "writing_resumes");
        await waitForCondition(
          run,
          () => {
            if (!writesResumesOnShortlist(readSettingsSync())) return true;
            return countPendingResumes(waveIds) === 0;
          },
          (notify) =>
            store.onChange((change) => {
              if (
                change.cause === "resume" ||
                change.cause === "move" ||
                change.cause === "settings"
              ) {
                notify();
              }
            }),
        );
      }
      if (run.stopRequested || disposed) return;
      await waitWhilePaused(run);
      if (run.stopRequested || disposed) return;

      // 4. Apply this wave (inheriting Settings > Applying authority, employer weekly
      //    pacing, blocked-employer skip, fresh dailySendCap headroom, and uncertain-send invariant).
      const freshSettings = await readSettings();
      const freshApplyMode: ApplicationApplyMode =
        freshSettings.applicationAutomationMode ??
        DEFAULT_APPLICATION_APPLY_MODE;
      const freshEmployerWeeklyLimit = AiBehaviorPreferenceSchema.parse(
        freshSettings.aiBehavior ?? {},
      ).applying.maxApplicationsPerEmployerPerWeek;
      const freshSchedule = dailyRunStore.readSchedule();
      const freshCap = freshSchedule.dailySendCap;

      let safeWaveIds = waveIds.filter(
        (id) => !dailyRunStore.hasUnsettledUncertainSend(id),
      );
      if (safeWaveIds.length === 0) continue;

      // Re-verify dailySendCap headroom immediately before queueing in case
      // manual sends or concurrent runs consumed slots while waiting for resumes.
      let capReachedMidWave = false;
      if (freshCap !== null && freshApplyMode === "autonomous_submit") {
        const freshSentToday = dailyRunStore.countConfirmedSendsSince(
          startOfLocalDayMs(now()),
        );
        const freshInFlight = dailyRunStore.countInFlightAutonomousSends();
        const freshRemaining = Math.max(
          0,
          freshCap - freshSentToday - freshInFlight,
        );
        if (freshRemaining < safeWaveIds.length) {
          const deferredWaveIds = safeWaveIds.slice(freshRemaining);
          // Move deferred jobs that never entered Apply back to `found` so they
          // remain eligible for the next Daily run cycle without losing written resumes.
          if (deferredWaveIds.length > 0) {
            store.moveJobs({
              selection: { ids: deferredWaveIds },
              to: "found",
            });
            run.shortlistedCount = Math.max(
              0,
              run.shortlistedCount - deferredWaveIds.length,
            );
            run.skippedCapCount += deferredWaveIds.length;
          }
          safeWaveIds = safeWaveIds.slice(0, freshRemaining);
          capReachedMidWave = true;
        }
      }

      if (safeWaveIds.length === 0) {
        if (capReachedMidWave && cursor < candidates.length) {
          const tailGate = dailyRunStore.createCyclePreGate({
            nowMs: now(),
            employerWeeklyLimit: freshEmployerWeeklyLimit,
          });
          while (cursor < candidates.length) {
            const candidate = candidates[cursor++]!;
            const decision = tailGate.evaluate(candidate, false);
            if (isBlockedPreGateDecision(decision)) {
              run.skippedBlockedEmployersCount += 1;
            } else if (decision === "allow") {
              run.skippedCapCount += 1;
            }
          }
        }
        refreshCycleApplicationCounters(run);
        emitState();
        if (capReachedMidWave) break;
        continue;
      }

      setPhase(run, "applying");

      // Snapshot already-terminal rows before queueing so cycle counts never
      // attribute pre-existing rows to this wave.
      const preExistingTerminal = new Set(
        applications
          .forJobs(safeWaveIds)
          .filter(
            (row) =>
              row.state === "submitted" ||
              row.state === "uncertain" ||
              row.state === "ready" ||
              row.state === "needs_you" ||
              row.state === "blocked",
          )
          .map((row) => row.jobId),
      );

      const applyInput: ApplyJobsInput = {
        selection: { ids: safeWaveIds },
        bulk: true,
        skipEmployersWithOpenNeedsYou: true,
        quietNeedsYou: true,
      };
      const queueResult = deps.applyJobs
        ? await deps.applyJobs(applyInput, freshApplyMode, {
            maxApplicationsPerEmployerPerWeek: freshEmployerWeeklyLimit,
          })
        : applications.applyJobs(applyInput, freshApplyMode, undefined, {
            maxApplicationsPerEmployerPerWeek: freshEmployerWeeklyLimit,
          });

      run.skippedBlockedEmployersCount += (queueResult.skipped ?? []).filter(
        (entry) =>
          entry.reason === "employer_needs_you" ||
          entry.reason === "employer_pacing_limit" ||
          entry.reason === "site_quota_cooldown",
      ).length;

      const queuedJobIds =
        queueResult.queuedJobIds && queueResult.queuedJobIds.length > 0
          ? queueResult.queuedJobIds
          : applications
              .forJobs(safeWaveIds)
              .filter(
                (row) =>
                  !preExistingTerminal.has(row.jobId) &&
                  (row.state === "queued" ||
                    row.state === "running" ||
                    row.state === "submitting" ||
                    row.state === "submitted" ||
                    row.state === "ready" ||
                    row.state === "needs_you" ||
                    row.state === "blocked"),
              )
              .map((row) => row.jobId);

      const queuedInWave: number[] = [];
      for (const jobId of queuedJobIds) {
        if (preExistingTerminal.has(jobId)) continue;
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
            if (run.paused) return false;
            const awaitingQuotaRecovery =
              run.pausedByAiAccount || aiAccess.status() === "blocked";
            return (
              countActiveApplications(queuedInWave, awaitingQuotaRecovery) === 0
            );
          },
          (notify) => {
            const unsubStore = store.onChange((change) => {
              if (change.cause === "application") {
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

      // In Fill-only (confirm_before_submit) mode, applications stop in `ready`
      // instead of advancing `sentToday`; bound the cycle to one cap-sized wave
      // and account for any deferred backlog without spinning.
      if (freshApplyMode !== "autonomous_submit") {
        if (cursor < candidates.length) {
          const tailGate = dailyRunStore.createCyclePreGate({
            nowMs: now(),
            employerWeeklyLimit: freshEmployerWeeklyLimit,
          });
          while (cursor < candidates.length) {
            const candidate = candidates[cursor++]!;
            const decision = tailGate.evaluate(candidate, false);
            if (isBlockedPreGateDecision(decision)) {
              run.skippedBlockedEmployersCount += 1;
            } else if (decision === "allow") {
              run.skippedCapCount += 1;
            }
          }
          refreshCycleApplicationCounters(run);
          emitState();
        }
        break;
      }
    }
  };

  const executeCycle = async (
    run: ActiveRun,
    cycleStartedAtMs: number,
  ): Promise<void> => {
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
      const { searchId, minFit, searchError } = await runSearchPhase(run);
      if (run.stopRequested || disposed) return;
      if (searchError) {
        throw new Error(searchError);
      }

      await waitWhilePaused(run);
      if (run.stopRequested || disposed) return;

      // 2. Select all unapplied eligible `found` backlog jobs matching minFit & postedWithin
      setPhase(run, "shortlisting");
      const currentSchedule = dailyRunStore.readSchedule();
      const postedAfterMs =
        currentSchedule.postedWithin === "any"
          ? null
          : now() -
            (currentSchedule.postedWithin === "week" ? 7 : 30) * 86_400_000;
      const eligibleCandidates =
        dailyRunStore.findEligibleFoundJobCandidatesForCycle({
          searchId,
          sinceMs: cycleStartedAtMs,
          minFit,
          postedAfterMs,
          isActiveOpeningsJob: ({ url, applyUrl, sightingUrls, sourceUrls }) =>
            [url, applyUrl, ...sightingUrls, ...sourceUrls].some(
              (candidateUrl) =>
                typeof candidateUrl === "string" &&
                candidateUrl.length > 0 &&
                isActiveOpeningsListingUrl(candidateUrl),
            ),
        });

      if (eligibleCandidates.length === 0 || run.stopRequested || disposed) {
        dailyRunStore.updateCycle(run.cycleId, {
          shortlistedCount: 0,
        });
        emitState();
        return;
      }

      // 3 & 4. Shortlist, write resumes (if enabled), and apply wave-by-wave
      await runShortlistAndApplyWaves(run, eligibleCandidates);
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
      searchStoppedByPause: false,
      pauseReason: null,
      pausedActivityByScheduler: false,
      stopRequested: false,
      resumeWaiters: [],
      pauseStateListeners: new Set<() => void>(),
      cycleJobIds: new Set<number>(),
      shortlistedCount: 0,
      skippedBlockedEmployersCount: 0,
      skippedCapCount: 0,
      promise: Promise.resolve(),
    };
    activeRun = run;
    run.promise = executeCycle(run, startedAtMs);
    return cycle;
  };

  const pauseActiveRun = async (
    reason: string,
    source: "manual" | "suspend" | "ai_account",
  ): Promise<void> => {
    const run = activeRun;
    if (!run || run.stopRequested || disposed) return;
    if (run.paused) {
      // Never downgrade an explicit manual pause into an auto-resumable pause.
      if (source === "manual") {
        const wasAiAccountOnly =
          run.pausedByAiAccount && !run.pausedByManual && !run.pausedBySuspend;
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
          const currentControl = await readActivityControl().catch(() => null);
          if (currentControl && !currentControl.paused) {
            run.pausedActivityByScheduler = true;
            await setActivityControl({
              paused: true,
              pauseBehavior: "finish_current",
              reason,
            }).catch(() => undefined);
          }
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
      const currentControl = await readActivityControl().catch(() => null);
      if (currentControl && !currentControl.paused) {
        run.pausedActivityByScheduler = true;
        await setActivityControl({
          paused: true,
          pauseBehavior: "finish_current",
          reason,
        }).catch(() => undefined);
      }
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
    acquirePowerSaveBlocker();
    dailyRunStore.updateCycle(run.cycleId, {
      status: "running",
      phase: run.phaseBeforePause,
    });
    if (run.phaseBeforePause === "applying") {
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
            await Promise.resolve(deps.stopApplication(row.id)).catch(
              () => undefined,
            );
          } else {
            applications.stop(row.id);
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

      const control = await readActivityControl().catch(() => null);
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
      void pauseActiveRun("Paused while computer slept.", "suspend");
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

      unsubscribePowerMonitor =
        deps.powerMonitor?.subscribe({
          onSuspend: handlePowerSuspend,
          onResume: handlePowerResume,
        }) ?? null;

      unsubscribeAiRefused = aiAccess.onRefused(handleAiAccessRefused);
      unsubscribeAiChange = aiAccess.onChange(handleAiAccessChange);

      unsubscribeStore = store.onChange((change) => {
        if (disposed) return;
        if (change.cause === "settings") {
          armTimer();
          emitState();
        } else if (change.cause === "application") {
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
