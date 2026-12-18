import {
  aiAccessNeedsYouBlocks,
  aiAccessStatus,
  createDeterministicJobFinderAiClient,
  createJobFinderAiClientFromEnvironment,
  getAiProviderAccessFailure,
  ModelRequestHttpError,
  resetAiAccessForTests,
  type AiAccessBlock,
  type AiAccessStatus,
} from "@nestor/ai-providers";
import {
  createFreshStartCandidateProfile,
  DEFAULT_DAILY_RUN_TIME_LOCAL,
  JobDiscoveryTargetSchema,
  JobSearchSettingsSchema,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  SubmissionOutcomeRecordSchema,
  type FoundJob,
  type JobFitUpdate,
  type SavedFitAnswer,
  type JobSearchStatus,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  createActivityControlStore,
  createDailyRunStore,
  createJobSitesStore,
  createPreferencesStore,
  createResumeStore,
  openJobStore,
  readPersistedJobSearchStatus,
  type JobStore,
} from "@nestor/db/job-store";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AiAccessWatch } from "../internal/ai-access-watch";
import type { JobSearchEngine } from "../job-search/engine";
import {
  fitContextFingerprint,
  fitContextFingerprints,
  fitInputFingerprint,
} from "../job-search/fit-input";
import { createJobSearchRunner } from "../job-search/runner";
import { createResumeService } from "../resumes/resume-service";
import { createSeed } from "../test-fixtures";
import { createDocumentManager } from "../test-runtimes";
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
const tempDirs: string[] = [];
const schedulers: Array<{ dispose(): void }> = [];

