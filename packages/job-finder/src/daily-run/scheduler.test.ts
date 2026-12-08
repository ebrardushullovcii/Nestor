import {
  DEFAULT_DAILY_RUN_TIME_LOCAL,
  JobSearchSettingsSchema,
  SubmissionOutcomeRecordSchema,
  type FoundJob,
  type JobSearchStatus,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  createActivityControlStore,
  createDailyRunStore,
  createJobSitesStore,
  createPreferencesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  computeNextDailySlotMs,
  createDailyRunScheduler,
  startOfLocalDayMs,
  type DailyRunPowerMonitor,
  type DailyRunPowerSaveBlocker,
  type DailyRunSearchPort,
} from "./scheduler";

const stores: JobStore[] = [];
const schedulers: Array<{ dispose(): void }> = [];

afterEach(() => {
  for (const scheduler of schedulers.splice(0)) scheduler.dispose();
  for (const store of stores.splice(0)) store.close();
});

function makeFoundJob(n: number, company = `Employer ${n}`): FoundJob {
  return {
    title: `Staff Engineer ${n}`,
    company,
    location: "Remote",
    workModes: ["remote"],
    url: `https://jobs.example.test/roles/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Example Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Role ${n}`,
  };
}

function createFakePowerMonitor() {
  const listeners = new Set<{ onSuspend: () => void; onResume: () => void }>();
  const port: DailyRunPowerMonitor = {
    subscribe(handlers) {
      listeners.add(handlers);
      return () => {
        listeners.delete(handlers);
      };
    },
  };
  return {
    port,
    listenerCount: () => listeners.size,
    emitSuspend: () => {
      for (const listener of [...listeners]) listener.onSuspend();
    },
    emitResume: () => {
      for (const listener of [...listeners]) listener.onResume();
    },
  };
}

function createFakePowerSaveBlocker() {
  let nextId = 1;
  const active = new Set<number>();
  let totalAcquired = 0;
  const port: DailyRunPowerSaveBlocker = {
    acquire() {
      const id = nextId++;
      active.add(id);
      totalAcquired += 1;
      return id;
    },
    release(id) {
      active.delete(id);
    },
  };
  return {
    port,
    activeCount: () => active.size,
    totalAcquired: () => totalAcquired,
  };
}

function createFakeTimerHarness() {
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (handle: ReturnType<typeof setTimeout>) => {
      timers.delete(handle as unknown as number);
    },
    pendingCount: () => timers.size,
    fireAll: () => {
      for (const [id, entry] of [...timers.entries()]) {
        timers.delete(id);
        entry.fn();
      }
    },
  };
}

function addEnabledSite(store: JobStore) {
  createJobSitesStore(store).add({
    text: "https://jobs.example.test",
  });
}

