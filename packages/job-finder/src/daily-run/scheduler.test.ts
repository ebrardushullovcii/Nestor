import {
  aiAccessNeedsYouBlocks,
  aiAccessStatus,
  createJobFinderAiClientFromEnvironment,
  getAiProviderAccessFailure,
  resetAiAccessForTests,
  type AiAccessBlock,
  type AiAccessStatus,
} from "@nestor/ai-providers";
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

import type { AiAccessWatch } from "../internal/ai-access-watch";
import {
  computeNextDailySlotMs,
  createDailyRunScheduler,
  startOfLocalDayMs,
  type DailyRunPowerMonitor,
  type DailyRunPowerSaveBlocker,
  type DailyRunSchedulerDeps,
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
    expect(
      computeNextDailySlotMs(beforeNine, DEFAULT_DAILY_RUN_TIME_LOCAL),
    ).toBe(expectedTodayNine);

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
      postedWithin: "month",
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
      jobs: [
        makeFoundJob(10, "UncertainCo"),
        makeFoundJob(11, "FailedUncertainCo"),
      ],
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
                .sql(
                  "UPDATE applications SET state = 'needs_you' WHERE job_id = ?",
                )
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
          emit({
            search: done,
            sources: [],
            progress: null,
            sourceRevision: 1,
          });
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

  it("accounts for already in-flight autonomous sends when enforcing dailySendCap", async () => {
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
    // Pre-existing in-flight autonomous send (queued/running) takes the sole slot for dailySendCap=1.
    const { added: existing } = store.saveFoundJobs({
      searchId: "prior_search",
      jobs: [makeFoundJob(50, "InFlightCo")],
    });
    approveOriginalResumesForTests(store, existing);
    applications.applyJobs(
      { selection: { ids: existing } },
      "autonomous_submit",
    );

    let freshId = 0;
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [makeFoundJob(51, "OverCapCo")],
      });
      freshId = added[0]!;
      store.setFit([
        { id: freshId, score: 92, summary: "Fit", reasons: [], gaps: [] },
      ]);
      store.searches.count(searchId, { found: 1, added: 1, scored: 1 });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });

    const applyCalls: number[][] = [];
    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: search.port,
      applyJobs: (input, mode) => {
        if ("ids" in input.selection) applyCalls.push([...input.selection.ids]);
        return applications.applyJobs(input, mode);
      },
    });
    schedulers.push(scheduler);
    scheduler.start();
    scheduler.update({ enabled: true, dailySendCap: 1 });

    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();

    expect(applyCalls).toHaveLength(0);
    expect(applications.forJobs([freshId])).toHaveLength(0);
    expect(scheduler.getState().lastCycle?.skippedCapCount).toBe(1);
  });

  it("clears scheduler-owned global activity pause synchronously on dispose()", async () => {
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
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [makeFoundJob(60, "PauseDisposeCo")],
      });
      store.setFit([
        { id: added[0]!, score: 90, summary: "Fit", reasons: [], gaps: [] },
      ]);
      store.searches.count(searchId, { found: 1, added: 1, scored: 1 });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });

    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: search.port,
    });
    schedulers.push(scheduler);
    scheduler.start();

    await scheduler.action({ action: "run_now" });
    // Wait until scheduler enters applying phase and queues the job.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(scheduler.getState().activeCycle?.phase).toBe("applying");

    // Pause Daily run during applying -> persists global activity pause.
    await scheduler.action({ action: "pause" });
    expect(createActivityControlStore(store).read().paused).toBe(true);

    // Closing Nestor (dispose) while paused must release the scheduler-owned activity pause.
    scheduler.dispose();
    expect(createActivityControlStore(store).read().paused).toBe(false);
  });

  it("respects deliberate browser close on unattended due ticks without calling search.start", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createDailyRunStore(store).saveSchedule({
      enabled: true,
      nextRunAtMs: Date.now() - 60_000,
    });

    const search = createFakeSearch(store, () => {});
    const scheduler = createDailyRunScheduler({
      store,
      search: search.port,
      isBrowserClosedByPerson: () => true,
    });
    schedulers.push(scheduler);
    scheduler.start();

    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(search.startedCalls).toHaveLength(0);
    expect(scheduler.getState().activeCycle).toBeNull();
    // Slot was advanced into the future so it won't spin.
    expect(
      Date.parse(scheduler.getState().schedule.nextRunAt!),
    ).toBeGreaterThan(Date.now());
  });

  it("waits for an active manual search to finish instead of adopting it for Daily run", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });

    // Start a manual search first (different depth/date range).
    const manualSearch = store.searches.start(
      {
        depth: "thorough",
        postedWithin: "month",
        sites: { all: true, except: [] },
        picky: "balanced",
        note: "",
      },
      1,
    );
    const { added: manualAdded } = store.saveFoundJobs({
      searchId: manualSearch.id,
      jobs: [makeFoundJob(70, "ManualOnlyCo")],
    });
    store.setFit([
      {
        id: manualAdded[0]!,
        score: 95,
        summary: "Manual fit",
        reasons: [],
        gaps: [],
      },
    ]);

    const listeners = new Set<() => void>();
    let currentSearch = manualSearch;
    const startedIds: string[] = [];
    const searchPort: DailyRunSearchPort = {
      start: (settings) => {
        const record = store.searches.start(settings, 1);
        startedIds.push(record.id);
        currentSearch = record;
        const { added } = store.saveFoundJobs({
          searchId: record.id,
          jobs: [makeFoundJob(71, "DailyRunCo")],
        });
        store.setFit([
          {
            id: added[0]!,
            score: 91,
            summary: "Daily fit",
            reasons: [],
            gaps: [],
          },
        ]);
        store.searches.count(record.id, { found: 1, added: 1, scored: 1 });
        currentSearch = store.searches.finish(record.id, "done", null)!;
        for (const fn of listeners) fn();
        return Promise.resolve({
          search: currentSearch,
          sources: [],
          progress: null,
          sourceRevision: 1,
        });
      },
      stop: () => {},
      getStatus: () => ({
        search: currentSearch,
        sources: [],
        progress: null,
        sourceRevision: 1,
      }),
      onStatus: (listener) => {
        const wrapped = () =>
          listener({
            search: currentSearch,
            sources: [],
            progress: null,
            sourceRevision: 1,
          });
        listeners.add(wrapped);
        return () => listeners.delete(wrapped);
      },
    };

    const applications = createApplicationStore(store);
    const appliedIds: number[] = [];
    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: searchPort,
      applyJobs: (input, mode) => {
        if ("ids" in input.selection) appliedIds.push(...input.selection.ids);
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

    await scheduler.action({ action: "run_now" });
    await new Promise((resolve) => setTimeout(resolve, 15));
    // While the manual search is still running, Daily run has NOT started its search or adopted manualSearch.
    expect(startedIds).toHaveLength(0);

    // Finish the manual search -> Daily run now starts its own Quick/Week search and only applies to DailyRunCo.
    currentSearch = store.searches.finish(manualSearch.id, "done", null)!;
    for (const fn of listeners) fn();
    await scheduler.whenIdle();

    // Daily run waited and launched its own search instead of adopting the manual search,
    // and backlog intake picked up both eligible in-window found jobs in fit order.
    expect(startedIds).toHaveLength(1);
    expect(startedIds[0]).not.toBe(manualSearch.id);
    expect(appliedIds).toHaveLength(2);
    expect(appliedIds[0]).toBe(manualAdded[0]!);
    expect(scheduler.getState().lastCycle?.searchId).toBe(startedIds[0]);
  });

  it("never inherits latest manual search picky='open', resolves persisted selectivity/minFit, emits live search foundCount, and passes quietNeedsYou", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });

    // Record a prior manual search with picky="open". Daily run must NEVER inherit it.
    const priorOpenSearch = store.searches.start(
      {
        depth: "quick",
        postedWithin: "week",
        sites: { all: true, except: [] },
        picky: "open",
        note: "",
      },
      1,
    );
    store.searches.finish(priorOpenSearch.id, "done", null);

    const applications = createApplicationStore(store);
    let releaseSearch!: () => void;
    const searchGate = new Promise<void>((resolve) => {
      releaseSearch = resolve;
    });
    let savedIds: number[] = [];
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [
          makeFoundJob(80, "LowFitCo"),
          makeFoundJob(81, "MidFitCo"),
          makeFoundJob(82, "StrongFitCo"),
        ],
      });
      savedIds = added;
      store.setFit([
        { id: added[0]!, score: 22, summary: "Low", reasons: [], gaps: [] },
        { id: added[1]!, score: 68, summary: "Good", reasons: [], gaps: [] },
        { id: added[2]!, score: 86, summary: "Strong", reasons: [], gaps: [] },
      ]);
      // Emit intermediate progress while search is STILL running.
      store.searches.count(searchId, { found: 3, added: 3, scored: 3 });
      const runningRecord = store.searches.get(searchId)!;
      emit({
        search: runningRecord,
        sources: [],
        progress: null,
        sourceRevision: 1,
      });
      void searchGate.then(() => {
        const done = store.searches.finish(searchId, "done", null);
        emit({ search: done, sources: [], progress: null, sourceRevision: 2 });
      });
    });

    const receivedApplyInputs: Array<{
      ids: number[];
      quietNeedsYou?: boolean | undefined;
    }> = [];
    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: search.port,
      applyJobs: (input, mode) => {
        receivedApplyInputs.push({
          ids: "ids" in input.selection ? [...input.selection.ids] : [],
          quietNeedsYou: input.quietNeedsYou,
        });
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

    // Default when unset: Good (65+), completely ignoring prior manual picky="open".
    expect(scheduler.getState().effectiveMinFit).toBe(65);
    expect(scheduler.getState().schedule.minFit).toBeNull();

    const observedSearchFoundCounts: number[] = [];
    scheduler.onStateChange((state) => {
      if (state.activeCycle?.phase === "searching") {
        observedSearchFoundCounts.push(state.activeCycle.foundCount);
      }
    });

    await scheduler.action({ action: "run_now" });
    await vi.waitFor(() => expect(observedSearchFoundCounts).toContain(3));
    expect(scheduler.getState().activeCycle?.phase).toBe("searching");
    expect(scheduler.getState().activeCycle?.foundCount).toBe(3);

    releaseSearch();
    await scheduler.whenIdle();

    expect(search.startedCalls[0]?.picky).toBe("balanced");
    // Only fit >= 65 (MidFitCo=68, StrongFitCo=86) were shortlisted/applied; LowFitCo=22 was excluded.
    expect(receivedApplyInputs).toHaveLength(1);
    expect(receivedApplyInputs[0]?.quietNeedsYou).toBe(true);
    expect(
      [...(receivedApplyInputs[0]?.ids ?? [])].sort((a, b) => a - b),
    ).toEqual([savedIds[1]!, savedIds[2]!].sort((a, b) => a - b));
    expect(receivedApplyInputs[0]?.ids).not.toContain(savedIds[0]!);
    expect(store.getJob(savedIds[0]!)?.stage).toBe("found");

    // Explicit Daily run fit-band override (75+) persists and overrides selectivity.
    const updated = scheduler.update({ minFit: 75 });
    expect(updated.schedule.minFit).toBe(75);
    expect(updated.effectiveMinFit).toBe(75);

    // Clearing schedule.minFit falls back to profile_settings selectivity ("best_matches" -> 85).
    createPreferencesStore(store).settings.patch({
      fields: {
        "aiBehavior.jobSearch.selectivity": "best_matches",
      },
    });
    const cleared = scheduler.update({ minFit: null });
    expect(cleared.schedule.minFit).toBeNull();
    expect(cleared.effectiveMinFit).toBe(85);
    expect(scheduler.getState().schedule.postedWithin).toBe("month");
    expect(
      scheduler.update({ postedWithin: "any" }).schedule.postedWithin,
    ).toBe("any");

    const secondRun = createFakeSearch(store, (searchId, _settings, emit) => {
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });
    const scheduler2 = createDailyRunScheduler({
      store,
      applications,
      search: secondRun.port,
    });
    schedulers.push(scheduler2);
    scheduler2.start();
    expect(scheduler2.getState().schedule.postedWithin).toBe("any");
    await scheduler2.action({ action: "run_now" });
    await scheduler2.whenIdle();
    expect(secondRun.startedCalls[0]).toMatchObject({
      depth: "quick",
      postedWithin: "any",
    });

    scheduler2.update({ postedWithin: "week" });
    await scheduler2.action({ action: "run_now" });
    await scheduler2.whenIdle();
    expect(secondRun.startedCalls[1]).toMatchObject({
      depth: "quick",
      postedWithin: "week",
    });
  });

  it("pauses Daily run cleanly on ai_account refusal during searching and auto-resumes the parked search once AI access recovers", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);

    const blocker = createFakePowerSaveBlocker();
    const timers = createFakeTimerHarness();
    const applications = createApplicationStore(store);

    let aiStatus: AiAccessStatus = "available";
    const changeListeners = new Set<(status: AiAccessStatus) => void>();
    const refusalListeners = new Set<(block: AiAccessBlock) => void>();
    const letCallsThrough = vi.fn();
    const checkAgain = vi.fn(() => true);
    const aiAccess: AiAccessWatch = {
      status: () => aiStatus,
      onChange: (listener) => {
        changeListeners.add(listener);
        return () => changeListeners.delete(listener);
      },
      onRefused: (listener) => {
        refusalListeners.add(listener);
        return () => refusalListeners.delete(listener);
      },
      onRecheck: () => () => undefined,
      letCallsThrough,
      checkAgain,
    };

    let activeSearchId = "";
    let emitSearch!: (status: JobSearchStatus) => void;
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      activeSearchId = searchId;
      emitSearch = emit;
    });

    const scheduler = createDailyRunScheduler({
      store,
      applications,
      powerSaveBlocker: blocker.port,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      search: search.port,
      aiAccess,
    });
    schedulers.push(scheduler);
    scheduler.start();

    await scheduler.action({ action: "run_now" });
    await vi.waitFor(() => expect(activeSearchId).not.toBe(""));
    expect(blocker.activeCount()).toBe(1);

    // Simulate a weekly usage-limit 429 refusal: search parks (state stays running)
    // and Daily run pauses cleanly with the formatted reset window.
    aiStatus = "blocked";
    const block: AiAccessBlock = {
      id: "blk_weekly_quota",
      provider: "https://model.example.test",
      reason: "funding",
      owner: "person",
      message: "Your AI account has run out of credit.",
      providerMessage: "Weekly usage limit reached — resets in 4d 21h.",
      actionUrl: "https://model.example.test/console/go",
      since: new Date().toISOString(),
    };
    for (const listener of refusalListeners) listener(block);
    for (const listener of changeListeners) listener("blocked");

    await vi.waitFor(() => {
      const state = scheduler.getState();
      expect(state.paused).toBe(true);
      expect(state.activeCycle?.status).toBe("paused");
      expect(state.activeCycle?.phase).toBe("paused");
    });
    expect(scheduler.getState().pauseReason).toContain("resets in 4d 21h");
    expect(scheduler.getState().pauseReason).toContain("Settings > AI");
    expect(blocker.activeCount()).toBe(0);
    // Preserves the parked search queue rather than calling search.stop().
    expect(search.stopCalls).toBe(0);

    // Account recovers: Daily run resumes and attaches to the same search without starting a duplicate.
    aiStatus = "available";
    for (const listener of changeListeners) listener("available");
    await vi.waitFor(() => {
      expect(scheduler.getState().paused).toBe(false);
      expect(scheduler.getState().activeCycle?.phase).toBe("searching");
    });
    expect(search.startedCalls).toHaveLength(1);
    expect(blocker.activeCount()).toBe(1);

    // Parked search finishes cleanly -> cycle completes.
    const done = store.searches.finish(activeSearchId, "done", null);
    emitSearch({
      search: done,
      sources: [],
      progress: null,
      sourceRevision: 2,
    });
    await scheduler.whenIdle();
    expect(scheduler.getState().activeCycle).toBeNull();
    expect(scheduler.getState().lastCycle?.status).toBe("completed");
    expect(blocker.activeCount()).toBe(0);

    // Unattended scheduled tick skips before the quota reset window, then probes recovery once the reset window elapses.
    const nowMs = new Date(2026, 11, 9, 9, 0, 0, 0).getTime();
    let clock = nowMs;
    const resetAtMs = new Date(2026, 11, 11, 8, 0, 0, 0).getTime();
    const timers2 = createFakeTimerHarness();
    let probeSearchId = "";
    const search2 = createFakeSearch(store, (searchId, _settings, emit) => {
      probeSearchId = searchId;
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });
    const probeLetCallsThrough = vi.fn(() => {
      aiStatus = "available";
    });
    const probeAiAccess: AiAccessWatch = {
      ...aiAccess,
      letCallsThrough: probeLetCallsThrough,
      nextRetryAtMs: () => (aiStatus === "blocked" ? resetAtMs : null),
    };
    const scheduler2 = createDailyRunScheduler({
      store,
      applications,
      now: () => clock,
      setTimer: timers2.setTimer,
      clearTimer: timers2.clearTimer,
      search: search2.port,
      aiAccess: probeAiAccess,
    });
    schedulers.push(scheduler2);
    scheduler2.start();
    scheduler2.update({ enabled: true, timeLocal: "09:00" });
    aiStatus = "blocked";
    // Day 1 (before resetAtMs): skips without launching a doomed cycle.
    clock = new Date(2026, 11, 10, 9, 1, 0, 0).getTime();
    timers2.fireAll();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(search2.startedCalls).toHaveLength(0);
    expect(probeLetCallsThrough).not.toHaveBeenCalled();
    expect(scheduler2.getState().activeCycle).toBeNull();

    // Day 2 (after resetAtMs): automatically probes recovery so a stale block never suppresses future runs.
    clock = new Date(2026, 11, 11, 9, 1, 0, 0).getTime();
    timers2.fireAll();
    await vi.waitFor(() => expect(probeSearchId).not.toBe(""));
    await scheduler2.whenIdle();
    expect(probeLetCallsThrough).toHaveBeenCalledTimes(1);
    expect(search2.startedCalls).toHaveLength(1);
  });

  it("keeps quota-failed applications pending in the paused cycle without setting global activityControl pause, and finishes cleanly after recovery", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: { writeResumesOnShortlist: false },
    });

    const blocker = createFakePowerSaveBlocker();
    const applications = createApplicationStore(store);
    const activityStore = createActivityControlStore(store);

    let aiStatus: AiAccessStatus = "available";
    const changeListeners = new Set<(status: AiAccessStatus) => void>();
    const refusalListeners = new Set<(block: AiAccessBlock) => void>();
    const letCallsThrough = vi.fn(() => {
      aiStatus = "available";
    });
    const checkAgain = vi.fn(() => {
      // Simulate ApplicationService.checkWithOneApplication re-queueing the quota-failed row.
      store
        .sql(
          "UPDATE applications SET state = 'queued', error = NULL WHERE job_id = ?",
        )
        .run(appliedJobId);
      store.notify({
        cause: "application",
        stages: ["applied"],
        ids: [appliedJobId],
        searchId: null,
      });
      return true;
    });
    const aiAccess: AiAccessWatch = {
      status: () => aiStatus,
      onChange: (listener) => {
        changeListeners.add(listener);
        return () => changeListeners.delete(listener);
      },
      onRefused: (listener) => {
        refusalListeners.add(listener);
        return () => refusalListeners.delete(listener);
      },
      onRecheck: () => () => undefined,
      letCallsThrough,
      checkAgain,
    };

    const wakeApplications = vi.fn();
    let appliedJobId = 0;
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [makeFoundJob(1, "QuotaPauseCo")],
      });
      appliedJobId = added[0]!;
      store.setFit([
        {
          id: appliedJobId,
          score: 85,
          summary: "Strong fit.",
          reasons: ["Matches stack"],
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
      powerSaveBlocker: blocker.port,
      search: search.port,
      wakeApplications,
      aiAccess,
    });
    schedulers.push(scheduler);
    scheduler.start();

    await scheduler.action({ action: "run_now" });
    await vi.waitFor(() => {
      expect(scheduler.getState().activeCycle?.phase).toBe("applying");
      expect(applications.forJobs([appliedJobId])[0]?.state).toBe("queued");
    });

    // AI quota refusal during applying pauses Daily run WITHOUT setting global
    // activityControl pause (so ApplicationService's periodic recheck is never deadlocked).
    aiStatus = "blocked";
    const block: AiAccessBlock = {
      id: "blk_apply_quota",
      provider: "https://model.example.test",
      reason: "funding",
      owner: "person",
      message: "Your AI account has run out of credit.",
      providerMessage: "Weekly usage limit reached — resets in 2d 4h.",
      actionUrl: null,
      since: new Date().toISOString(),
    };
    for (const listener of refusalListeners) listener(block);
    for (const listener of changeListeners) listener("blocked");

    // ApplicationService records the refused application as `failed` with the AI access message.
    store
      .sql(
        "UPDATE applications SET state = 'failed', error = ? WHERE job_id = ?",
      )
      .run("Your AI account has run out of credit.", appliedJobId);
    store.notify({
      cause: "application",
      stages: ["applied"],
      ids: [appliedJobId],
      searchId: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Cycle stays paused (never prematurely marked completed while waiting for quota recovery).
    expect(scheduler.getState().paused).toBe(true);
    expect(scheduler.getState().activeCycle?.status).toBe("paused");
    expect(activityStore.read().paused).toBe(false);
    expect(blocker.activeCount()).toBe(0);

    // Manual resume lets calls through, triggers recheck (re-queueing the refused app), and wakes applications.
    await scheduler.action({ action: "resume" });
    expect(letCallsThrough).toHaveBeenCalledTimes(1);
    expect(checkAgain).toHaveBeenCalledTimes(1);
    expect(scheduler.getState().paused).toBe(false);
    expect(scheduler.getState().activeCycle?.phase).toBe("applying");
    expect(wakeApplications.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(blocker.activeCount()).toBe(1);

    store
      .sql(
        "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
      )
      .run(Date.now(), appliedJobId);
    store.notify({
      cause: "application",
      stages: ["applied"],
      ids: [appliedJobId],
      searchId: null,
    });
    await scheduler.whenIdle();
    expect(scheduler.getState().activeCycle).toBeNull();
    expect(scheduler.getState().lastCycle?.status).toBe("completed");
    expect(scheduler.getState().lastCycle?.sentCount).toBe(1);
    expect(blocker.activeCount()).toBe(0);
  });

  it("enforces maxApplicationsPerEmployerPerWeek, skips blocked/paced/cooldown siblings before shortlisting or writing resumes, and persists skip counts even when every candidate is skipped", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);

    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: true,
        "aiBehavior.applying.maxApplicationsPerEmployerPerWeek": 2,
      },
    });

    const applications = createApplicationStore(store);

    // Seed a pre-existing Deel application stuck in needs_you WITH disposition='blocked'
    // (the exact Batch #16 Deel CAPTCHA wall shape).
    const [deelBlockedExisting] = store.saveFoundJobs({
      searchId: "prior",
      jobs: [makeFoundJob(900, "DeelBlockedCo")],
    }).added as [number];
    store.setFit([
      {
        id: deelBlockedExisting,
        score: 88,
        summary: "Fit",
        reasons: [],
        gaps: [],
      },
    ]);
    store.setStage([deelBlockedExisting], "shortlisted");
    approveOriginalResumesForTests(store, [deelBlockedExisting]);
    applications.applyJobs({ selection: { ids: [deelBlockedExisting] } });
    const deelAttempt = applications.claimNext()!;
    applications.needsYou.request({
      applicationId: deelAttempt.id,
      attempt: deelAttempt.attempt,
      kind: "captcha",
      fieldKey: "deel-captcha",
      key: "deel-captcha",
      scope: { siteOrigin: "https://jobs.deel.example.test" },
      prompt: "Complete the security check on Deel.",
      input: "text",
      options: [],
    });
    store
      .sql("UPDATE applications SET disposition = 'blocked' WHERE id = ?")
      .run(deelAttempt.id);

    // Record an active site quota cooldown on quota.example.test.
    applications.recordSiteQuotaCooldown({
      origin: "https://quota.example.test/roles/1",
      quote: "Weekly application limit reached.",
      scope: "account",
      resetHint: "Resets Monday",
      cooldownHours: 48,
      sourceApplicationId: deelAttempt.id,
    });

    let cycleJobIds: number[] = [];
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [
          makeFoundJob(1, "PacedCo"),
          makeFoundJob(2, "PacedCo"),
          makeFoundJob(3, "PacedCo"),
          makeFoundJob(4, "PacedCo"),
          makeFoundJob(5, "PacedCo"),
          makeFoundJob(6, "DeelBlockedCo"),
          makeFoundJob(7, "DeelBlockedCo"),
          {
            ...makeFoundJob(8, "CooldownCo"),
            url: "https://quota.example.test/roles/8",
            applyUrl: "https://quota.example.test/roles/8/apply",
          },
          makeFoundJob(9, "HealthyCo"),
          makeFoundJob(10, "HealthyCo"),
        ],
      });
      cycleJobIds = added;
      store.setFit(
        added.map((id, idx) => ({
          id,
          score: 95 - idx,
          summary: "Strong fit",
          reasons: [],
          gaps: [],
        })),
      );
      store.searches.count(searchId, { found: added.length, added: added.length, scored: added.length });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });

    const shortlistedEvents: number[] = [];
    store.onChange((change) => {
      if (
        change.cause === "move" &&
        change.stages.includes("shortlisted") &&
        change.ids
      ) {
        shortlistedEvents.push(...change.ids);
        const idsToApprove = [...change.ids];
        queueMicrotask(() => {
          approveOriginalResumesForTests(store, idsToApprove);
          store.notify({
            cause: "resume",
            stages: ["shortlisted", "resume"],
            ids: idsToApprove,
            searchId: null,
          });
        });
      }
    });

    const receivedOptions: Array<{
      maxApplicationsPerEmployerPerWeek?: number | null;
    }> = [];
    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: search.port,
      applyJobs: (input, mode, options) => {
        receivedOptions.push(options ?? {});
        const result = applications.applyJobs(input, mode, undefined, options);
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

    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();

    const [
      paced1,
      paced2,
      paced3,
      paced4,
      paced5,
      deel1,
      deel2,
      cooldown1,
      healthy1,
      healthy2,
    ] = cycleJobIds as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];

    // Weekly limit (2) passed through to applyJobs.
    expect(receivedOptions).toEqual([{ maxApplicationsPerEmployerPerWeek: 2 }]);
    // ONLY the 2 highest-fit PacedCo roles and 2 HealthyCo roles were shortlisted/resumed.
    expect(shortlistedEvents).toEqual([paced1, paced2, healthy1, healthy2]);
    // Blocked, paced-over-limit, and cooled-down siblings stayed in `found` with zero wasted resumes.
    for (const untouchedId of [paced3, paced4, paced5, deel1, deel2, cooldown1]) {
      expect(store.getJob(untouchedId)?.stage).toBe("found");
      expect(applications.forJobs([untouchedId])).toHaveLength(0);
    }
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      shortlistedCount: 4,
      appliedCount: 4,
      sentCount: 4,
      skippedBlockedEmployersCount: 6,
      skippedCapCount: 0,
    });

    // Cycle 2: every remaining `found` backlog job is blocked/paced/cooldown (0 queued).
    // Skip accounting must still persist skippedBlockedEmployersCount cleanly!
    const emptySearch = createFakeSearch(store, (searchId, _settings, emit) => {
      store.searches.count(searchId, { found: 0, added: 0, scored: 0 });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });
    const scheduler2 = createDailyRunScheduler({
      store,
      applications,
      search: emptySearch.port,
    });
    schedulers.push(scheduler2);
    scheduler2.start();
    await scheduler2.action({ action: "run_now" });
    await scheduler2.whenIdle();

    expect(scheduler2.getState().lastCycle).toMatchObject({
      status: "completed",
      shortlistedCount: 0,
      appliedCount: 0,
      sentCount: 0,
      skippedBlockedEmployersCount: 6,
      skippedCapCount: 0,
    });
  });

  it("drains eligible Found backlog across prior searches respecting postedWithin and active-openings ATS catalogs, and bounds shortlisting to dailySendCap in both autonomous and Fill-only modes", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);

    const fixedNow = Date.UTC(2026, 11, 9, 9, 0, 0);
    const dayMs = 86_400_000;
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });
    const applications = createApplicationStore(store);

    // Seed 4 prior-search backlog jobs (different found_by, old seen_at):
    const { added: priorIds } = store.saveFoundJobs({
      searchId: "prior_batch_14",
      jobs: [
        {
          ...makeFoundJob(201, "PriorOldBoardCo"),
          url: "https://generic-board.example.test/jobs/201",
          postedAt: new Date(fixedNow - 60 * dayMs).toISOString(),
        },
        {
          ...makeFoundJob(202, "PriorFreshCo"),
          url: "https://generic-board.example.test/jobs/202",
          postedAt: new Date(fixedNow - 5 * dayMs).toISOString(),
        },
        {
          ...makeFoundJob(203, "PriorOldAtsCo"),
          url: "https://jobs.ashbyhq.com/priorold/req-203",
          applyUrl: "https://jobs.ashbyhq.com/priorold/req-203/application",
          postedAt: new Date(fixedNow - 90 * dayMs).toISOString(),
        },
        {
          ...makeFoundJob(204, "PriorOverflowCo"),
          url: "https://generic-board.example.test/jobs/204",
          postedAt: new Date(fixedNow - 2 * dayMs).toISOString(),
        },
      ],
    });
    const [oldBoardId, freshId, oldAtsId, overflowId] = priorIds as [
      number,
      number,
      number,
      number,
    ];
    // Backdate seen_at well before the cycle starts so legacy seen_at filter would have stranded them.
    store
      .sql("UPDATE jobs SET seen_at = ? WHERE id IN (?, ?, ?, ?)")
      .run(fixedNow - 10 * dayMs, oldBoardId, freshId, oldAtsId, overflowId);
    store.setFit([
      { id: oldBoardId, score: 99, summary: "Old board", reasons: [], gaps: [] },
      { id: freshId, score: 96, summary: "Fresh", reasons: [], gaps: [] },
      { id: oldAtsId, score: 92, summary: "Open ATS", reasons: [], gaps: [] },
      { id: overflowId, score: 85, summary: "Overflow", reasons: [], gaps: [] },
    ]);

    const emptySearch = createFakeSearch(store, (searchId, _settings, emit) => {
      store.searches.count(searchId, { found: 0, added: 0, scored: 0 });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });

    const appliedOrder: number[] = [];
    const scheduler = createDailyRunScheduler({
      store,
      applications,
      now: () => fixedNow,
      search: emptySearch.port,
      applyJobs: (input, mode, options) => {
        const result = applications.applyJobs(input, mode, undefined, options);
        appliedOrder.push(...(result.queuedJobIds ?? []));
        queueMicrotask(() => {
          for (const id of result.queuedJobIds ?? []) {
            store
              .sql(
                "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
              )
              .run(fixedNow, id);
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
    scheduler.update({
      enabled: true,
      minFit: 65,
      postedWithin: "month",
      dailySendCap: 2,
    });

    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();

    // Picked up freshId (96) + oldAtsId (92, active-openings ATS exempt from postedWithin cutoff),
    // excluded oldBoardId (99, generic board 60d > 30d), and left overflowId (85) in `found` under cap=2.
    expect(appliedOrder).toEqual([freshId, oldAtsId]);
    expect(store.getJob(oldBoardId)?.stage).toBe("found");
    expect(store.getJob(overflowId)?.stage).toBe("found");
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      shortlistedCount: 2,
      appliedCount: 2,
      sentCount: 2,
      skippedCapCount: 1,
    });

    // Verify Fill-only (confirm_before_submit) mode with dailySendCap bounds single wave cleanly without spinning.
    createPreferencesStore(store).settings.patch({
      fields: { applicationAutomationMode: "confirm_before_submit" },
    });
    const { added: extraIds } = store.saveFoundJobs({
      searchId: "prior_fill",
      jobs: [
        {
          ...makeFoundJob(205, "FillCo1"),
          postedAt: new Date(fixedNow - dayMs).toISOString(),
        },
        {
          ...makeFoundJob(206, "FillCo2"),
          postedAt: new Date(fixedNow - dayMs).toISOString(),
        },
      ],
    });
    store.setFit(
      extraIds.map((id, idx) => ({
        id,
        score: 90 - idx,
        summary: "Fit",
        reasons: [],
        gaps: [],
      })),
    );
    const fillSearch = createFakeSearch(store, (searchId, _settings, emit) => {
      store.searches.count(searchId, { found: 0, added: 0, scored: 0 });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });
    const fillScheduler = createDailyRunScheduler({
      store,
      applications,
      now: () => fixedNow + 2 * dayMs, // next day: sentToday=0
      search: fillSearch.port,
      applyJobs: (input, mode, options) => {
        const result = applications.applyJobs(input, mode, undefined, options);
        queueMicrotask(() => {
          for (const id of result.queuedJobIds ?? []) {
            store
              .sql("UPDATE applications SET state = 'ready' WHERE job_id = ?")
              .run(id);
          }
          store.notify({
            cause: "application",
            stages: ["resume"],
            ids: result.queuedJobIds ?? null,
            searchId: null,
          });
        });
        return result;
      },
    });
    schedulers.push(fillScheduler);
    fillScheduler.start();
    fillScheduler.update({ dailySendCap: 2, postedWithin: "month" });

    await fillScheduler.action({ action: "run_now" });
    await fillScheduler.whenIdle();

    // 3 eligible backlog jobs (extraIds[0], extraIds[1], overflowId): cap=2 prepares 2 and defers 1 cleanly.
    expect(fillScheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      shortlistedCount: 2,
      appliedCount: 2,
      sentCount: 0,
      skippedCapCount: 1,
    });
    expect(store.getJob(overflowId)?.stage).toBe("found");
  });

  it("rechecks dailySendCap headroom after writing_resumes so a concurrent manual send cannot cause Daily run to exceed the cap", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);

    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: true,
      },
    });
    const applications = createApplicationStore(store);

    // Pre-existing separate manual job that will be submitted WHILE Daily run waits on resumes.
    const [manualJobId] = store.saveFoundJobs({
      searchId: "manual_earlier",
      jobs: [makeFoundJob(700, "ManualSendCo")],
    }).added as [number];
    store.setFit([
      { id: manualJobId, score: 90, summary: "Fit", reasons: [], gaps: [] },
    ]);
    store.setStage([manualJobId], "shortlisted");
    approveOriginalResumesForTests(store, [manualJobId]);
    applications.applyJobs({ selection: { ids: [manualJobId] } });

    let cycleJobId = 0;
    const search = createFakeSearch(store, (searchId, _settings, emit) => {
      const { added } = store.saveFoundJobs({
        searchId,
        jobs: [makeFoundJob(701, "DailyCandidateCo")],
      });
      cycleJobId = added[0]!;
      store.setFit([
        { id: cycleJobId, score: 92, summary: "Fit", reasons: [], gaps: [] },
      ]);
      store.searches.count(searchId, { found: 1, added: 1, scored: 1 });
      const done = store.searches.finish(searchId, "done", null);
      emit({ search: done, sources: [], progress: null, sourceRevision: 1 });
    });

    // When Daily run shortlists cycleJobId and enters writing_resumes, simulate a manual send
    // consuming the sole dailySendCap=1 slot right before the resume finishes.
    store.onChange((change) => {
      if (
        change.cause === "move" &&
        change.stages.includes("shortlisted") &&
        change.ids?.includes(cycleJobId)
      ) {
        queueMicrotask(() => {
          store
            .sql(
              "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
            )
            .run(Date.now(), manualJobId);
          approveOriginalResumesForTests(store, [cycleJobId]);
          store.notify({
            cause: "resume",
            stages: ["shortlisted", "resume"],
            ids: [cycleJobId],
            searchId: null,
          });
        });
      }
    });

    const applySpy = vi.fn<NonNullable<DailyRunSchedulerDeps["applyJobs"]>>(
      (input, mode, options) =>
        applications.applyJobs(input, mode, undefined, options),
    );
    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: search.port,
      applyJobs: applySpy,
    });
    schedulers.push(scheduler);
    scheduler.start();
    scheduler.update({ enabled: true, dailySendCap: 1 });

    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();

    // Daily run detected the consumed slot before queueing, never exceeded dailySendCap,
    // and returned cycleJobId to `found` so it stays eligible for the next cycle.
    expect(applySpy).not.toHaveBeenCalled();
    expect(applications.forJobs([cycleJobId])).toHaveLength(0);
    expect(store.getJob(cycleJobId)?.stage).toBe("found");
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      shortlistedCount: 0,
      appliedCount: 0,
      sentCount: 0,
      skippedCapCount: 1,
    });
  });
});