afterEach(() => {
  for (const scheduler of schedulers.splice(0)) scheduler.dispose();
  for (const store of stores.splice(0)) store.close();
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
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

// Automatic writes leave the job Shortlisted. Approval is a person's action.
function writeOriginals(store: JobStore, ids: number[]) {
  const resumes = createResumeStore(store);
  for (const id of ids) {
    const lease = resumes.startWritingLease(id, "original")!;
    expect(resumes.finishWriting(id, null, lease)).toBe(true);
  }
}

function seedDailyJobs(store: JobStore, scores: number[]) {
  const { added } = store.saveFoundJobs({
    searchId: null,
    jobs: scores.map((_, i) => makeFoundJob(i + 1)),
  });
  store.setFit(
    added.map((id, i) => ({
      id,
      score: scores[i]!,
      summary: "Fit",
      reasons: [],
      gaps: [],
    })),
  );
  return added;
}

function fitUpdate(id: number, score: number): JobFitUpdate {
  return { id, score, summary: "Updated fit", reasons: [], gaps: [] };
}

function dailyWithFit(scores: number[], isApplyActive = () => false) {
  const store = openJobStore(":memory:");
  stores.push(store);
  createPreferencesStore(store).settings.patch({
    fields: {
      applicationAutomationMode: "confirm_before_submit",
      writeResumesOnShortlist: false,
    },
  });
  const ids = seedDailyJobs(store, scores);
  const { profile, searchPreferences } = createSeed();
  const savedAnswers: SavedFitAnswer[] = [];
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
    Promise.resolve(jobs.map(({ id }) => fitUpdate(id, 90))),
  );
  const runner = createJobSearchRunner({
    store,
    isApplyActive,
    engine: {
      collectSource: vi.fn(),
      screenCards: vi.fn(),
      readListings: vi.fn(),
      fitJobs,
    },
    readContext: () =>
      Promise.resolve({
        profile,
        searchPreferences,
        savedAnswers,
        sources: [],
        sourceInstructionArtifacts: [],
      }),
  });
  const applications = createApplicationStore(store);
  const applyJobs = vi.fn<NonNullable<DailyRunSchedulerDeps["applyJobs"]>>(
    (input, mode, options) => {
      const result = applications.applyJobs(input, mode, undefined, options);
      for (const jobId of result.queuedJobIds) {
        const row = applications.claimNext()!;
        expect(row.jobId).toBe(jobId);
        applications.finishPreparation({
          id: row.id,
          attempt: row.attempt,
          state: "ready",
        });
      }
      return result;
    },
  );
  const refreshDailyFits = vi.fn((signal: AbortSignal) =>
    runner.refreshDailyFits(signal),
  );
  const scheduler = createDailyRunScheduler({
    store,
    search: {
      start: async (settings) => {
        await runner.start(settings);
        return runner.status();
      },
      getStatus: () => runner.status(),
      onStatus: (listener) => runner.onStatus(listener),
      stop: () => runner.stop(),
      refreshDailyFits,
    },
    applyJobs,
  });
  schedulers.push(scheduler, { dispose: () => runner.suspend() });
  scheduler.start();
  scheduler.update({ dailySendCap: 1, minFit: 75, postedWithin: "any" });
  const run = async () => {
    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();
    return scheduler.getState().lastCycle;
  };
  const scored = () =>
    fitJobs.mock.calls.flatMap(([input]) => input.jobs.map(({ id }) => id));
  return {
    store,
    ids,
    runner,
    scheduler,
    run,
    fitJobs,
    scored,
    applyJobs,
    savedAnswers,
    profile,
    refreshDailyFits,
  };
}

describe("Daily Fit freshness", () => {
  it.each(["profile", "answer"])(
    "reconsiders a repeat sighting after editing the %s without waking the unseen backlog",
    async (edit) => {
      const {
        store,
        ids,
        run,
        runner,
        profile,
        savedAnswers,
        scored,
        applyJobs,
      } = dailyWithFit([12, 96, 15]);
      const [low, limited, unseen] = ids as [number, number, number];
      await runner.scoreUnscored();
      store.setFit([
        fitUpdate(low, 12),
        {
          ...fitUpdate(limited, 96),
          limit: { kind: "eligibility", countries: ["United States"] },
        },
        fitUpdate(unseen, 15),
      ]);
      if (edit === "profile") profile.headline = "Staff Engineer";
      else savedAnswers.push({ question: "Can you relocate?", answer: "Yes" });
      addEnabledSite(store);
      const start = runner.start.bind(runner);
      vi.spyOn(runner, "start").mockImplementation(async (settings) => {
        const search = await start(settings);
        store.saveFoundJobs({
          searchId: search.id,
          jobs: [makeFoundJob(edit === "profile" ? 1 : 2)],
        });
        return search;
      });
      const pick = edit === "profile" ? low : limited;
      expect(await run()).toMatchObject({ status: "completed" });
      expect(scored()).toEqual([pick]);
      expect(applyJobs.mock.calls[0]?.[0].selection).toEqual({ ids: [pick] });
      expect(store.getJob(unseen)).toMatchObject({
        stage: "found",
        fitStale: true,
      });
      expect(store.unscoredJobIds(10)).toEqual([]);
    },
  );

  it("does not report rediscoveries awaiting reassessment as jobs lost to the cap", async () => {
    const { store, ids, run, runner, profile, scored } = dailyWithFit([
      99, 12, 80,
    ]);
    const [first, low, limited] = ids as [number, number, number];
    await runner.scoreUnscored();
    store.setFit([
      fitUpdate(first, 99),
      fitUpdate(low, 12),
      {
        ...fitUpdate(limited, 80),
        limit: { kind: "eligibility", countries: ["United States"] },
      },
    ]);
    profile.headline = "Staff Engineer";
    addEnabledSite(store);
    const start = runner.start.bind(runner);
    vi.spyOn(runner, "start").mockImplementation(async (settings) => {
      const search = await start(settings);
      store.saveFoundJobs({
        searchId: search.id,
        jobs: [makeFoundJob(2), makeFoundJob(3)],
      });
      return search;
    });
    expect(await run()).toMatchObject({
      status: "completed",
      skippedCapCount: 0,
      skippedBlockedEmployersCount: 0,
    });
    expect(scored()).toEqual([first]);
    for (const id of [low, limited]) {
      expect(store.getJob(id)).toMatchObject({
        stage: "found",
        fitStale: true,
      });
    }
  });

  it("leaves unseen earlier misses deferred even with no send cap or date cutoff", async () => {
    const { store, scheduler, ids, run, scored, applyJobs } = dailyWithFit(
      Array.from({ length: 50 }, () => 12),
    );
    scheduler.update({ dailySendCap: null, postedWithin: "any" });
    store.setFit([
      {
        ...fitUpdate(ids[0]!, 95),
        limit: { kind: "eligibility", countries: ["Canada"] },
      },
    ]);
    expect(await run()).toMatchObject({ status: "completed" });
    expect(scored()).toEqual([]);
    expect(applyJobs).not.toHaveBeenCalled();
    expect(
      store.sql("SELECT count(*) AS n FROM jobs WHERE fit_stale = 4").get(),
    ).toMatchObject({ n: ids.length });
  });

  it("does not keep asking Fit for jobs the queue cannot read", async () => {
    const { store, ids, runner, run, scored, applyJobs } = dailyWithFit([
      99, 98, 97, 20,
    ]);
    const [incomplete, closed, locked] = ids as [
      number,
      number,
      number,
      number,
    ];
    // A legacy jobs row without the detail record required by getJobForFit.
    store.sql("DELETE FROM job_details WHERE job_id = ?").run(incomplete);
    store.sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?").run(incomplete);
    store
      .sql(
        "UPDATE jobs SET stage_note = 'Closed: filled', fit_stale = 1 WHERE id = ?",
      )
      .run(closed);
    store.setStage([locked], "shortlisted");
    await runner.refreshDailyFits(new AbortController().signal);
    expect(store.getJobForFit(incomplete)).toBeNull();
    expect(createDailyRunStore(store).hasPendingFits()).toBe(false);
    expect(await run()).toMatchObject({ status: "completed" });
    expect(scored()).toEqual([]);
    expect(applyJobs).not.toHaveBeenCalled();
  });

  it("counts a ledger-only confirmation before spending Fit on another wave", async () => {
    const { store, ids, scheduler, run, scored, applyJobs } = dailyWithFit([
      99, 95,
    ]);
    const [sent, next] = ids as [number, number];
    const now = new Date().toISOString();
    store.sql("INSERT INTO send_outcomes(id,job_id,value) VALUES(?,?,?)").run(
      "confirmed",
      String(sent),
      JSON.stringify({
        outcome: "submitted",
        idempotencyKey: "send",
        attemptedAt: now,
        verifiedAt: now,
      }),
    );
    expect(await run()).toMatchObject({
      status: "completed",
      shortlistedCount: 0,
      skippedCapCount: 1,
    });
    expect(scheduler.getState().sentToday).toBe(1);
    expect(scored()).toEqual([]);
    expect(applyJobs).not.toHaveBeenCalled();
    expect(store.getJob(next)?.stage).toBe("found");
  });

  it("views only prospective picks and replaces a newly ineligible top fit", async () => {
    const { store, ids, fitJobs, run, scored, applyJobs } = dailyWithFit([
      99, 96, 82, 20, 100,
    ]);
    addEnabledSite(store);
    const [high, replacement, overflow, low, locked] = ids as [
      number,
      number,
      number,
      number,
      number,
    ];
    store.setStage([locked], "shortlisted");
    fitJobs.mockResolvedValueOnce([
      {
        ...fitUpdate(high, 99),
        limit: { kind: "eligibility", countries: ["United States"] },
      },
    ]);
    expect(await run()).toMatchObject({
      status: "completed",
      shortlistedCount: 1,
      skippedCapCount: 1,
    });
    expect(scored()).toEqual([high, replacement]);
    expect(applyJobs.mock.calls[0]?.[0].selection).toEqual({
      ids: [replacement],
    });
    expect(store.getJob(high)?.stage).toBe("found");
    for (const id of [overflow, low]) {
      expect(
        store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id),
      ).toMatchObject({ fit_stale: 4 });
    }
    expect(store.getJob(locked)?.fitScore).toBe(100);
  });

  it.each([1, 2, 5])(
    "lets a previously low fit in lane %i win before viewing the earlier leader",
    async (lane) => {
      const { store, ids, run, scored, applyJobs } = dailyWithFit([15, 80]);
      const low = ids[0]!;
      store.sql("UPDATE jobs SET fit_stale = ? WHERE id = ?").run(lane, low);
      expect(await run()).toMatchObject({ status: "completed" });
      expect(scored()).toEqual([low]);
      expect(applyJobs.mock.calls[0]?.[0].selection).toEqual({ ids: [low] });
    },
  );

  it("drains a real explicit rescore left by search even with no eligible cached jobs", async () => {
    const { store, ids, run, scored, applyJobs } = dailyWithFit([15]);
    addEnabledSite(store);
    store.queueSavedJobsRescore("found");
    expect(await run()).toMatchObject({ status: "completed" });
    expect(scored()).toEqual(ids);
    expect(applyJobs.mock.calls[0]?.[0].selection).toEqual({ ids });
  });

  it("honors an explicit rescore arriving during the prospective refresh and ranks again", async () => {
    const { store, ids, runner, run, fitJobs, applyJobs } = dailyWithFit([
      99, 10,
    ]);
    const [high, low] = ids as [number, number];
    fitJobs.mockImplementationOnce(() => {
      store.queueSavedJobsRescore("found");
      void runner.scoreUnscored(true);
      return Promise.resolve([fitUpdate(high, 99)]);
    });
    fitJobs.mockImplementation(({ jobs }) =>
      Promise.resolve(
        jobs.map(({ id }) => fitUpdate(id, id === low ? 98 : 80)),
      ),
    );
    expect(await run()).toMatchObject({ status: "completed" });
    expect(store.getJob(high)?.fitScore).toBe(80);
    expect(applyJobs.mock.calls[0]?.[0].selection).toEqual({ ids: [low] });
  });

  it("syncs saved answers changed after a joined pass read its context", async () => {
    const {
      ids,
      store,
      runner,
      fitJobs,
      run,
      savedAnswers,
      refreshDailyFits,
      scored,
      applyJobs,
    } = dailyWithFit([99, 10]);
    const [high, low] = ids as [number, number];
    await runner.scoreUnscored();
    store.setFit([fitUpdate(high, 99)]);
    store.requestDeferredFits([low]);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fitJobs.mockImplementationOnce(async ({ onBatch }) => {
      const answers = [fitUpdate(low, 10)];
      await onBatch?.(answers);
      await pending;
      return answers;
    });
    const prior = runner.scoreUnscored();
    await vi.waitFor(() => expect(store.getJob(low)?.fitStale).toBe(false));
    savedAnswers.push({ question: "Notice period?", answer: "Two weeks" });
    store.notify({
      cause: "saved_answers",
      stages: ["found"],
      ids: null,
      searchId: null,
    });
    fitJobs.mockResolvedValueOnce([fitUpdate(high, 25)]);
    const cycle = run();
    await vi.waitFor(() => expect(refreshDailyFits).toHaveBeenCalledOnce());
    finish();
    await prior;
    expect(await cycle).toMatchObject({ status: "completed" });
    expect(scored()).toEqual([low, high]);
    expect(applyJobs).not.toHaveBeenCalled();
  });

  it("yields to active Apply without crashing or moving the pending job, then completes once Apply finishes", async () => {
    let applyActive = true;
    const { store, ids, run, scheduler, fitJobs, applyJobs } = dailyWithFit(
      [99],
      () => applyActive,
    );
    const cycle = run();
    await vi.waitFor(() =>
      expect(scheduler.getState()).toMatchObject({
        activeCycle: { status: "running", phase: "scoring" },
        scoringRemaining: 1,
      }),
    );
    expect(store.unscoredJobIds(10)).toEqual(ids);
    expect(fitJobs).not.toHaveBeenCalled();
    expect(applyJobs).not.toHaveBeenCalled();

    applyActive = false;
    store.notify({
      cause: "application",
      stages: [],
      ids: null,
      searchId: null,
    });
    expect(await cycle).toMatchObject({
      status: "completed",
      appliedCount: 1,
      needsYouCount: 0,
    });
    expect(fitJobs).toHaveBeenCalledOnce();
    expect(applyJobs).toHaveBeenCalledOnce();
  });

  it("reports phase='scoring' with live scoringRemaining during fit rating and switches to shortlisting only afterward", async () => {
    const { ids, run, fitJobs, scheduler } = dailyWithFit([90, 88]);
    let resolveFit!: (fits: JobFitUpdate[]) => void;
    fitJobs.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFit = resolve;
      }),
    );
    const observed: Array<{
      phase: string | undefined;
      scoringRemaining: number | undefined;
    }> = [];
    const unsub = scheduler.onStateChange((state) => {
      observed.push({
        phase: state.activeCycle?.phase,
        scoringRemaining: state.scoringRemaining,
      });
    });
    try {
      const cycle = run();
      await vi.waitFor(() => expect(fitJobs).toHaveBeenCalledOnce());
      expect(scheduler.getState()).toMatchObject({
        activeCycle: { status: "running", phase: "scoring" },
        scoringRemaining: 2,
      });
      // Never claim shortlisting while fit rating is still in flight.
      expect(observed.some((entry) => entry.phase === "shortlisting")).toBe(
        false,
      );
      resolveFit(ids.map((id) => fitUpdate(id, 90)));
      expect(await cycle).toMatchObject({ status: "completed" });
      const firstScoringIndex = observed.findIndex(
        (entry) => entry.phase === "scoring",
      );
      const firstShortlistingIndex = observed.findIndex(
        (entry) => entry.phase === "shortlisting",
      );
      expect(firstScoringIndex).toBeGreaterThanOrEqual(0);
      expect(firstShortlistingIndex).toBeGreaterThan(firstScoringIndex);
    } finally {
      unsub();
    }
  });

  it("waits cleanly instead of failing when a concurrent manual search runs during Daily fit scoring, and stops immediately on Stop", async () => {
    const { ids, run, runner, fitJobs, applyJobs } = dailyWithFit([95]);
    let releaseFit!: (fits: JobFitUpdate[]) => void;
    fitJobs.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFit = resolve;
        }),
    );

    // Start Daily run (no enabled sites, so it enters phase="scoring" directly).
    const cycle = run();
    await vi.waitFor(() => expect(fitJobs).toHaveBeenCalledTimes(1));

    // Triggering a manual search aborts the in-flight recovery pass and sets active.
    // Daily must wait for the concurrent search instead of crashing with
    // "Fit scoring is deferred while other work is active."
    const manualSearch = runner.start({ sites: { all: true, except: [] } });
    await manualSearch;
    releaseFit([fitUpdate(ids[0]!, 95)]);
    expect(await cycle).toMatchObject({
      status: "completed",
      error: null,
      appliedCount: 1,
    });
    expect(fitJobs).toHaveBeenCalledTimes(1);
    expect(applyJobs).toHaveBeenCalledOnce();

    // Also verify Stop wakes a deferral wait immediately instead of hanging.
    let applyBusy = true;
    const second = dailyWithFit([92], () => applyBusy);
    const secondCycle = second.run();
    await vi.waitFor(() =>
      expect(second.scheduler.getState().activeCycle?.phase).toBe("scoring"),
    );
    await second.scheduler.action({ action: "stop" });
    expect(await secondCycle).toMatchObject({ status: "stopped" });
    applyBusy = false;
  });

  it("stops during Fit, then joins the already sent request on restart", async () => {
    const { store, ids, run, fitJobs, scheduler, applyJobs } = dailyWithFit([
      99,
    ]);
    let answer!: (fits: JobFitUpdate[]) => void;
    fitJobs.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const stopped = run();
    await vi.waitFor(() => expect(fitJobs).toHaveBeenCalledOnce());
    await scheduler.action({ action: "stop" });
    expect(await stopped).toMatchObject({ status: "stopped" });
    expect(store.getJob(ids[0]!)?.stage).toBe("found");
    expect(applyJobs).not.toHaveBeenCalled();
    const restarted = run();
    answer([fitUpdate(ids[0]!, 20)]);
    expect(await restarted).toMatchObject({ status: "completed" });
    expect(fitJobs).toHaveBeenCalledOnce();
    expect(store.getJob(ids[0]!)?.fitScore).toBe(20);
    expect(applyJobs).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "leaves failed work queued without a shortlist (rejected=%s)",
    async (rejected) => {
      const { store, ids, run, fitJobs, applyJobs } = dailyWithFit([99]);
      if (rejected)
        fitJobs.mockRejectedValueOnce(
          new ModelRequestHttpError("Invalid request", 400, null),
        );
      else fitJobs.mockResolvedValueOnce([]);
      expect(await run()).toMatchObject({
        status: "failed",
        error: rejected
          ? NESTOR_REQUEST_REJECTED_MESSAGE
          : "Some saved jobs could not be scored. Your progress is kept; retry fit to continue.",
        needsYouCount: 0,
      });
      expect(fitJobs).toHaveBeenCalledTimes(1);
      expect(store.unscoredJobIds(10)).toEqual(ids);
      expect(store.getJob(ids[0]!)?.stage).toBe("found");
      expect(applyJobs).not.toHaveBeenCalled();
      addEnabledSite(store);
      expect(await run()).toMatchObject({ status: "completed" });
      expect(applyJobs).toHaveBeenCalledOnce();
    },
  );
});

