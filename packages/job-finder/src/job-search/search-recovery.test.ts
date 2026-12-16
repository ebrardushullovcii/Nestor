import {
  CandidateProfileSchema,
  JobSearchPreferencesSchema,
  JobSearchSettingsSchema,
  jobSiteTarget,
  type FoundJob,
} from "@nestor/contracts";
import type { AiAccessBlock } from "@nestor/ai-providers/access-state";
import type { AiAccessWatch } from "../internal/ai-access-watch";
import {
  createJobSitesStore,
  createSearchSourcesStore,
  openJobStore,
  readPersistedJobSearchStatus,
  type JobStore,
} from "@nestor/db/job-store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJobCommandRunner } from "../job-commands";
import type { JobSearchEngine } from "./engine";
import { fitContextFingerprints } from "./fit-input";
import { createJobSearchRunner } from "./runner";
import type { JobSearchContext, JobSearchRunner } from "./types";

const stores: JobStore[] = [];
const runners: JobSearchRunner[] = [];

afterEach(() => {
  for (const runner of runners.splice(0)) runner.suspend();
  for (const store of stores.splice(0)) store.close();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeContext(sources: JobSearchContext["sources"] = []): JobSearchContext {
  return {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Avery",
      lastName: "Quinn",
      fullName: "Avery Quinn",
      headline: "Senior Full-Stack Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume-1",
        fileName: "avery.pdf",
        uploadedAt: "2026-12-01T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Full-Stack Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources,
    sourceInstructionArtifacts: [],
  };
}

function makeJob(n: number, overrides: Partial<FoundJob> = {}): FoundJob {
  return {
    title: `Software Engineer ${n}`,
    company: `Northwind ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "1",
    sourceLabel: "Board",
    sourceJobId: `job-${n}`,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Build reliable software ${n}.`,
    facts: { fullListingRead: true },
    ...overrides,
  };
}

function makeEngine(overrides: Partial<JobSearchEngine> = {}): JobSearchEngine {
  return {
    collectSource: vi.fn<JobSearchEngine["collectSource"]>(() =>
      Promise.resolve({
        cards: [],
        pagesRead: 1,
        complete: true,
        notes: [],
      }),
    ),
    screenCards: vi.fn<JobSearchEngine["screenCards"]>(({ cards }) =>
      Promise.resolve({
        related: [...cards],
        seen: [],
        skipped: 0,
      }),
    ),
    readListings: vi.fn<JobSearchEngine["readListings"]>(({ cards }) =>
      Promise.resolve({
        jobs: cards.map((card, index) =>
          makeJob(index + 1, {
            url: card.url,
            title: card.title,
            sourceId: card.sourceId,
            sourceLabel: card.sourceLabel,
          }),
        ),
        failures: [],
      }),
    ),
    fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
      Promise.resolve(
        jobs.map((job) => ({
          id: job.id,
          score: 78,
          summary: "Good fit",
          short: "Good fit",
          reasons: ["Matches stack"],
          gaps: [],
        })),
      ),
    ),
    ...overrides,
  };
}

describe("search recovery, partial sources, and missing/stale fit pickup", () => {
  it("reports persisted partial/failed sites and pending/deferred fit counts before a runner boots", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const search = store.searches.start(JobSearchSettingsSchema.parse({}), 10);
    const sources = createSearchSourcesStore(store);
    for (let i = 1; i <= 7; i++) {
      sources.put(search.id, {
        sourceId: String(i),
        label: `Partial ${i}`,
        url: `https://partial-${i}.example.test/jobs`,
        state: "partial",
        lane: "http",
        phase: null,
        cards: 50,
        related: 10,
        unrelated: 40,
        seen: 0,
        failedReads: 0,
        found: 10,
        added: 10,
        hidden: 0,
        message: "Quick stopped early.",
      });
    }
    sources.put(search.id, {
      sourceId: "8",
      label: "Failed 8",
      url: "https://failed-8.example.test/jobs",
      state: "failed",
      lane: "http",
      phase: null,
      cards: 0,
      related: 0,
      unrelated: 0,
      seen: 0,
      failedReads: 0,
      found: 0,
      added: 0,
      hidden: 0,
      message: "HTTP 503",
    });
    store.searches.finish(search.id, "done", null);

    const { added } = store.saveFoundJobs({
      searchId: search.id,
      jobs: Array.from({ length: 10 }, (_, i) => makeJob(i + 1)),
    });
    // 5 scored current (fit_stale=0), 3 view-deferred stale (fit_stale=4), 2 unscored (fit_score=-1)
    store.setFit(
      added.slice(0, 8).map((id) => ({
        id,
        score: 74,
        summary: "Scored",
        reasons: [],
        gaps: [],
      })),
    );
    store
      .sql("UPDATE jobs SET fit_stale = 4 WHERE id IN (?, ?, ?)")
      .run(added[5]!, added[6]!, added[7]!);

    const cold = readPersistedJobSearchStatus(store);
    expect(cold.fitRunning).toBe(false);
    expect(cold.fitChecking).toBe(2);
    expect(cold.fitRechecking).toBe(0);
    expect(cold.fitDeferred).toBe(3);
    expect(cold.progress).toMatchObject({ partial: 7, failed: 1 });

    // createJobCommandRunner's search_status uses the same persisted view without booting search().
    const bootSearch = vi.fn();
    const runCommand = createJobCommandRunner({
      store,
      search: bootSearch,
      currentSearch: () => null,
    });
    const viaCommand = await runCommand("search_status", {});
    expect(viaCommand).toEqual(cold);
    expect(bootSearch).not.toHaveBeenCalled();
  });

  it("missing_and_stale previews and queues only unscored and stale open Found jobs without touching current, hidden, closed, or shortlisted rows", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const context = makeContext();
    const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
    store.syncFitContext(fingerprint, scoringFingerprint);

    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 10 }, (_, i) => makeJob(i + 1)),
    });
    const [
      currentA,
      currentB,
      deferredA,
      deferredB,
      unscoredA,
      queuedStaleA,
      shortlistedJob,
      closedJob,
      hiddenDeferred,
      hiddenUnscored,
    ] = added as [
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
    store.setFit(
      [
        currentA,
        currentB,
        deferredA,
        deferredB,
        queuedStaleA,
        shortlistedJob,
        closedJob,
        hiddenDeferred,
      ].map((id) => ({
        id,
        score: 72,
        summary: "Initial score",
        reasons: [],
        gaps: [],
      })),
    );
    store
      .sql("UPDATE jobs SET fit_stale = 4 WHERE id IN (?, ?, ?)")
      .run(deferredA, deferredB, hiddenDeferred);
    store.sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?").run(queuedStaleA);
    store.setStage([shortlistedJob], "shortlisted");
    store
      .sql(
        "UPDATE jobs SET stage = 'hidden', hide_owner = 'closed_listing', stage_note = 'Closed: expired' WHERE id = ?",
      )
      .run(closedJob);
    store.setStage([hiddenDeferred, hiddenUnscored], "hidden");

    const scoredBatches: number[][] = [];
    const engine = makeEngine({
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) => {
        scoredBatches.push(jobs.map((job) => job.id));
        return Promise.resolve(
          jobs.map((job) => ({
            id: job.id,
            score: 88,
            summary: "Refreshed score",
            reasons: [],
            gaps: [],
          })),
        );
      }),
    });
    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(runner);
    const runCommand = createJobCommandRunner({
      store,
      search: () => Promise.resolve(runner),
      currentSearch: () => runner,
    });

    const preview = await runCommand("rescore_saved_preview", {
      scope: "missing_and_stale",
    });
    expect(preview).toMatchObject({
      scope: "missing_and_stale",
      rowCount: 4,
      foundCount: 4,
      hiddenCount: 0,
      cachedCount: 0,
      deferredCount: 2,
      unscoredCount: 1,
      alreadyQueuedCount: 2,
    });

    const result = await runCommand("rescore_saved_jobs", {
      scope: "missing_and_stale",
    });
    expect(result.queued).toBe(4);

    await vi.waitFor(() => {
      expect(runner.status().fitRunning).toBe(false);
      expect(runner.status().fitChecking).toBe(0);
    });

    const scoredIds = scoredBatches.flat().sort((a, b) => a - b);
    expect(scoredIds).toEqual(
      [deferredA, deferredB, unscoredA, queuedStaleA].sort((a, b) => a - b),
    );
    // Current Found jobs, closed jobs, shortlisted jobs, and hidden deferred rows were untouched.
    expect(store.getJob(currentA)?.fitScore).toBe(72);
    expect(store.getJob(currentB)?.fitScore).toBe(72);
    expect(store.getJob(shortlistedJob)?.fitScore).toBe(72);
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(hiddenDeferred),
    ).toEqual({ fit_stale: 4 });
    expect(runner.status().fitDeferred).toBeUndefined();
  });

  it("stops cleanly with saved listings, updates sourceRevision, and scores pending saved jobs with live progress without re-reading sites", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const sites = createJobSitesStore(store);
    sites.add({
      text: "https://first.example.test/jobs\nhttps://second.example.test/jobs",
    });
    const targets = sites.enabled().map(jobSiteTarget);
    const context = makeContext(targets);

    const holdSecondSite = deferred<void>();
    const holdFit = deferred<void>();
    const firstFitStarted = deferred<void>();
    const secondFitStarted = deferred<void>();
    let fitCalls = 0;

    const engine = makeEngine({
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(
        async ({ target, onCards }) => {
          if (target.id === targets[1]!.id) {
            await holdSecondSite.promise;
            return { cards: [], pagesRead: 1, complete: true, notes: [] };
          }
          const cards = [1, 2, 3].map((n) => ({
            url: `https://first.example.test/jobs/${n}`,
            title: `Engineer ${n}`,
            text: `Engineer ${n} Remote`,
            cardFingerprint: `fp-${n}`,
            sourceId: target.id,
            sourceLabel: target.label,
          }));
          await onCards?.(cards);
          return { cards, pagesRead: 1, complete: true, notes: [] };
        },
      ),
      fitJobs: vi.fn<JobSearchEngine["fitJobs"]>(async ({ jobs }) => {
        fitCalls += 1;
        if (fitCalls === 1) {
          firstFitStarted.resolve();
          await holdFit.promise;
          return [];
        }
        secondFitStarted.resolve();
        return jobs.map((job) => ({
          id: job.id,
          score: 84,
          summary: "Scored on recovery",
          reasons: [],
          gaps: [],
        }));
      }),
    });

    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(runner);

    await runner.start({ depth: "quick", postedWithin: "any" });
    await firstFitStarted.promise;

    const revisionBeforeStop = runner.status().sourceRevision;
    runner.stop();
    holdSecondSite.resolve();
    holdFit.resolve();

    const stoppedStatus = runner.status();
    expect(stoppedStatus.search?.state).toBe("stopped");
    expect(stoppedStatus.sourceRevision).toBeGreaterThan(revisionBeforeStop);
    expect(stoppedStatus.progress?.stopped).toBeGreaterThanOrEqual(1);
    expect(stoppedStatus.fitRunning).toBe(false);
    expect(stoppedStatus.fitError).toBeNull();
    expect(stoppedStatus.fitChecking).toBe(3);

    const collectCallsBeforeFit = (
      engine.collectSource as ReturnType<typeof vi.fn>
    ).mock.calls.length;

    // Resuming fit scores ONLY the 3 pending saved jobs without touching sites again.
    const scoredPromise = runner.scoreUnscored(true);
    expect(runner.status().fitRunning).toBe(true);
    await secondFitStarted.promise;
    expect(await scoredPromise).toBe(3);
    expect(
      (engine.collectSource as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(collectCallsBeforeFit);
    expect(runner.status().fitRunning).toBe(false);
    expect(runner.status().fitChecking).toBe(0);
  });

  it("materializes planned sites when stopping a parked search and keeps them resumable via keepReading", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const sites = createJobSitesStore(store);
    sites.add({
      text: "https://one.example.test/jobs\nhttps://two.example.test/jobs",
    });
    const targets = sites.enabled().map(jobSiteTarget);
    const context = makeContext(targets);

    const refusedListeners = new Set<(block: AiAccessBlock) => void>();
    const aiAccess: AiAccessWatch = {
      status: () => "available",
      letCallsThrough: vi.fn(),
      onRefused: (fn) => {
        refusedListeners.add(fn);
        return () => {
          refusedListeners.delete(fn);
        };
      },
      onChange: () => () => undefined,
      onRecheck: () => () => undefined,
    };

    const collected: string[] = [];
    const engine = makeEngine({
      collectSource: vi.fn<JobSearchEngine["collectSource"]>(({ target }) => {
        collected.push(target.id);
        return Promise.resolve({
          cards: [],
          pagesRead: 1,
          complete: true,
          notes: [],
        });
      }),
    });

    const runner = createJobSearchRunner({
      store,
      engine,
      aiAccess,
      readContext: () => Promise.resolve(context),
    });
    runners.push(runner);

    const started = await runner.start({ depth: "quick", postedWithin: "any" });
    // Park immediately before execute() runs.
    for (const listener of refusedListeners) {
      listener({
        id: "block-1",
        owner: "person",
        provider: "https://provider.example.test",
        reason: "funding",
        message: "Your AI account refused.",
        providerMessage: null,
        actionUrl: null,
        since: new Date().toISOString(),
      });
    }
    expect(runner.status().parked).not.toBeNull();

    const revBefore = runner.status().sourceRevision;
    runner.stop();
    expect(runner.status().search?.state).toBe("stopped");
    expect(runner.status().sourceRevision).toBeGreaterThan(revBefore);
    expect(
      createSearchSourcesStore(store).unfinishedIds(started.id),
    ).toEqual(targets.map((target) => target.id));

    await runner.keepReading();
    await vi.waitFor(() => {
      expect(runner.status().search?.state).toBe("done");
    });
    expect(collected.sort()).toEqual(targets.map((target) => target.id).sort());
  });

  it("reports fitWaitingOnApply when active Apply holds fit scoring and updates status when triage hides unscored jobs", async () => {
    const store = openJobStore(":memory:");
    stores.push(store);
    const context = makeContext();
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [makeJob(1), makeJob(2)],
    });

    let applyActive = true;
    const engine = makeEngine();
    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
      isApplyActive: () => applyActive,
    });
    runners.push(runner);

    const statuses: ReturnType<JobSearchRunner["status"]>[] = [];
    const off = runner.onStatus((s) => statuses.push(s));
    try {
      expect(await runner.scoreUnscored(true)).toBe(0);
      expect(runner.status().fitWaitingOnApply).toBe(true);
      expect(runner.status().fitChecking).toBe(2);

      // Hiding one unscored job updates status.fitChecking through store change notification.
      store.moveJobs({ selection: { ids: [added[0]!] }, to: "hidden" });
      await vi.waitFor(() => {
        expect(statuses.at(-1)?.fitChecking).toBe(1);
      });

      // Keep explicit removed-site error clear.
      await expect(runner.keepReading(99999)).rejects.toThrow(
        "This site is no longer in your list.",
      );
      applyActive = false;
    } finally {
      off();
    }
  });
});