describe("retired AI model", () => {
  afterEach(() => {
    resetAiAccessForTests();
    vi.unstubAllGlobals();
  });

  it("a provider 404 for a retired model pauses Daily run with a Settings > AI message, keeps the parked search, never loops and adds no Needs you step", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    const blocker = createFakePowerSaveBlocker();
    const timers = createFakeTimerHarness();
    let activeSearchId = "";
    const search = createFakeSearch(store, (searchId) => {
      activeSearchId = searchId;
    });
    // The app-wide AI access watch every model call reports to.
    const scheduler = createDailyRunScheduler({
      store,
      applications: createApplicationStore(store),
      powerSaveBlocker: blocker.port,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      search: search.port,
    });
    schedulers.push(scheduler);
    scheduler.start();
    await scheduler.action({ action: "run_now" });
    await vi.waitFor(() => expect(activeSearchId).not.toBe(""));

    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: { message: "Model muse-ember-1.1-free not found" },
          }),
          { status: 404, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = createJobFinderAiClientFromEnvironment({
      NESTOR_AI_API_KEY: "synthetic-key",
      NESTOR_AI_BASE_URL: "https://model.example.test/v1",
      NESTOR_AI_STREAMING: "false",
    });
    const fitTurn = () =>
      client.chatWithTools!([{ role: "user", content: "Synthetic" }], [], {
        reasoningTask: "fit_batch",
      });
    const error: unknown = await fitTurn().catch((caught: unknown) => caught);
    expect(getAiProviderAccessFailure(error)?.reason).toBe("route");

    await vi.waitFor(() => {
      const state = scheduler.getState();
      expect(state.paused).toBe(true);
      expect(state.activeCycle?.status).toBe("paused");
    });
    const reason = scheduler.getState().pauseReason ?? "";
    expect(reason).toContain("Settings > AI");
    expect(reason).not.toContain("Needs you");
    expect(aiAccessStatus()).toBe("blocked");
    expect(aiAccessNeedsYouBlocks()).toEqual([]);
    // The parked search keeps its queue; nothing stopped or restarted it.
    expect(search.stopCalls).toBe(0);
    expect(search.startedCalls).toHaveLength(1);
    expect(blocker.activeCount()).toBe(0);

    // Later queued calls wait on the refusal instead of hitting the provider.
    await fitTurn().catch(() => undefined);
    await fitTurn().catch(() => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