function emptySearch(store: JobStore) {
  return createFakeSearch(store, (id, _settings, emit) => {
    emit({
      search: store.searches.finish(id, "done", null),
      progress: null,
      sources: [],
      sourceRevision: 1,
    });
  }).port;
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
      refreshDailyFits: () => Promise.resolve(store.fitRevision()),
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

function dailyWave(
  scores: number[],
  writeResumes: boolean,
  aiAccess?: AiAccessWatch,
) {
  const store = openJobStore(":memory:");
  stores.push(store);
  addEnabledSite(store);
  const ids = seedDailyJobs(store, scores);
  const preferences = createPreferencesStore(store);
  preferences.settings.patch({
    fields: {
      writeResumesOnShortlist: writeResumes,
      applicationAutomationMode: "confirm_before_submit",
    },
  });
  const apps = createApplicationStore(store);
  const scheduler = createDailyRunScheduler({
    store,
    search: emptySearch(store),
    ...(aiAccess ? { aiAccess } : {}),
  });
  schedulers.push(scheduler);
  scheduler.start();
  const start = () => scheduler.action({ action: "run_now" });
  const prepare = () => {
    const row = apps.claimNext()!;
    apps.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "ready",
    });
    return row.jobId;
  };
  return { store, scheduler, apps, ids, start, prepare };
}

