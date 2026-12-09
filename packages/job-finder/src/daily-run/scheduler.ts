import {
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
  type DailyRunStore,
  type JobStore,
} from "@nestor/db/job-store";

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
  ) => ApplyJobsQueueResult | Promise<ApplyJobsQueueResult>;
  wakeApplications?: () => void | Promise<void>;
  stopApplication?: (applicationId: number) => boolean | Promise<boolean>;
  /** Called only on explicit user Run now / Resume (never on unattended ticks). */
  onExplicitStart?: () => void;
  /** True when the person deliberately closed the Job Finder browser; unattended ticks respect it. */
  isBrowserClosedByPerson?: () => boolean | Promise<boolean>;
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
  pausedBySuspend: boolean;
  pauseReason: string | null;
  pausedActivityByScheduler: boolean;
  stopRequested: boolean;
  resumeWaiters: Array<() => void>;
  pauseStateListeners: Set<() => void>;
  cycleJobIds: Set<number>;
  skippedBlockedEmployersCount: number;
  skippedCapCount: number;
  promise: Promise<void>;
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
    if (disposed || run.cycleJobIds.size === 0) return;
    const ids = [...run.cycleJobIds];
    const rows = applications.forJobs(ids);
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

  const countActiveApplications = (jobIds: readonly number[]): number => {
    if (jobIds.length === 0) return 0;
    const rows = applications.forJobs(jobIds);
    let active = 0;
    for (const row of rows) {
      if (
        row.state === "queued" ||
        row.state === "running" ||
        row.state === "submitting"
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

    for (;;) {
      await waitWhilePaused(run);
      if (run.stopRequested || disposed)
        return { searchId: null, minFit, searchError: null };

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
      const startedStatus = await deps.search.start(searchSettings);
      const searchId = startedStatus.search?.id ?? null;
      let lastReportedSearchId: string | null = searchId;
      let lastReportedFoundCount = startedStatus.search?.found ?? 0;
      if (searchId) {
        dailyRunStore.updateCycle(run.cycleId, {
          searchId,
          foundCount: lastReportedFoundCount,
        });
        emitState();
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
        // Suspended or paused while searching: wait for resume and finish a clean pass.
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

  const runApplyPhase = async (
    run: ActiveRun,
    candidateIds: readonly number[],
  ): Promise<void> => {
    const queue = candidateIds.filter(
      (id) => !dailyRunStore.hasUnsettledUncertainSend(id),
    );
    if (queue.length === 0) return;

    setPhase(run, "applying");
    let cursor = 0;

    while (cursor < queue.length && !run.stopRequested && !disposed) {
      await waitWhilePaused(run);
      if (run.stopRequested || disposed) return;

      const settings = await readSettings();
      const applyMode: ApplicationApplyMode =
        settings.applicationAutomationMode ?? DEFAULT_APPLICATION_APPLY_MODE;
      const schedule = dailyRunStore.readSchedule();
      const cap = schedule.dailySendCap;

      let waveIds: number[];
      if (cap !== null && applyMode === "autonomous_submit") {
        const sentToday = dailyRunStore.countConfirmedSendsSince(
          startOfLocalDayMs(now()),
        );
        const inFlight = dailyRunStore.countInFlightAutonomousSends();
        const remaining = Math.max(0, cap - sentToday - inFlight);
        if (remaining <= 0) {
          run.skippedCapCount += queue.length - cursor;
          dailyRunStore.updateCycle(run.cycleId, {
            skippedCapCount: run.skippedCapCount,
          });
          emitState();
          break;
        }
        waveIds = queue.slice(cursor, cursor + remaining);
        cursor += waveIds.length;
      } else {
        waveIds = queue.slice(cursor);
        cursor = queue.length;
      }

      // Re-verify uncertain-send invariant right before queueing each wave.
      const safeWaveIds = waveIds.filter(
        (id) => !dailyRunStore.hasUnsettledUncertainSend(id),
      );
      if (safeWaveIds.length === 0) continue;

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
        ? await deps.applyJobs(applyInput, applyMode)
        : applications.applyJobs(applyInput, applyMode);

      run.skippedBlockedEmployersCount += (queueResult.skipped ?? []).filter(
        (entry) => entry.reason === "employer_needs_you",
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
            return countActiveApplications(queuedInWave) === 0;
          },
          (notify) =>
            store.onChange((change) => {
              if (change.cause === "application") {
                refreshCycleApplicationCounters(run);
                emitState();
                notify();
              }
            }),
        );
      }

      refreshCycleApplicationCounters(run);
      emitState();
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

      // 2. Auto-shortlist matching eligible `found` jobs (respecting fit model & uncertain-send guard)
      setPhase(run, "shortlisting");
      const eligibleIds = dailyRunStore.findEligibleFoundJobsForCycle({
        searchId,
        sinceMs: cycleStartedAtMs,
        minFit,
      });

      if (eligibleIds.length > 0) {
        store.moveJobs({
          selection: { ids: eligibleIds },
          to: "shortlisted",
        });
      }
      dailyRunStore.updateCycle(run.cycleId, {
        shortlistedCount: eligibleIds.length,
      });
      emitState();

      if (eligibleIds.length === 0 || run.stopRequested || disposed) {
        return;
      }

      // 3. Wait for shortlist resume writing when `writeResumesOnShortlist` is enabled
      const settings = await readSettings();
      if (writesResumesOnShortlist(settings)) {
        setPhase(run, "writing_resumes");
        await waitForCondition(
          run,
          () => {
            if (!writesResumesOnShortlist(readSettingsSync())) return true;
            return countPendingResumes(eligibleIds) === 0;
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

      // 4. Apply (inheriting Settings > Applying authority, skipping blocked employers & uncertain sends, respecting dailySendCap)
      await runApplyPhase(run, eligibleIds);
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
      pausedBySuspend: false,
      pauseReason: null,
      pausedActivityByScheduler: false,
      stopRequested: false,
      resumeWaiters: [],
      pauseStateListeners: new Set<() => void>(),
      cycleJobIds: new Set<number>(),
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
    bySuspend: boolean,
  ): Promise<void> => {
    const run = activeRun;
    if (!run || run.stopRequested || disposed) return;
    if (run.paused) {
      // Never downgrade an explicit manual pause into an auto-resumable suspend pause.
      if (!bySuspend) {
        run.pausedBySuspend = false;
        run.pauseReason = reason;
        emitState();
      }
      return;
    }
    run.paused = true;
    run.pausedBySuspend = bySuspend;
    run.pauseReason = reason;
    for (const listener of run.pauseStateListeners) listener();
    releasePowerSaveBlocker();
    dailyRunStore.updateCycle(run.cycleId, {
      status: "paused",
      phase: "paused",
    });

    if (run.phaseBeforePause === "searching") {
      try {
        deps.search.stop();
      } catch {
        // Best-effort pause of in-flight search.
      }
    } else if (run.phaseBeforePause === "applying") {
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

  const resumeActiveRun = async (manual: boolean): Promise<void> => {
    const run = activeRun;
    if (!run || !run.paused || run.stopRequested || disposed) return;
    if (!manual && !run.pausedBySuspend) return;

    if (manual) deps.onExplicitStart?.();
    run.paused = false;
    run.pausedBySuspend = false;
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
    wakePauseWaiters(run);
    emitState();
    armTimer();
  };

  const stopActiveRun = async (): Promise<void> => {
    const run = activeRun;
    if (!run || disposed) return;
    run.stopRequested = true;
    run.paused = false;
    run.pausedBySuspend = false;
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
      if (control?.paused || browserClosed) {
        // Respect the person's global pause or deliberate browser close;
        // advance slot without starting unattended work or reopening the browser.
        dailyRunStore.saveSchedule(
          { nextRunAtMs: nextFutureSlotMs },
          currentNow,
        );
        armTimer();
        emitState();
        return;
      }

      launchCycle(trigger, nextFutureSlotMs);
      armTimer();
    } finally {
      dueCheckInFlight = false;
    }
  };

  const handlePowerSuspend = (): void => {
    if (disposed) return;
    if (activeRun && !activeRun.paused && !activeRun.stopRequested) {
      void pauseActiveRun("Paused while computer slept.", true);
    }
  };

  const handlePowerResume = (): void => {
    if (disposed) return;
    if (activeRun) {
      if (activeRun.paused && activeRun.pausedBySuspend) {
        void resumeActiveRun(false);
      } else {
        // Still running (or manually paused): advance nextRunAt if elapsed without stacking.
        void handleDueCheck("catch_up");
      }
      return;
    }
    void handleDueCheck("catch_up");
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
        if (activeRun?.paused) {
          await resumeActiveRun(true);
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
        await pauseActiveRun("Paused by you.", false);
        return buildState();
      }

      if (action === "resume") {
        await resumeActiveRun(true);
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