function createFakeSearch(
  store: JobStore,
  onStart: (
    searchId: string,
    settings: ReturnType<typeof JobSearchSettingsSchema.parse>,
    emit: (status: JobSearchStatus) => void,
  ) => Promise<void> | void,
): {
  port: DailyRunSearchPort;
  startedCalls: Array<ReturnType<typeof JobSearchSettingsSchema.parse>>;
  stopCalls: number;
} {
  let seq = 0;
  let current: JobSearchStatus = {
    search: null,
    sources: [],
    progress: null,
    sourceRevision: 0,
  };
  const listeners = new Set<(status: JobSearchStatus) => void>();
  const startedCalls: Array<ReturnType<typeof JobSearchSettingsSchema.parse>> =
    [];
  let stopCalls = 0;

  const emit = (status: JobSearchStatus) => {
    current = status;
    for (const listener of [...listeners]) listener(status);
  };

  return {
    startedCalls,
    get stopCalls() {
      return stopCalls;
    },
    port: {
      async start(settings) {
        const parsed = JobSearchSettingsSchema.parse(settings);
        startedCalls.push(parsed);
        seq += 1;
        const record = store.searches.start(parsed, 1);
        emit({
          search: record,
          sources: [],
          progress: null,
          sourceRevision: seq,
        });
        await onStart(record.id, parsed, emit);
        return current;
      },
      stop() {
        stopCalls += 1;
        if (current.search && current.search.state === "running") {
          const stopped = store.searches.finish(
            current.search.id,
            "stopped",
            null,
          );
          emit({
            search: stopped,
            sources: [],
            progress: null,
            sourceRevision: seq,
          });
        }
      },
      getStatus: () => current,
      onStatus: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}

describe("Daily run scheduler", () => {
  it("computes local wall-clock slots and local day starts accurately", () => {
    const beforeNine = new Date(2026, 11, 8, 8, 15, 0, 0).getTime();
    const expectedTodayNine = new Date(2026, 11, 8, 9, 0, 0, 0).getTime();
    expect(computeNextDailySlotMs(beforeNine, DEFAULT_DAILY_RUN_TIME_LOCAL)).toBe(
      expectedTodayNine,
    );

    const atNine = expectedTodayNine;
    const expectedTomorrowNine = new Date(2026, 11, 9, 9, 0, 0, 0).getTime();
    expect(computeNextDailySlotMs(atNine, DEFAULT_DAILY_RUN_TIME_LOCAL)).toBe(
      expectedTomorrowNine,
    );

    expect(startOfLocalDayMs(beforeNine)).toBe(
      new Date(2026, 11, 8, 0, 0, 0, 0).getTime(),
    );
  });

  it("chains Search (Quick/Week) -> Auto-shortlist -> Resume write -> Apply with Settings authority and releases powerSaveBlocker on finish", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);

    const prefs = createPreferencesStore(store);
    prefs.settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: true,
      },
    });

    const blocker = createFakePowerSaveBlocker();
    const pm = createFakePowerMonitor();
    const timers = createFakeTimerHarness();
    const applications = createApplicationStore(store);

    let savedIds: number[] = [];
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [makeFoundJob(1, "Acme"), makeFoundJob(2, "LowFitCo")],
      });
      savedIds = added;
      store.setFit([
        {
          id: added[0]!,
          score: 88,
          summary: "Strong fit",
          reasons: ["Exact match"],
          gaps: [],
        },
        {
          id: added[1]!,
          score: 35,
          summary: "Weak fit",
          reasons: [],
          gaps: ["Unrelated"],
        },
      ]);
      store.searches.count(searchId, { found: 2, added: 2, scored: 2 });
      const done = store.searches.finish(searchId, "done", null);
      emit({
        search: done,
        sources: [],
        progress: null,
        sourceRevision: 1,
      });
    });

    // Simulate ResumeService completing shortlisted resumes asynchronously.
    store.onChange((change) => {
      if (change.cause === "move" && change.stages.includes("shortlisted")) {
        queueMicrotask(() => {
          approveOriginalResumesForTests(store, [savedIds[0]!]);
          store.notify({
            cause: "resume",
            stages: ["shortlisted", "resume"],
            ids: [savedIds[0]!],
            searchId: null,
          });
        });
      }
    });

    const wakeApplications = vi.fn(() => {
      // Simulate ApplicationService submitting the queued job.
      queueMicrotask(() => {
        store
          .sql(
            "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
          )
          .run(Date.now(), savedIds[0]!);
        store.notify({
          cause: "application",
          stages: ["applied"],
          ids: [savedIds[0]!],
          searchId: null,
        });
      });
    });

    const scheduler = createDailyRunScheduler({
      store,
      applications,
      powerMonitor: pm.port,
      powerSaveBlocker: blocker.port,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      search: search.port,
      wakeApplications,
    });
    schedulers.push(scheduler);
    scheduler.start();

    expect(blocker.activeCount()).toBe(0);
    expect(scheduler.getState().schedule.enabled).toBe(false);

    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();

    expect(search.startedCalls).toHaveLength(1);
    expect(search.startedCalls[0]).toMatchObject({
      depth: "quick",
      postedWithin: "week",
      sites: { all: true, except: [] },
    });
    expect(wakeApplications).toHaveBeenCalledTimes(1);

    const state = scheduler.getState();
    expect(state.activeCycle).toBeNull();
    expect(state.lastCycle).toMatchObject({
      status: "completed",
      foundCount: 2,
      shortlistedCount: 1,
      appliedCount: 1,
      sentCount: 1,
      needsYouCount: 0,
    });
    expect(state.sentToday).toBe(1);
    expect(state.applyMode).toBe("autonomous_submit");
    // Job 1 applied in autonomous_submit; Job 2 stayed in found (below balanced floor).
    expect(applications.forJobs([savedIds[0]!])[0]?.mode).toBe(
      "autonomous_submit",
    );
    expect(store.getJob(savedIds[1]!)?.stage).toBe("found");
    // powerSaveBlocker was acquired only during the run and cleanly released.
    expect(blocker.totalAcquired()).toBe(1);
    expect(blocker.activeCount()).toBe(0);
  });

  it("supports writeResumesOnShortlist=false and Fill only (confirm_before_submit) mode", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);

    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "confirm_before_submit",
        writeResumesOnShortlist: false,
      },
    });

    const applications = createApplicationStore(store);
    let savedId = 0;
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [makeFoundJob(1, "FillOnlyCo")],
      });
      savedId = added[0]!;
      store.setFit([
        {
          id: savedId,
          score: 91,
          summary: "Great fit",
          reasons: ["Strong match"],
          gaps: [],
        },
      ]);
      store.searches.count(searchId, { found: 1, added: 1, scored: 1 });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });

    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: search.port,
      wakeApplications: () => {
        queueMicrotask(() => {
          store
            .sql("UPDATE applications SET state = 'ready' WHERE job_id = ?")
            .run(savedId);
          store.notify({
            cause: "application",
            stages: ["resume", "applied"],
            ids: [savedId],
            searchId: null,
          });
        });
      },
    });
    schedulers.push(scheduler);
    scheduler.start();

    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();

    const row = applications.forJobs([savedId])[0]!;
    expect(row.mode).toBe("confirm_before_submit");
    expect(row.state).toBe("ready");
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      shortlistedCount: 1,
      appliedCount: 1,
      sentCount: 0,
    });
  });

  it("coalesces multiple missed slots into at most ONE catch-up run on launch/wake and never stacks across rapid wake events or running slots", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: { writeResumesOnShortlist: false },
    });

    // Simulate a schedule whose nextRunAt was 3 days ago (missed 3 daily slots).
    let fakeNow = new Date(2026, 11, 8, 11, 30, 0, 0).getTime();
    const threeDaysAgoNine = new Date(2026, 11, 5, 9, 0, 0, 0).getTime();
    createDailyRunStore(store).saveSchedule(
      {
        enabled: true,
        timeLocal: "09:00",
        nextRunAtMs: threeDaysAgoNine,
      },
      threeDaysAgoNine,
    );

    const pm = createFakePowerMonitor();
    const timers = createFakeTimerHarness();
    let releaseSearch!: () => void;
    const searchGate = new Promise<void>((resolve) => {
      releaseSearch = resolve;
    });

    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      void searchGate.then(() => {
        const done = store.searches.finish(searchId, "done", null);
        emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
      });
    });

    const scheduler = createDailyRunScheduler({
      store,
      now: () => fakeNow,
      powerMonitor: pm.port,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      search: search.port,
    });
    schedulers.push(scheduler);
    scheduler.start();

    // Wait a tick for async due check to start the single catch-up cycle.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(search.startedCalls).toHaveLength(1);
    expect(scheduler.getState().activeCycle?.trigger).toBe("catch_up");

    // Next run was immediately advanced to tomorrow 09:00 (not stacked!).
    const expectedNext = new Date(2026, 11, 9, 9, 0, 0, 0).getTime();
    expect(Date.parse(scheduler.getState().schedule.nextRunAt!)).toBe(
      expectedNext,
    );

    // Rapid wake events & even advancing clock past tomorrow 09:00 while STILL running
    // must advance nextRunAt and continue the running cycle — never stack a second run!
    pm.emitResume();
    pm.emitResume();
    fakeNow = new Date(2026, 11, 9, 9, 5, 0, 0).getTime();
    timers.fireAll();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(search.startedCalls).toHaveLength(1);
    expect(Date.parse(scheduler.getState().schedule.nextRunAt!)).toBe(
      new Date(2026, 11, 10, 9, 0, 0, 0).getTime(),
    );

    releaseSearch();
    await scheduler.whenIdle();
    expect(search.startedCalls).toHaveLength(1);
    expect(scheduler.getState().lastCycle?.status).toBe("completed");
  });

  it("never auto-requeues or replays uncertain sends across wake, restart, or new cycles", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });

    const applications = createApplicationStore(store);
    const { added: existing } = store.saveFoundJobs({
      searchId: "old_search",
      jobs: [makeFoundJob(10, "UncertainCo"), makeFoundJob(11, "FailedUncertainCo")],
    });
    approveOriginalResumesForTests(store, existing);
    applications.applyJobs({ selection: { ids: existing } });

    const uncertainReceipt1 = SubmissionOutcomeRecordSchema.parse({
      id: "uncertain_1",
      preflightId: "preflight_1",
      idempotencyKey: "send_1",
      authorityEnvelopeId: "permission_1",
      authorityRevision: 1,
      jobId: String(existing[0]!),
      applicationRecordId: "application_1",
      runId: "application_run_1",
      resultId: "application_1_attempt_1",
      outcome: "outcome_uncertain",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    const uncertainReceipt2 = SubmissionOutcomeRecordSchema.parse({
      id: "uncertain_2",
      preflightId: "preflight_2",
      idempotencyKey: "send_2",
      authorityEnvelopeId: "permission_2",
      authorityRevision: 1,
      jobId: String(existing[1]!),
      applicationRecordId: "application_2",
      runId: "application_run_2",
      resultId: "application_2_attempt_1",
      outcome: "outcome_uncertain",
      attemptedAt: new Date().toISOString(),
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    store
      .sql(
        "UPDATE applications SET state = 'uncertain', submission_outcome_json = ? WHERE job_id = ?",
      )
      .run(JSON.stringify(uncertainReceipt1), existing[0]!);
    store
      .sql(
        "UPDATE applications SET state = 'failed', submission_outcome_json = ? WHERE job_id = ?",
      )
      .run(JSON.stringify(uncertainReceipt2), existing[1]!);

    // Simulate a previously running cycle interrupted by restart + due catch-up slot.
    const daily = createDailyRunStore(store);
    const oldCycle = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: Date.now() - 3_600_000,
    });
    daily.saveSchedule(
      {
        enabled: true,
        nextRunAtMs: Date.now() - 60_000,
      },
      Date.now() - 60_000,
    );

    const applyCalls: number[][] = [];
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      // Search sees the same postings again plus one brand-new posting.
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [makeFoundJob(12, "FreshCo")],
      });
      store.setFit([
        {
          id: added[0]!,
          score: 85,
          summary: "Strong match",
          reasons: ["Good"],
          gaps: [],
        },
      ]);
      store.searches.count(searchId, { found: 3, added: 1, scored: 1 });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });

    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: search.port,
      applyJobs: (input, mode) => {
        if ("ids" in input.selection) applyCalls.push([...input.selection.ids]);
        const result = applications.applyJobs(input, mode);
        queueMicrotask(() => {
          for (const id of result.queuedJobIds ?? []) {
            store
              .sql(
                "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
              )
              .run(Date.now(), id);
          }
          store.notify({
            cause: "application",
            stages: ["applied"],
            ids: result.queuedJobIds ?? null,
            searchId: null,
          });
        });
        return result;
      },
    });
    schedulers.push(scheduler);
    scheduler.start();
    await new Promise((resolve) => setTimeout(resolve, 15));
    await scheduler.whenIdle();

    // Interrupted cycle was cleanly marked stopped.
    expect(daily.getCycle(oldCycle.id)?.status).toBe("stopped");
    // Neither uncertain job was ever passed to applyJobs or altered.
    expect(applyCalls.flat()).not.toContain(existing[0]!);
    expect(applyCalls.flat()).not.toContain(existing[1]!);
    expect(applications.forJobs([existing[0]!])[0]?.state).toBe("uncertain");
    expect(applications.forJobs([existing[1]!])[0]?.state).toBe("failed");
    // The fresh job succeeded cleanly.
    expect(scheduler.getState().lastCycle?.sentCount).toBe(1);
  });

  it("enforces dailySendCap across waves without letting one job's Needs you stop unrelated jobs", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });

    const applications = createApplicationStore(store);
    let foundIds: number[] = [];
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [
          makeFoundJob(1, "NeedsYouCo"),
          makeFoundJob(2, "SendCo1"),
          makeFoundJob(3, "SendCo2"),
          makeFoundJob(4, "CappedOutCo"),
        ],
      });
      foundIds = added;
      store.setFit([
        { id: added[0]!, score: 95, summary: "Fit", reasons: [], gaps: [] },
        { id: added[1]!, score: 90, summary: "Fit", reasons: [], gaps: [] },
        { id: added[2]!, score: 85, summary: "Fit", reasons: [], gaps: [] },
        { id: added[3]!, score: 80, summary: "Fit", reasons: [], gaps: [] },
      ]);
      store.searches.count(searchId, { found: 4, added: 4, scored: 4 });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });

    const queuedWaves: number[][] = [];
    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: search.port,
      applyJobs: (input, mode) => {
        const wave = "ids" in input.selection ? [...input.selection.ids] : [];
        queuedWaves.push(wave);
        const result = applications.applyJobs(input, mode);
        queueMicrotask(() => {
          for (const id of result.queuedJobIds ?? []) {
            if (id === foundIds[0]) {
              // First job hits Needs you — must NOT stop unrelated jobs!
              store
                .sql("UPDATE applications SET state = 'needs_you' WHERE job_id = ?")
                .run(id);
            } else {
              store
                .sql(
                  "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
                )
                .run(Date.now(), id);
            }
          }
          store.notify({
            cause: "application",
            stages: ["applied"],
            ids: result.queuedJobIds ?? null,
            searchId: null,
          });
        });
        return result;
      },
    });
    schedulers.push(scheduler);
    scheduler.start();
    scheduler.update({ enabled: true, dailySendCap: 2 });

    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();

    // Wave 1 queued 2 jobs (cap=2): NeedsYouCo -> needs_you, SendCo1 -> submitted (1/2 sent).
    // Wave 2 queued 1 job (remaining=1): SendCo2 -> submitted (2/2 sent).
    // CappedOutCo was NOT queued (skippedCapCount = 1).
    expect(queuedWaves).toEqual([[foundIds[0]!, foundIds[1]!], [foundIds[2]!]]);
    expect(applications.forJobs([foundIds[3]!])).toHaveLength(0);
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      sentCount: 2,
      needsYouCount: 1,
      skippedCapCount: 1,
    });
  });

  it("pauses on powerMonitor suspend, releases powerSaveBlocker, auto-resumes on wake, and tears down cleanly on dispose()", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: { writeResumesOnShortlist: false },
    });

    const pm = createFakePowerMonitor();
    const blocker = createFakePowerSaveBlocker();
    const timers = createFakeTimerHarness();

    let searchCount = 0;
    let completeSecondSearch!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      completeSecondSearch = resolve;
    });

    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      searchCount += 1;
      if (searchCount === 2) {
        void secondGate.then(() => {
          const done = store.searches.finish(searchId, "done", null);
          emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
        });
      }
      // First search stays running until suspend pauses it.
    });

    const scheduler = createDailyRunScheduler({
      store,
      powerMonitor: pm.port,
      powerSaveBlocker: blocker.port,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      search: search.port,
    });
    schedulers.push(scheduler);
    scheduler.start();
    scheduler.update({ enabled: true, timeLocal: "09:00" });

    expect(pm.listenerCount()).toBe(1);
    expect(blocker.activeCount()).toBe(0);

    await scheduler.action({ action: "run_now" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(blocker.activeCount()).toBe(1);
    expect(scheduler.getState().activeCycle?.phase).toBe("searching");

    // Computer suspends -> cycle pauses and powerSaveBlocker is released immediately.
    pm.emitSuspend();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(blocker.activeCount()).toBe(0);
    expect(scheduler.getState().paused).toBe(true);
    expect(scheduler.getState().activeCycle?.status).toBe("paused");

    // Computer wakes -> suspend-paused cycle resumes and re-acquires powerSaveBlocker.
    pm.emitResume();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(blocker.activeCount()).toBe(1);
    expect(scheduler.getState().paused).toBe(false);
    expect(searchCount).toBe(2);

    // User manually pauses -> wake must NOT auto-resume a manual pause!
    await scheduler.action({ action: "pause" });
    expect(blocker.activeCount()).toBe(0);
    expect(scheduler.getState().paused).toBe(true);
    pm.emitResume();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(scheduler.getState().paused).toBe(true);
    expect(blocker.activeCount()).toBe(0);

    // Dispose (simulating window-all-closed / quit) releases everything synchronously.
    completeSecondSearch();
    scheduler.dispose();
    expect(blocker.activeCount()).toBe(0);
    expect(pm.listenerCount()).toBe(0);
    expect(timers.pendingCount()).toBe(0);
  });

  it("respects global activity pause on unattended due slots without launching a cycle", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);

    createActivityControlStore(store).save({
      paused: true,
      pausedAt: new Date().toISOString(),
      reason: "User paused Job Finder",
    });
    createDailyRunStore(store).saveSchedule({
      enabled: true,
      nextRunAtMs: Date.now() - 60_000,
    });

    const search = createFakeSearch(store, () => {});
    const scheduler = createDailyRunScheduler({
      store,
      search: search.port,
    });
    schedulers.push(scheduler);
    scheduler.start();

    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(search.startedCalls).toHaveLength(0);
    expect(scheduler.getState().activeCycle).toBeNull();
  });
});