describe("Daily wave recovery", () => {
  it("reuses a weekly slot when the employer closed the first posting before Apply", async () => {
    const { store, scheduler, start, apps, prepare } = dailyWave([], true);
    createPreferencesStore(store).settings.patch({
      fields: { "aiBehavior.applying.maxApplicationsPerEmployerPerWeek": 1 },
    });
    const scores = [98, 94, 90, 88];
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: scores.map((_, i) => makeFoundJob(i + 1, "Example Works")),
    });
    expect(added).toHaveLength(scores.length);
    store.setFit(added.map((id, i) => fitUpdate(id, scores[i]!)));
    const [closed, next, overflow] = added as [number, number, number, number];
    scheduler.update({ dailySendCap: 5 });
    const resumes = createResumeStore(store);
    await start();
    await vi.waitFor(() =>
      expect(store.getJob(closed)?.stage).toBe("shortlisted"),
    );
    resumes.failWriting(
      closed,
      "The posting is closed: Applications have ended",
      resumes.startWritingLease(closed, "original")!,
      { postingResult: { category: "closed", reason: "Applications have ended" } },
    );
    await vi.waitFor(() =>
      expect(store.getJob(next)?.stage).toBe("shortlisted"),
    );
    expect(apps.forJobs([closed])).toHaveLength(0);
    writeOriginals(store, [next]);
    await vi.waitFor(() => expect(apps.forJobs([next])[0]?.state).toBe("queued"));
    expect(prepare()).toBe(next);
    await scheduler.whenIdle();
    expect(store.getJob(overflow)?.stage).toBe("found");
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      shortlistedCount: 2,
      appliedCount: 1,
      skippedBlockedEmployersCount: 2,
      skippedCapCount: 0,
      error: null,
    });
    expect(createDailyRunStore(store).readReport()?.preparation.jobs).toMatchObject([
      { jobId: closed, reason: "closed", detail: "Applications have ended" },
    ]);
  });

  it("fills both slots after a closed job and an unanswered question leave no ready forms", async () => {
    const { scheduler, ids, start, apps, prepare } = dailyWave(
      [98, 94, 90, 88, 84],
      false,
    );
    scheduler.update({ dailySendCap: 2 });
    await start();
    await vi.waitFor(() => expect(apps.forJobs(ids)).toHaveLength(2));
    const closed = apps.claimNext()!;
    apps.finishPreparation({
      id: closed.id,
      attempt: closed.attempt,
      state: "closed",
    });
    const waiting = apps.claimNext()!;
    apps.needsYou.request({
      applicationId: waiting.id,
      attempt: waiting.attempt,
      fieldKey: "notice",
      kind: "question",
      key: "notice",
      scope: {},
      prompt: "How much notice must you give?",
      input: "text",
      options: [],
    });
    await vi.waitFor(() => expect(apps.forJobs(ids)).toHaveLength(4));
    expect([prepare(), prepare()]).toEqual(ids.slice(2, 4));
    await scheduler.whenIdle();
    expect(
      apps.forJobs(ids).filter((row) => row.state === "ready"),
    ).toHaveLength(2);
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      skippedCapCount: 1,
      needsYouCount: 1,
      sentCount: 0,
    });
  });

  it.each(["automatic", "manual pause", "manual probe", "early recovery"])(
    "waits for a refused resume to be rewritten after recovery (%s)",
    async (scenario) => {
      let status: AiAccessStatus = "available";
      let refuse!: (block: AiAccessBlock) => void;
      const changes = new Set<(status: AiAccessStatus) => void>();
      const access: AiAccessWatch = {
        status: () => status,
        letCallsThrough: vi.fn(),
        onRecheck: () => () => undefined,
        onChange: (listener) => {
          changes.add(listener);
          return () => changes.delete(listener);
        },
        onRefused: (listener) => {
          refuse = listener;
          return () => undefined;
        },
      };
      const { store, scheduler, ids, start, apps, prepare } = dailyWave(
        [92],
        true,
        access,
      );
      const id = ids[0]!;
      const recover = () => {
        status = "available";
        for (const listener of changes) listener(status);
      };
      const seed = createSeed();
      const base = createDeterministicJobFinderAiClient();
      const write = vi
        .fn((input: Parameters<typeof base.createResumeDraft>[0]) =>
          base.createResumeDraft(input),
        )
        .mockImplementationOnce(() => {
          status = "blocked";
          for (const listener of changes) listener(status);
          const message = "Insufficient credits on AI account.";
          refuse({
            id: "quota",
            provider: "https://model.example.test",
            reason: "funding",
            owner: "person",
            message,
            providerMessage: message,
            actionUrl: null,
            since: new Date().toISOString(),
          });
          if (scenario === "early recovery") recover();
          return Promise.reject(
            new ModelRequestHttpError(message, 402, null, "person"),
          );
        });
      const writer = createResumeService({
        store,
        aiClient: { ...base, createResumeDraft: write },
        aiAccess: access,
        documentManager: createDocumentManager(),
        readInputs: () =>
          Promise.resolve({
            profile: seed.profile,
            searchPreferences: seed.searchPreferences,
            settings: {
              ...seed.settings,
              writeResumesOnShortlist: true,
              resumeApplicationMode: "tailored_per_job",
            },
          }),
      });
      schedulers.push({ dispose: () => writer.stop() });
      vi.useFakeTimers();
      try {
        writer.start();
        await start();
        await vi.advanceTimersByTimeAsync(2000);
        expect(write).toHaveBeenCalledOnce();
        if (scenario !== "early recovery") {
          expect(scheduler.getState().paused).toBe(true);
          if (scenario === "manual pause" || scenario === "manual probe")
            await scheduler.action({ action: "pause" });
          if (scenario === "manual probe") {
            // A manual probe can leave the real provider blocked until it returns.
            await scheduler.action({ action: "resume" });
            expect(scheduler.getState().paused).toBe(true);
            expect(scheduler.getState().pauseReason).toContain(
              "Insufficient credits",
            );
          }
          recover();
          if (scenario === "manual pause") {
            expect(scheduler.getState()).toMatchObject({
              paused: true,
              pauseReason: "Paused by you.",
            });
            await scheduler.action({ action: "resume" });
          }
        }
        await vi.advanceTimersByTimeAsync(0);
        expect(scheduler.getState().activeCycle?.phase).toBe("writing_resumes");
        expect(apps.forJobs(ids)).toEqual([]);
        await vi.advanceTimersByTimeAsync(2000);
        expect(write).toHaveBeenCalledTimes(2);
        expect(prepare()).toBe(id);
        await scheduler.whenIdle();
        expect(scheduler.getState().lastCycle).toMatchObject({
          status: "completed",
          appliedCount: 1,
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("reports a parked writer even without a resume row and resumes the shortlist after a profile edit", async () => {
    const { store, scheduler, ids, start, apps, prepare } = dailyWave(
      [92],
      true,
    );
    const seed = createSeed();
    let profile = createFreshStartCandidateProfile();
    const writer = createResumeService({
      store,
      aiClient: createDeterministicJobFinderAiClient(),
      documentManager: createDocumentManager(),
      readInputs: () =>
        Promise.resolve({
          profile,
          searchPreferences: seed.searchPreferences,
          settings: {
            ...seed.settings,
            writeResumesOnShortlist: true,
            resumeApplicationMode: "original_resume",
          },
        }),
    });
    schedulers.push({ dispose: () => writer.stop() });
    vi.useFakeTimers();
    try {
      writer.start();
      await start();
      await vi.advanceTimersByTimeAsync(2000);
      expect(scheduler.getState()).toMatchObject({
        activeCycle: null,
        lastCycle: {
          status: "failed",
          needsYouCount: 0,
        },
      });
      expect(scheduler.getState().lastCycle?.error).toContain("profile");
      expect(createResumeStore(store).get(ids[0]!)).toBeNull();
      expect(apps.forJobs(ids)).toEqual([]);
      profile = seed.profile;
      store.notify({ cause: "profile", ids: [], stages: [], searchId: null });
      await start();
      await vi.advanceTimersByTimeAsync(2000);
      expect(prepare()).toBe(ids[0]);
      await scheduler.whenIdle();
      expect(scheduler.getState().lastCycle?.status).toBe("completed");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["queued", "running"])(
    "settles when the only %s application stops on a job move",
    async (state) => {
      const { store, scheduler, ids, start, apps } = dailyWave([92], false);
      await start();
      await vi.waitFor(() =>
        expect(apps.forJobs(ids)[0]?.state).toBe("queued"),
      );
      if (state === "running") expect(apps.claimNext()?.jobId).toBe(ids[0]);
      store.moveJobs({ selection: { ids }, to: "hidden" });
      await scheduler.whenIdle();
      expect(apps.forJobs(ids)[0]?.state).toBe("stopped");
      expect(scheduler.getState().lastCycle).toMatchObject({
        status: "completed",
        sentCount: 0,
      });
    },
  );

  it.each(["ready", "submitted"])(
    "backfills only the unqueued part of a Fill-only wave with a %s job",
    async (state) => {
      const { store, scheduler, ids, start, apps, prepare } = dailyWave(
        [98, 95, 90, 88],
        true,
      );
      const [failed, first, next, overflow] = ids as [
        number,
        number,
        number,
        number,
      ];
      const resumes = createResumeStore(store);
      scheduler.update({ dailySendCap: 2 });
      await start();
      await vi.waitFor(() =>
        expect(scheduler.getState().activeCycle?.phase).toBe("writing_resumes"),
      );
      resumes.failWriting(
        failed,
        "Writer failed",
        resumes.startWritingLease(failed, "original")!,
      );
      writeOriginals(store, [first]);
      await vi.waitFor(() =>
        expect(apps.forJobs([first])[0]?.state).toBe("queued"),
      );
      if (state === "ready") expect(prepare()).toBe(first);
      else {
        store
          .sql(
            "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
          )
          .run(Date.now(), first);
        store.notify({
          cause: "application",
          ids: [first],
          stages: ["applied"],
          searchId: null,
        });
      }
      await vi.waitFor(() =>
        expect(store.getJob(next)?.stage).toBe("shortlisted"),
      );
      writeOriginals(store, [next]);
      await vi.waitFor(() =>
        expect(apps.forJobs([next])[0]?.state).toBe("queued"),
      );
      expect(prepare()).toBe(next);
      await scheduler.whenIdle();
      expect(store.getJob(overflow)?.stage).toBe("found");
      expect(scheduler.getState().lastCycle).toMatchObject({
        appliedCount: 2,
        skippedCapCount: 1,
        needsYouCount: 0,
        error: "Writer failed",
      });
    },
  );

  it("mirrors a global pause and never clears its replacement on Daily resume or stop", async () => {
    const { store, scheduler, ids, start, apps } = dailyWave([92], false);
    const control = createActivityControlStore(store);
    await start();
    await vi.waitFor(() => expect(apps.forJobs(ids)[0]?.state).toBe("queued"));
    const changed =
      vi.fn<NonNullable<DailyRunSchedulerDeps["onStateChange"]>>();
    scheduler.onStateChange(changed);
    const pause = {
      paused: true,
      pausedAt: new Date().toISOString(),
      reason: "Paused from Home",
    };
    control.save(pause);
    expect(changed.mock.calls.at(-1)?.[0]).toMatchObject({
      paused: true,
      pauseReason: pause.reason,
      activeCycle: {
        status: "paused",
        phase: "paused",
      },
    });
    control.save({ paused: false, pausedAt: null, reason: null });
    expect(scheduler.getState()).toMatchObject({
      paused: false,
      activeCycle: { phase: "applying" },
    });
    await scheduler.action({ action: "pause" });
    control.save(pause);
    await scheduler.action({ action: "resume" });
    expect(scheduler.getState()).toMatchObject({
      paused: true,
      pauseReason: pause.reason,
    });
    await scheduler.action({ action: "stop" });
    expect(control.read()).toEqual(pause);
  });
});

describe("Daily run scheduler", () => {
  it("fails on a parked HTTP 400 search, preserves its queue, and starts the next scheduled slot", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    let now = new Date(2026, 11, 8, 8).getTime();
    const timers = createFakeTimerHarness();
    const blocker = createFakePowerSaveBlocker();
    let reject!: () => void;
    const search = createFakeSearch(store, (id, _settings, emit) => {
      if (!reject) {
        reject = () =>
          emit({
            search: store.searches.setRunningError(
              id,
              NESTOR_REQUEST_REJECTED_MESSAGE,
            ),
            parked: {
              owner: "nestor",
              requestRejected: true,
              message: NESTOR_REQUEST_REJECTED_MESSAGE,
              providerMessage: null,
            },
            sources: [],
            progress: null,
            sourceRevision: 1,
          });
      } else {
        emit({
          search: store.searches.finish(id, "done", null),
          sources: [],
          progress: null,
          sourceRevision: 2,
        });
      }
    });
    const scheduler = createDailyRunScheduler({
      store,
      search: search.port,
      now: () => now,
      powerSaveBlocker: blocker.port,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
    schedulers.push(scheduler);
    scheduler.start();
    scheduler.update({ enabled: true, timeLocal: "09:00" });
    await scheduler.action({ action: "run_now" });
    await vi.waitFor(() =>
      expect(scheduler.getState().activeCycle?.searchId).toBeTruthy(),
    );
    reject();
    await scheduler.whenIdle();
    expect(scheduler.getState()).toMatchObject({
      activeCycle: null,
      paused: false,
      lastCycle: {
        status: "failed",
        needsYouCount: 0,
        error: NESTOR_REQUEST_REJECTED_MESSAGE,
      },
    });
    expect(store.searches.latest()?.state).toBe("running");
    expect(search.stopCalls).toBe(0);
    expect(blocker.activeCount()).toBe(0);
    now = new Date(2026, 11, 8, 9).getTime();
    timers.fireAll();
    await vi.waitFor(() => expect(search.startedCalls).toHaveLength(2));
    await scheduler.whenIdle();
    expect(scheduler.getState().lastCycle).toMatchObject({
      trigger: "scheduled",
      status: "completed",
    });
    expect(blocker.activeCount()).toBe(0);
  });

  it("ends the wait when a manual search parks without taking it over", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    let reject!: () => void;
    const search = createFakeSearch(store, (id, _settings, emit) => {
      reject = () =>
        emit({
          search: store.searches.setRunningError(
            id,
            NESTOR_REQUEST_REJECTED_MESSAGE,
          ),
          sources: [],
          progress: null,
          sourceRevision: 1,
        });
    });
    await search.port.start(
      JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    );
    const scheduler = createDailyRunScheduler({ store, search: search.port });
    schedulers.push(scheduler);
    scheduler.start();
    await scheduler.action({ action: "run_now" });
    reject();
    await scheduler.whenIdle();
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "failed",
      searchId: null,
      error: NESTOR_REQUEST_REJECTED_MESSAGE,
    });
    expect(search.startedCalls).toHaveLength(1);
    expect(search.stopCalls).toBe(0);
  });

  it.each(["resume", "apply"])(
    "drains healthy siblings after HTTP 400 during %s and leaves only the rejected work parked for retry",
    async (phase) => {
      const store = openJobStore(":memory:");
      stores.push(store);
      addEnabledSite(store);
      const [first, second] = seedDailyJobs(store, [92, 88]) as [
        number,
        number,
      ];
      createPreferencesStore(store).settings.patch({
        fields: {
          writeResumesOnShortlist: true,
          applicationAutomationMode: "confirm_before_submit",
        },
      });
      const blocker = createFakePowerSaveBlocker();
      const resumes = createResumeStore(store);
      const apps = createApplicationStore(store);
      const scheduler = createDailyRunScheduler({
        store,
        search: emptySearch(store),
        powerSaveBlocker: blocker.port,
      });
      schedulers.push(scheduler);
      scheduler.start();
      await scheduler.action({ action: "run_now" });
      await vi.waitFor(() =>
        expect(scheduler.getState().activeCycle?.phase).toBe("writing_resumes"),
      );
      if (phase === "resume") {
        const lease = resumes.startWritingLease(first, "original")!;
        resumes.parkWriting(first, NESTOR_REQUEST_REJECTED_MESSAGE, lease);
      } else writeOriginals(store, [first]);
      expect(blocker.activeCount()).toBe(1);
      writeOriginals(store, [second]);
      await vi.waitFor(() =>
        expect(apps.forJobs([second])[0]?.state).toBe("queued"),
      );
      const rejected = new Set<number>();
      if (phase === "apply") {
        const row = apps.claimNext()!;
        expect(row.jobId).toBe(first);
        rejected.add(row.id);
        apps.continuePreparation(
          row.id,
          row.attempt,
          NESTOR_REQUEST_REJECTED_MESSAGE,
        );
      }
      const healthy = apps.claimNext(rejected)!;
      expect(healthy.jobId).toBe(second);
      apps.finishPreparation({
        id: healthy.id,
        attempt: healthy.attempt,
        state: "ready",
      });
      await scheduler.whenIdle();
      expect(scheduler.getState()).toMatchObject({
        activeCycle: null,
        paused: false,
        lastCycle: {
          status: "failed",
          needsYouCount: 0,
          error: NESTOR_REQUEST_REJECTED_MESSAGE,
        },
      });
      expect(blocker.activeCount()).toBe(0);
      expect(apps.forJobs([second])[0]?.state).toBe("ready");
      if (phase === "resume") {
        expect(apps.forJobs([first])).toEqual([]);
        expect(resumes.get(first)).toMatchObject({
          state: "queued",
          error: NESTOR_REQUEST_REJECTED_MESSAGE,
        });
        writeOriginals(store, [first]);
        await scheduler.action({ action: "run_now" });
        await vi.waitFor(() =>
          expect(apps.forJobs([first])[0]?.state).toBe("queued"),
        );
      } else {
        expect(apps.forJobs([first])[0]).toMatchObject({
          state: "queued",
          error: NESTOR_REQUEST_REJECTED_MESSAGE,
        });
        expect(apps.claimNext(rejected)).toBeNull();
      }
      const retry = apps.claimNext()!;
      expect(retry.jobId).toBe(first);
      apps.finishPreparation({
        id: retry.id,
        attempt: retry.attempt,
        state: "ready",
      });
      await scheduler.whenIdle();
      expect(blocker.activeCount()).toBe(0);
    },
  );

  it("recovers an interrupted on-disk shortlist at the next slot under current settings, without adopting manual or changed jobs", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-daily-"));
    tempDirs.push(dir);
    const file = path.join(dir, "job-finder.sqlite");
    const first = openJobStore(file);
    const now = new Date(2026, 11, 8, 9).getTime();
    const daily = createDailyRunStore(first);
    addEnabledSite(first);
    const [owned, manual, removed, reselected, approved, rewritten, low] =
      seedDailyJobs(first, [90, 99, 98, 97, 96, 95, 66]) as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ];
    first.moveJobs({ selection: { ids: [manual] }, to: "shortlisted" });
    daily.saveSchedule({ enabled: true, nextRunAtMs: now });
    const cycle = daily.startCycle({
      trigger: "scheduled",
      startedAtMs: now - 86_400_000,
    });
    daily.shortlistWave(cycle.id, [
      owned,
      removed,
      reselected,
      approved,
      rewritten,
      low,
    ]);
    first.moveJobs({ selection: { ids: [removed, reselected] }, to: "found" });
    first.moveJobs({ selection: { ids: [reselected] }, to: "shortlisted" });
    writeOriginals(first, [approved, owned]);
    createResumeStore(first).approve(approved, null);
    createResumeStore(first).setLevel(rewritten, "light");
    daily.saveSchedule({ minFit: 75, dailySendCap: 1 });
    createPreferencesStore(first).settings.patch({
      fields: {
        applicationAutomationMode: "confirm_before_submit",
        writeResumesOnShortlist: false,
      },
    });
    first.close(); // No finishCycle, as on a crash before queueing.

    const store = openJobStore(file);
    stores.push(store);
    const apps = createApplicationStore(store);
    const scheduler = createDailyRunScheduler({
      store,
      search: emptySearch(store),
      now: () => now,
    });
    schedulers.push(scheduler);
    scheduler.start();
    await vi.waitFor(() =>
      expect(apps.forJobs([owned])[0]?.state).toBe("queued"),
    );
    expect(createDailyRunStore(store).getCycle(cycle.id)?.status).toBe(
      "stopped",
    );
    const row = apps.claimNext()!;
    expect(row).toMatchObject({ jobId: owned, mode: "confirm_before_submit" });
    apps.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "ready",
    });
    await scheduler.whenIdle();
    expect(scheduler.getState().lastCycle).toMatchObject({
      trigger: "catch_up",
      status: "completed",
      appliedCount: 1,
    });
    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();
    expect(
      apps.forJobs([manual, removed, reselected, approved, rewritten, low]),
    ).toEqual([]);
    expect(
      createDailyRunStore(store).findEligibleFoundJobsForCycle({ minFit: 65 }),
    ).toEqual([low]);
  });

  it("honors Stop during resume writing across later runs", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    const ids = seedDailyJobs(store, [91]);
    createPreferencesStore(store).settings.patch({
      fields: { writeResumesOnShortlist: true },
    });
    const scheduler = createDailyRunScheduler({
      store,
      search: emptySearch(store),
    });
    schedulers.push(scheduler);
    scheduler.start();
    await scheduler.action({ action: "run_now" });
    await vi.waitFor(() =>
      expect(scheduler.getState().activeCycle?.phase).toBe("writing_resumes"),
    );
    await scheduler.action({ action: "stop" });
    writeOriginals(store, ids);
    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();
    expect(createApplicationStore(store).forJobs(ids)).toEqual([]);
    expect(store.getJob(ids[0]!)?.stage).toBe("shortlisted");
  });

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
        queueMicrotask(() => writeOriginals(store, [savedIds[0]!]));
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
      refreshDailyFits: () => Promise.resolve(store.fitRevision()),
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

  it("gives other roles the prior form context without blocking them, still honoring employer pacing and site quotas", async () => {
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
      store.searches.count(searchId, {
        found: added.length,
        added: added.length,
        scored: added.length,
      });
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
        const idsToWrite = [...change.ids];
        queueMicrotask(() => writeOriginals(store, idsToWrite));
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
    // A CAPTCHA for a different application cannot establish a quota for this employer.
    expect(shortlistedEvents).toEqual([
      paced1, paced2, deel1, deel2, healthy1, healthy2,
    ]);
    expect(applications.forJobs([deel1, deel2]).map((row) => row.state)).toEqual([
      "submitted", "submitted",
    ]);
    expect(
      applications.history().applications.find((row) => row.id === deelAttempt.id),
    ).toMatchObject({
      state: "blocked",
      openSteps: [
        {
          kind: "captcha",
          siteOrigin: "https://jobs.deel.example.test",
          prompt: "Complete the security check on Deel.",
          parked: false,
        },
      ],
    });
    // Over-limit employers and the site with a cooldown stayed in Found.
    for (const untouchedId of [
      paced3,
      paced4,
      paced5,
      cooldown1,
    ]) {
      expect(store.getJob(untouchedId)?.stage).toBe("found");
      expect(applications.forJobs([untouchedId])).toHaveLength(0);
    }
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      shortlistedCount: 6,
      appliedCount: 6,
      sentCount: 6,
      skippedBlockedEmployersCount: 4,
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
      skippedBlockedEmployersCount: 4,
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
      {
        id: oldBoardId,
        score: 99,
        summary: "Old board",
        reasons: [],
        gaps: [],
      },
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
        change.ids?.includes(cycleJobId) &&
        store.getJob(cycleJobId)?.stage === "shortlisted"
      ) {
        queueMicrotask(() => {
          store
            .sql(
              "UPDATE applications SET state = 'submitted', submitted_at = ? WHERE job_id = ?",
            )
            .run(Date.now(), manualJobId);
          writeOriginals(store, [cycleJobId]);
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

describe("Daily scheduler interruption recovery (sleep power loss & persisted running searches)", () => {
  it("clears stale scheduler-owned sleep pause on restart after power loss, wakes original queued applications, and runs catch-up and future slots", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-daily-sleep-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");

    let clockMs = new Date(2026, 11, 14, 9, 0, 0, 0).getTime();
    const s1 = openJobStore(dbPath);
    addEnabledSite(s1);
    createPreferencesStore(s1).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });
    const [j1, j2, j3] = seedDailyJobs(s1, [95, 92, 90]) as [
      number,
      number,
      number,
    ];

    const pm1 = createFakePowerMonitor();
    const apps1 = createApplicationStore(s1);
    const sched1 = createDailyRunScheduler({
      store: s1,
      applications: apps1,
      now: () => clockMs,
      powerMonitor: pm1.port,
      search: emptySearch(s1),
    });
    sched1.start();
    sched1.update({
      enabled: true,
      timeLocal: "09:00",
      dailySendCap: 3,
      minFit: 70,
    });
    await sched1.action({ action: "run_now" });
    await vi.waitFor(() =>
      expect(sched1.getState().activeCycle?.phase).toBe("applying"),
    );
    expect(apps1.forJobs([j1, j2, j3]).map((r) => r.state)).toEqual([
      "queued",
      "queued",
      "queued",
    ]);

    // Computer sleeps while applying -> writes scheduler-owned sleep pause.
    pm1.emitSuspend();
    await vi.waitFor(() => {
      const control = createActivityControlStore(s1).read();
      expect(control.paused).toBe(true);
      expect(control.reason).toBe("Paused while computer slept.");
      expect(control.pauseBehavior).toBe("finish_current");
    });

    // Simulate abrupt power loss: close SQLite WITHOUT sched1.dispose()!
    s1.close();

    // Next day at 10:00 (missed 09:00 slot -> catch-up due).
    clockMs = new Date(2026, 11, 15, 10, 0, 0, 0).getTime();
    const s2 = openJobStore(dbPath);
    stores.push(s2);
    const timers2 = createFakeTimerHarness();
    const wakeApplications = vi.fn();
    const search2 = createFakeSearch(s2, (id, _settings, emit) => {
      emit({
        search: s2.searches.finish(id, "done", null),
        sources: [],
        progress: null,
        sourceRevision: 1,
      });
    });
    const sched2 = createDailyRunScheduler({
      store: s2,
      now: () => clockMs,
      setTimer: timers2.setTimer,
      clearTimer: timers2.clearTimer,
      search: search2.port,
      wakeApplications,
    });
    schedulers.push(sched2);
    sched2.start();

    // Stale sleep pause is cleared synchronously and queued apps are woken.
    expect(createActivityControlStore(s2).read()).toMatchObject({
      paused: false,
      reason: null,
    });
    expect(wakeApplications).toHaveBeenCalledTimes(1);

    // Day 2 catch-up cycle runs instead of silently skipping.
    await vi.waitFor(() => expect(search2.startedCalls).toHaveLength(1));
    await sched2.whenIdle();
    expect(
      (
        s2.sql("SELECT COUNT(*) AS n FROM daily_run_cycles").get() as {
          n: number;
        }
      ).n,
    ).toBe(2);
    // Original queued applications were preserved and never duplicated.
    expect(createApplicationStore(s2).forJobs([j1, j2, j3])).toHaveLength(3);

    // Day 3 scheduled slot at 09:00 also fires cleanly.
    clockMs = new Date(2026, 11, 16, 9, 0, 0, 0).getTime();
    timers2.fireAll();
    await vi.waitFor(() => expect(search2.startedCalls).toHaveLength(2));
    await sched2.whenIdle();
    expect(
      (
        s2.sql("SELECT COUNT(*) AS n FROM daily_run_cycles").get() as {
          n: number;
        }
      ).n,
    ).toBe(3);
  });

  it("clears stale sleep pause and wakes queued work on same-day restart without launching an early cycle", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);

    const morningMs = new Date(2026, 11, 14, 9, 5, 0, 0).getTime();
    const tomorrowSlotMs = new Date(2026, 11, 15, 9, 0, 0, 0).getTime();
    const daily = createDailyRunStore(store);
    daily.saveSchedule({ enabled: true, timeLocal: "09:00", nextRunAtMs: tomorrowSlotMs });
    daily.startCycle({ trigger: "scheduled", startedAtMs: morningMs - 60_000 });
    createActivityControlStore(store).save({
      paused: true,
      pausedAt: new Date(morningMs - 30_000).toISOString(),
      reason: "Paused while computer slept.",
      pauseBehavior: "finish_current",
    });

    const wakeApplications = vi.fn();
    const search = createFakeSearch(store, () => {});
    const scheduler = createDailyRunScheduler({
      store,
      now: () => morningMs,
      search: search.port,
      wakeApplications,
    });
    schedulers.push(scheduler);
    scheduler.start();

    expect(createActivityControlStore(store).read().paused).toBe(false);
    expect(wakeApplications).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(search.startedCalls).toHaveLength(0);
    expect(scheduler.getState().activeCycle).toBeNull();
  });

  it("preserves intentional user pauses (global Home pause and manual Daily pause after sleep) across power loss", async () => {
    // 1. Intentional global pause before power loss stays paused.
    const store1 = openJobStore(":memory:");
    stores.push(store1);
    addEnabledSite(store1);
    const nowMs = new Date(2026, 11, 15, 10, 0, 0, 0).getTime();
    createDailyRunStore(store1).saveSchedule({
      enabled: true,
      timeLocal: "09:00",
      nextRunAtMs: nowMs - 60_000,
    });
    createActivityControlStore(store1).save({
      paused: true,
      pausedAt: new Date(nowMs - 120_000).toISOString(),
      reason: "Paused from Home",
    });
    const wake1 = vi.fn();
    const search1 = createFakeSearch(store1, () => {});
    const sched1 = createDailyRunScheduler({
      store: store1,
      now: () => nowMs,
      search: search1.port,
      wakeApplications: wake1,
    });
    schedulers.push(sched1);
    sched1.start();
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(createActivityControlStore(store1).read()).toMatchObject({
      paused: true,
      reason: "Paused from Home",
    });
    expect(wake1).not.toHaveBeenCalled();
    expect(search1.startedCalls).toHaveLength(0);

    // 2. Sleep during applying, then user manually clicks Daily Pause ->
    // relabels activityControl to "Paused by you." so power loss preserves it.
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-daily-manual-pause-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "job-finder.sqlite");
    const s2a = openJobStore(dbPath);
    addEnabledSite(s2a);
    createPreferencesStore(s2a).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });
    const [jobId] = seedDailyJobs(s2a, [95]) as [number];
    expect(jobId).toBeGreaterThan(0);
    const pm = createFakePowerMonitor();
    const sched2a = createDailyRunScheduler({
      store: s2a,
      powerMonitor: pm.port,
      search: emptySearch(s2a),
    });
    sched2a.start();
    await sched2a.action({ action: "run_now" });
    await vi.waitFor(() =>
      expect(sched2a.getState().activeCycle?.phase).toBe("applying"),
    );
    pm.emitSuspend();
    await vi.waitFor(() =>
      expect(createActivityControlStore(s2a).read().reason).toBe(
        "Paused while computer slept.",
      ),
    );
    await sched2a.action({ action: "pause" });
    expect(createActivityControlStore(s2a).read()).toMatchObject({
      paused: true,
      reason: "Paused by you.",
      pauseBehavior: "finish_current",
    });
    // Power loss without dispose(): manual pause stays intact on restart.
    s2a.close();

    const s2b = openJobStore(dbPath);
    stores.push(s2b);
    const wake2b = vi.fn();
    const sched2b = createDailyRunScheduler({
      store: s2b,
      search: emptySearch(s2b),
      wakeApplications: wake2b,
    });
    schedulers.push(sched2b);
    sched2b.start();
    expect(createActivityControlStore(s2b).read()).toMatchObject({
      paused: true,
      reason: "Paused by you.",
    });
    expect(wake2b).not.toHaveBeenCalled();
  });

  it("releases a late-resolving async suspend pause if resume happens while setActivityControl is in flight", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });
    const [jobId] = seedDailyJobs(store, [94]) as [number];
    expect(jobId).toBeGreaterThan(0);

    const pm = createFakePowerMonitor();
    const controlStore = createActivityControlStore(store);
    let releaseSuspendWrite!: () => void;
    let firstPauseHeld = false;
    const wakeApplications = vi.fn();

    const scheduler = createDailyRunScheduler({
      store,
      powerMonitor: pm.port,
      search: emptySearch(store),
      wakeApplications,
      setActivityControl: async (input) => {
        if (input.paused && !firstPauseHeld) {
          firstPauseHeld = true;
          await new Promise<void>((resolve) => {
            releaseSuspendWrite = resolve;
          });
        }
        controlStore.save({
          paused: input.paused,
          pausedAt: input.paused ? new Date().toISOString() : null,
          reason: input.paused ? (input.reason ?? null) : null,
          ...(input.paused
            ? { pauseBehavior: input.pauseBehavior ?? "finish_current" }
            : {}),
        });
      },
    });
    schedulers.push(scheduler);
    scheduler.start();
    await scheduler.action({ action: "run_now" });
    await vi.waitFor(() =>
      expect(scheduler.getState().activeCycle?.phase).toBe("applying"),
    );

    // Suspend starts async setActivityControl, then resume fires before it resolves.
    pm.emitSuspend();
    await vi.waitFor(() => expect(firstPauseHeld).toBe(true));
    pm.emitResume();
    await vi.waitFor(() => expect(scheduler.getState().paused).toBe(false));

    // Late write resolves now -> must immediately undo itself and wake apps.
    releaseSuspendWrite();
    await vi.waitFor(() => expect(controlStore.read().paused).toBe(false));
    expect(wakeApplications).toHaveBeenCalled();
  });

  it("does not stall on a cold persisted running search and boots/resumes it without launching a redundant second search", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });

    // Leave a crashed `running` search row in SQLite with Daily's exact settings.
    const crashedSearch = store.searches.start(
      {
        depth: "quick",
        postedWithin: "month",
        sites: { all: true, except: [] },
        picky: "balanced",
        note: "",
      },
      1,
    );

    // Case 4a: Cold desktop state before searchService boots (`readPersistedJobSearchStatus`).
    let coldStartCalls = 0;
    const coldScheduler = createDailyRunScheduler({
      store,
      search: {
        start: () => {
          coldStartCalls += 1;
          return Promise.resolve(readPersistedJobSearchStatus(store));
        },
        stop: () => {},
        getStatus: () => readPersistedJobSearchStatus(store),
        onStatus: () => () => {},
        refreshDailyFits: () => Promise.resolve(store.fitRevision()),
      },
    });
    coldScheduler.start();
    await coldScheduler.action({ action: "run_now" });
    await vi.waitFor(() => expect(coldStartCalls).toBe(1));
    coldScheduler.dispose();

    // Case 4a -> real runner boot on start(): runner resumes `crashedSearch`
    // and Daily uses its results with zero redundant second search.
    const jobs = [makeFoundJob(401, "ColdResumeCo")];
    const engine: JobSearchEngine = {
      async collectSource({ target, onCards }) {
        const cards = jobs.map((j) => ({
          url: j.url,
          title: j.title,
          text: `${j.title} — ${j.company}`,
          cardFingerprint: `${j.title}|${j.company}|${j.url}`,
          companyHint: j.company,
          sourceId: target.id,
          sourceLabel: target.label,
        }));
        if (onCards) await onCards(cards);
        return { lane: "http", cards, pagesRead: 1, complete: true, notes: [] };
      },
      async screenCards(input) {
        const { cards, onRelated, onSeen } = input;
        const known = new Set(input.knownUrls(cards.map((c) => c.url)));
        const related = cards.filter((c) => !known.has(c.url));
        const seen = related.map((c) => ({
          url: c.url,
          cardFingerprint: c.cardFingerprint,
          roleGoalsKey: "test",
          verdict: "related" as const,
        }));
        if (onSeen && seen.length) await onSeen(seen);
        if (onRelated && related.length) await onRelated(related);
        return { related, seen, skipped: cards.length - related.length };
      },
      async readListings({ cards, onRead }) {
        const byUrl = new Map(jobs.map((j) => [j.url, j]));
        const found = cards
          .map((c) => byUrl.get(c.url))
          .filter((j): j is FoundJob => Boolean(j));
        const result = { jobs: found, failures: [] };
        if (onRead) await onRead(cards, result);
        return result;
      },
      async fitJobs({ jobs: fitList, onBatch }) {
        const updates = fitList.map((j) => ({
          id: j.id,
          score: 91,
          summary: "Strong fit",
          reasons: ["Match"],
          gaps: [],
          scoredAt: new Date().toISOString(),
        }));
        if (onBatch && updates.length) await onBatch(updates);
        return updates;
      },
    };
    const statusListeners = new Set<(status: JobSearchStatus) => void>();
    let liveRunner: ReturnType<typeof createJobSearchRunner> | null = null;
    const ensureRunner = () => {
      if (liveRunner) return liveRunner;
      liveRunner = createJobSearchRunner({
        store,
        engine,
        readContext: () => Promise.resolve({
          profile: createSeed().profile,
          searchPreferences: createSeed().searchPreferences,
          sources: createJobSitesStore(store)
            .enabled()
            .map((s) =>
              JobDiscoveryTargetSchema.parse({
                id: String(s.id),
                label: s.label,
                startingUrl: s.url,
                enabled: true,
              }),
            ),
          sourceInstructionArtifacts: [],
          countryOptionFallbacks: [],
          savedAnswers: [],
        }),
      });
      liveRunner.onStatus((status) => {
        for (const listener of statusListeners) listener(status);
      });
      return liveRunner;
    };
    const applications = createApplicationStore(store);
    const appliedIds: number[] = [];
    const coldToLiveScheduler = createDailyRunScheduler({
      store,
      applications,
      search: {
        start: async (settings) => {
          const r = ensureRunner();
          await r.start(settings);
          return r.status();
        },
        stop: () => liveRunner?.stop(),
        getStatus: () =>
          liveRunner ? liveRunner.status() : readPersistedJobSearchStatus(store),
        onStatus: (listener) => {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
        refreshDailyFits: (sig) => ensureRunner().refreshDailyFits(sig),
      },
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
    schedulers.push(coldToLiveScheduler, {
      dispose: () => liveRunner?.suspend(),
    });
    coldToLiveScheduler.start();
    await coldToLiveScheduler.action({ action: "run_now" });
    await coldToLiveScheduler.whenIdle();

    const searchRows = store
      .sql("SELECT id, state, found, added FROM searches")
      .all() as Array<{ id: string; state: string; found: number; added: number }>;
    expect(searchRows).toEqual([
      { id: crashedSearch.id, state: "done", found: 1, added: 1 },
    ]);
    expect(appliedIds).toHaveLength(1);
    expect(coldToLiveScheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      searchId: crashedSearch.id,
      foundCount: 1,
      appliedCount: 1,
    });
  });

  it("adopts an already-booted runner resuming a matching running search without starting a second search", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "autonomous_submit",
        writeResumesOnShortlist: false,
      },
    });

    const crashedSearch = store.searches.start(
      {
        depth: "quick",
        postedWithin: "month",
        sites: { all: true, except: [] },
        picky: "balanced",
        note: "",
      },
      1,
    );

    const jobs = [makeFoundJob(402, "WarmResumeCo")];
    const engine: JobSearchEngine = {
      async collectSource({ target, onCards }) {
        const cards = jobs.map((j) => ({
          url: j.url,
          title: j.title,
          text: `${j.title} — ${j.company}`,
          cardFingerprint: `${j.title}|${j.company}|${j.url}`,
          companyHint: j.company,
          sourceId: target.id,
          sourceLabel: target.label,
        }));
        if (onCards) await onCards(cards);
        return { lane: "http", cards, pagesRead: 1, complete: true, notes: [] };
      },
      async screenCards(input) {
        const { cards, onRelated, onSeen } = input;
        const known = new Set(input.knownUrls(cards.map((c) => c.url)));
        const related = cards.filter((c) => !known.has(c.url));
        const seen = related.map((c) => ({
          url: c.url,
          cardFingerprint: c.cardFingerprint,
          roleGoalsKey: "test",
          verdict: "related" as const,
        }));
        if (onSeen && seen.length) await onSeen(seen);
        if (onRelated && related.length) await onRelated(related);
        return { related, seen, skipped: cards.length - related.length };
      },
      async readListings({ cards, onRead }) {
        const byUrl = new Map(jobs.map((j) => [j.url, j]));
        const found = cards
          .map((c) => byUrl.get(c.url))
          .filter((j): j is FoundJob => Boolean(j));
        const result = { jobs: found, failures: [] };
        if (onRead) await onRead(cards, result);
        return result;
      },
      async fitJobs({ jobs: fitList, onBatch }) {
        const updates = fitList.map((j) => ({
          id: j.id,
          score: 92,
          summary: "Strong fit",
          reasons: ["Match"],
          gaps: [],
          scoredAt: new Date().toISOString(),
        }));
        if (onBatch && updates.length) await onBatch(updates);
        return updates;
      },
    };

    // Runner is already booted (like Probe 4b) and immediately resumes crashedSearch.
    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve({
        profile: createSeed().profile,
        searchPreferences: createSeed().searchPreferences,
        sources: createJobSitesStore(store)
          .enabled()
          .map((s) =>
            JobDiscoveryTargetSchema.parse({
              id: String(s.id),
              label: s.label,
              startingUrl: s.url,
              enabled: true,
            }),
          ),
        sourceInstructionArtifacts: [],
        countryOptionFallbacks: [],
        savedAnswers: [],
      }),
    });
    const startSpy = vi.fn(async (settings: Parameters<typeof runner.start>[0]) => {
      await runner.start(settings);
      return runner.status();
    });
    const applications = createApplicationStore(store);
    const appliedIds: number[] = [];
    const scheduler = createDailyRunScheduler({
      store,
      applications,
      search: {
        start: startSpy,
        stop: () => runner.stop(),
        getStatus: () => runner.status(),
        onStatus: (l) => runner.onStatus(l),
        refreshDailyFits: (sig) => runner.refreshDailyFits(sig),
      },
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
    schedulers.push(scheduler, { dispose: () => runner.suspend() });
    scheduler.start();
    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();

    expect(startSpy).not.toHaveBeenCalled();
    const searchRows = store
      .sql("SELECT id, state, found, added FROM searches")
      .all() as Array<{ id: string; state: string; found: number; added: number }>;
    expect(searchRows).toEqual([
      { id: crashedSearch.id, state: "done", found: 1, added: 1 },
    ]);
    expect(appliedIds).toHaveLength(1);
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      searchId: crashedSearch.id,
      foundCount: 1,
      appliedCount: 1,
    });
  });

  it("boots a cold persisted non-matching search, waits for it to finish, and then runs Daily's own search", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);

    // Persisted crashed manual search with a custom note (does NOT match Daily's settings).
    const crashedManual = store.searches.start(
      {
        depth: "thorough",
        postedWithin: "month",
        sites: { all: true, except: [] },
        picky: "balanced",
        note: "rust systems only",
      },
      1,
    );

    const statusListeners = new Set<(status: JobSearchStatus) => void>();
    let booted = false;
    let currentSearch = crashedManual;
    let startCalls = 0;
    let dailySearchId: string | null = null;
    const emit = (status: JobSearchStatus) => {
      for (const listener of statusListeners) listener(status);
    };

    const scheduler = createDailyRunScheduler({
      store,
      search: {
        start: (settings) => {
          startCalls += 1;
          if (!booted) {
            // First start() boots the runner, which resumes crashedManual first.
            booted = true;
            const liveStatus: JobSearchStatus = {
              fitRunning: true,
              search: currentSearch,
              sources: [],
              progress: null,
              sourceRevision: 1,
            };
            queueMicrotask(() => {
              currentSearch = store.searches.finish(
                crashedManual.id,
                "done",
                null,
              )!;
              emit({
                fitRunning: false,
                search: currentSearch,
                sources: [],
                progress: null,
                sourceRevision: 2,
              });
            });
            return Promise.resolve(liveStatus);
          }
          // Second start() runs Daily's own search.
          const record = store.searches.start(settings, 1);
          dailySearchId = record.id;
          currentSearch = store.searches.finish(record.id, "done", null)!;
          const doneStatus: JobSearchStatus = {
            fitRunning: false,
            search: currentSearch,
            sources: [],
            progress: null,
            sourceRevision: 3,
          };
          emit(doneStatus);
          return Promise.resolve(doneStatus);
        },
        stop: () => {},
        getStatus: () =>
          booted
            ? {
                fitRunning: currentSearch.state === "running",
                search: currentSearch,
                sources: [],
                progress: null,
                sourceRevision: currentSearch.state === "running" ? 1 : 2,
              }
            : readPersistedJobSearchStatus(store),
        onStatus: (listener) => {
          statusListeners.add(listener);
          return () => statusListeners.delete(listener);
        },
        refreshDailyFits: () => Promise.resolve(store.fitRevision()),
      },
    });
    schedulers.push(scheduler);
    scheduler.start();
    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();

    expect(startCalls).toBe(2);
    expect(dailySearchId).not.toBeNull();
    expect(dailySearchId).not.toBe(crashedManual.id);
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "completed",
      searchId: dailySearchId,
    });
  });

  it("refreshes prospective fit_stale=0 jobs with expired validThrough or stale scorer/timezone fingerprint without waking the unseen backlog", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "confirm_before_submit",
        writeResumesOnShortlist: false,
      },
    });
    const seed = createSeed();
    const context = {
      profile: {
        ...seed.profile,
        currentLocation: "Prishtina, Kosovo",
        currentCountry: "XK",
        timeZone: "Europe/Belgrade",
      },
      searchPreferences: seed.searchPreferences,
      sources: [],
      sourceInstructionArtifacts: [],
      savedAnswers: [],
      countryOptionFallbacks: [],
      remoteCountsAsAnyLocation: true,
    };
    const fp = fitContextFingerprints(context);
    const legacyV21 = fp.legacyContext.find((c) =>
      c.scoringFingerprint.endsWith(":21"),
    )!;
    store.syncFitContext(legacyV21.fingerprint, legacyV21.scoringFingerprint);

    const [expiredId, oldTzId, unseenBacklogId] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        {
          ...makeFoundJob(901),
          facts: {
            fullListingRead: true,
            employerPosting: {
              pageUrl: makeFoundJob(901).url,
              title: makeFoundJob(901).title,
              jobLocations: ["Remote"],
              metadata: { validThrough: "2026-12-12" },
            },
          },
        },
        makeFoundJob(902),
        makeFoundJob(903),
      ],
    }).added as [number, number, number];

    store.setFit([
      {
        id: expiredId,
        score: 92,
        summary: "Scored before deadline",
        reasons: [],
        gaps: [],
        scoredAt: "2026-12-10T00:00:00.000Z",
        inputFingerprint: fitInputFingerprint(
          fitContextFingerprint(context),
          store.getJob(expiredId)!,
          undefined,
          "2026-12-10",
        ),
      },
      {
        id: oldTzId,
        score: 88,
        summary: "Scored under legacy v21 without timeZone",
        reasons: [],
        gaps: [],
        inputFingerprint: fitInputFingerprint(
          legacyV21.fingerprint,
          store.getJob(oldTzId)!,
        ),
      },
      {
        id: unseenBacklogId,
        score: 40,
        summary: "Unseen low-fit backlog",
        reasons: [],
        gaps: [],
        inputFingerprint: fitInputFingerprint(
          legacyV21.fingerprint,
          store.getJob(unseenBacklogId)!,
        ),
      },
    ]);
    // Upgrade fit_context to current version + timeZone (keeps fit_stale=0).
    store.syncFitContext(fp.fingerprint, fp.scoringFingerprint, fp.legacyContext);

    const rescoredIds: number[] = [];
    const runner = createJobSearchRunner({
      store,
      engine: {
        collectSource: vi.fn(),
        screenCards: vi.fn(),
        readListings: vi.fn(),
        fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) => {
          rescoredIds.push(...jobs.map((j) => j.id));
          return Promise.resolve(jobs.map((j) =>
            j.id === expiredId
              ? {
                  id: j.id,
                  score: 0,
                  closed: true,
                  summary: "Expired validThrough 2026-12-12.",
                  reasons: [],
                  gaps: [],
                }
              : {
                  id: j.id,
                  score: 12,
                  summary: "Requires US Eastern timezone.",
                  reasons: [],
                  gaps: [],
                  eligibility: {
                    assessment: "blocked" as const,
                    explanation: "US Eastern timezone only.",
                    quote: "EST only",
                    kind: "country_remote",
                    countries: ["US"],
                  },
                },
          ));
        }),
      },
      readContext: () => Promise.resolve(context),
    });
    const apps = createApplicationStore(store);
    const applyJobs = vi.fn<NonNullable<DailyRunSchedulerDeps["applyJobs"]>>(
      (input, mode, options) => apps.applyJobs(input, mode, undefined, options),
    );
    const scheduler = createDailyRunScheduler({
      store,
      applications: apps,
      now: () => Date.parse("2026-12-16T12:00:00.000Z"),
      search: {
        start: async (s) => {
          await runner.start(s);
          return runner.status();
        },
        stop: () => runner.stop(),
        getStatus: () => runner.status(),
        onStatus: (l) => runner.onStatus(l),
        refreshDailyFits: (sig) => runner.refreshDailyFits(sig),
      },
      applyJobs,
    });
    schedulers.push(scheduler);
    scheduler.start();
    scheduler.update({ dailySendCap: 5, minFit: 70, postedWithin: "any" });
    await scheduler.action({ action: "run_now" });
    await scheduler.whenIdle();
    runner.suspend();

    expect(rescoredIds.sort()).toEqual([expiredId, oldTzId].sort());
    expect(applyJobs).not.toHaveBeenCalled();
    expect(store.getJob(expiredId)).toMatchObject({
      stage: "hidden",
      hideOwner: "closed_listing",
    });
    expect(store.getJob(oldTzId)).toMatchObject({
      stage: "hidden",
      hideOwner: "ineligible_listing",
    });
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(unseenBacklogId),
    ).toEqual({ fit_stale: 0 });
  });

  it("retires failed pre-writer jobs before freshCap slicing so ready siblings apply and failed jobs never re-enter Cycle 2", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    createPreferencesStore(store).settings.patch({
      fields: {
        applicationAutomationMode: "confirm_before_submit",
        writeResumesOnShortlist: true,
      },
    });
    const [failedPlaceId, readyGoodId] = seedDailyJobs(store, [95, 90]) as [
      number,
      number,
    ];
    const resumes = createResumeStore(store);
    const apps = createApplicationStore(store);
    const appliedIds: number[] = [];
    const scheduler = createDailyRunScheduler({
      store,
      applications: apps,
      search: emptySearch(store),
      applyJobs: (input, mode) => {
        if ("ids" in input.selection) appliedIds.push(...input.selection.ids);
        const queued = apps.applyJobs(input, mode);
        for (const id of queued.queuedJobIds) {
          const row = apps.claimNext()!;
          expect(row.jobId).toBe(id);
          apps.finishPreparation({
            id: row.id,
            attempt: row.attempt,
            state: "ready",
          });
        }
        return queued;
      },
    });
    schedulers.push(scheduler);
    scheduler.start();
    scheduler.update({ dailySendCap: 2, minFit: 70, postedWithin: "any" });

    const runPromise = scheduler.action({ action: "run_now" });
    await vi.waitFor(() => {
      expect(store.getJob(failedPlaceId)?.stage).toBe("shortlisted");
      expect(store.getJob(readyGoodId)?.stage).toBe("shortlisted");
    });

    // Tighten daily cap to 1 while resumes are in flight, fail the first job at
    // pre-writer with a non-recoverable place rejection, and finish the sibling.
    scheduler.update({ dailySendCap: 1 });
    resumes.failWriting(
      failedPlaceId,
      "Requires US residence.",
      resumes.startWritingLease(failedPlaceId, "original")!,
      { postingResult: { category: "place", reason: "Requires US residence." } },
    );
    resumes.finishWriting(
      readyGoodId,
      null,
      resumes.startWritingLease(readyGoodId, "original")!,
    );
    await runPromise;
    await scheduler.whenIdle();

    expect(appliedIds).toEqual([readyGoodId]);
    expect(store.getJob(readyGoodId)?.stage).toBe("shortlisted");
    const daily = createDailyRunStore(store);
    const report = daily.readReport({ cycleId: daily.getLastCycle()!.id });
    expect(report?.preparation.jobs).toContainEqual(
      expect.objectContaining({
        jobId: failedPlaceId,
        reason: "place",
        detail: "Requires US residence.",
      }),
    );
    expect(daily.findEligibleFoundJobsForCycle({ minFit: 70 })).toEqual([]);
  });

  it("stops the Daily cycle cleanly when the user stops the Daily-owned search directly", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    addEnabledSite(store);
    seedDailyJobs(store, [95]);
    const apps = createApplicationStore(store);
    const fake = createFakeSearch(store, () => new Promise<void>(() => {}));
    const scheduler = createDailyRunScheduler({
      store,
      applications: apps,
      search: fake.port,
    });
    schedulers.push(scheduler);
    scheduler.start();

    await scheduler.action({ action: "run_now" });
    await vi.waitFor(() =>
      expect(scheduler.getState().activeCycle?.phase).toBe("searching"),
    );
    // Simulate clicking Stop search directly on the Search panel while Daily owns it.
    fake.port.stop();
    await scheduler.whenIdle();

    expect(scheduler.getState().activeCycle).toBeNull();
    expect(scheduler.getState().lastCycle).toMatchObject({
      status: "stopped",
      shortlistedCount: 0,
      appliedCount: 0,
    });
  });
});
