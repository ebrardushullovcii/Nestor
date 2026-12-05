import type { JobSearchStatus } from "@nestor/contracts";
import { openJobStore } from "@nestor/db/job-store";
import { afterEach, describe, expect, it } from "vitest";

import { createJobCommandRunner, type JobSearchControl } from "./job-commands";

const store = openJobStore(":memory:");
afterEach(() => {
  store.db.exec("DELETE FROM jobs; DELETE FROM searches;");
});

function job(n: number) {
  return {
    title: `Designer ${n}`,
    company: "Acme",
    location: "Remote",
    workModes: [],
    url: `https://jobs.example.test/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Board",
    sourceJobId: null,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Listing ${n}`,
  };
}

describe("job commands", () => {
  it("shortlists and undoes through the same commands the chat uses", async () => {
    const run = createJobCommandRunner({
      store,
      search: () => Promise.reject(new Error("no search in this test")),
      currentSearch: () => null,
    });
    const { added } = store.saveFoundJobs({
      searchId: null,
      jobs: [job(1), job(2)],
    });
    const moved = await run("move_jobs", {
      selection: { ids: [added[0]] },
      to: "shortlisted",
    });
    expect(moved.counts).toMatchObject({ found: 1, shortlisted: 1 });
    const page = await run("list_jobs", { stage: "shortlisted" });
    expect(page.rows.map((row) => row.title)).toEqual(["Designer 1"]);
    const undone = await run("undo_move", { moveId: moved.moveId });
    expect(undone.counts).toMatchObject({ found: 2, shortlisted: 0 });
  });

  it("refuses bad input and unknown commands", async () => {
    const run = createJobCommandRunner({
      store,
      search: () => Promise.reject(new Error("no search in this test")),
      currentSearch: () => null,
    });
    await expect(run("move_jobs", { to: "applied" })).rejects.toThrow();
    await expect(
      run("delete_everything" as "stage_counts", {}),
    ).rejects.toThrow(/no job command/u);
  });

  it("starts a search with the chosen settings and reports it", async () => {
    let started: unknown = null;
    const status: JobSearchStatus = {
      search: null,
      sources: [],
      progress: null,
      sourceRevision: 0,
    };
    const search: JobSearchControl = {
      start: (settings) => {
        started = settings;
        return Promise.resolve();
      },
      retrySource: () => Promise.resolve(undefined),
      keepReading: () => Promise.resolve(undefined),
      stop: () => undefined,
      status: () => status,
      scoreUnscored: () => Promise.resolve(0),
    };
    const run = createJobCommandRunner({
      store,
      search: () => Promise.resolve(search),
      currentSearch: () => search,
    });
    await run("start_search", { depth: "thorough", picky: "strict" });
    expect(started).toMatchObject({
      depth: "thorough",
      picky: "strict",
      postedWithin: "month",
      sites: { all: true, except: [] },
    });
  });

  it("previews and queues explicit saved-job re-scores and triggers scoreUnscored(true)", async () => {
    const scoreCalls: Array<boolean | undefined> = [];
    const status: JobSearchStatus = {
      search: null,
      sources: [],
      progress: null,
      sourceRevision: 3,
    };
    const search: JobSearchControl = {
      start: () => Promise.resolve(),
      retrySource: () => Promise.resolve(undefined),
      keepReading: () => Promise.resolve(undefined),
      stop: () => undefined,
      status: () => status,
      scoreUnscored: (explicit) => {
        scoreCalls.push(explicit);
        return Promise.resolve(0);
      },
    };
    const run = createJobCommandRunner({
      store,
      search: () => Promise.resolve(search),
      currentSearch: () => search,
    });

    // Empty store returns zeroed preview and exits cleanly without kicking scoreUnscored.
    const emptyPreview = await run("rescore_saved_preview", {});
    expect(emptyPreview).toMatchObject({
      scope: "found",
      rowCount: 0,
      estimatedBatches: 0,
      estimatedListCostUsd: 0,
      estimatedAllowanceUsd: 0,
      modelLabel: "deepseek-v4.1-flash",
    });
    const emptyResult = await run("rescore_saved_jobs", {});
    expect(emptyResult).toEqual({ queued: 0, status });
    expect(scoreCalls).toEqual([]);

    const [foundCached, hiddenCached, closedHidden] = store.saveFoundJobs({
      searchId: null,
      jobs: [job(1), job(2), job(3)],
    }).added as [number, number, number];
    store.setFit([
      {
        id: foundCached,
        score: 88,
        summary: "Strong fit",
        short: "Strong fit",
        reasons: [],
        gaps: [],
      },
      {
        id: hiddenCached,
        score: 64,
        summary: "Hidden fit",
        short: "Hidden fit",
        reasons: [],
        gaps: [],
      },
      {
        id: closedHidden,
        score: 70,
        summary: "Closed",
        short: "Closed",
        reasons: [],
        gaps: [],
      },
    ]);
    store.moveJobs({ selection: { ids: [hiddenCached] }, to: "hidden" });
    store.closeFoundUrls([store.getJob(closedHidden)!.url]);

    const foundPreview = await run("rescore_saved_preview", {});
    expect(foundPreview).toMatchObject({
      scope: "found",
      rowCount: 1,
      foundCount: 1,
      hiddenCount: 0,
      cachedCount: 1,
      deferredCount: 0,
      alreadyQueuedCount: 0,
    });

    const allPreview = await run("rescore_saved_preview", {
      scope: "found_and_hidden",
    });
    expect(allPreview).toMatchObject({
      scope: "found_and_hidden",
      rowCount: 2,
      foundCount: 1,
      hiddenCount: 1,
      cachedCount: 2,
      deferredCount: 0,
      alreadyQueuedCount: 0,
    });

    // Queue found scope -> marks foundCached stale without wiping cached ranking and calls scoreUnscored(true).
    const rescoreFound = await run("rescore_saved_jobs", { scope: "found" });
    expect(rescoreFound).toEqual({ queued: 1, status });
    expect(scoreCalls).toEqual([true]);
    expect(store.getJob(foundCached)).toMatchObject({
      fitScore: 88,
      fitSummary: "Strong fit",
      fitShort: "Strong fit",
      fitStale: true,
    });
    expect(store.getJob(hiddenCached)?.fitStale).toBe(false);

    // Re-running when all rows in scope are already pending still kicks scoreUnscored(true) and reports the active re-score count.
    const rescoreAlreadyPending = await run("rescore_saved_jobs", {
      scope: "found",
    });
    expect(rescoreAlreadyPending).toEqual({ queued: 1, status });
    expect(scoreCalls).toEqual([true, true]);

    // When all eligible rows only had an automatic pending score (fit_stale=1),
    // confirming upgrades them to forced re-scores (fit_stale=5) and reports queued=1.
    store.sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?").run(foundCached);
    const rescoreUpgraded = await run("rescore_saved_jobs", { scope: "found" });
    expect(rescoreUpgraded).toEqual({ queued: 1, status });
    expect(store.getJobForFit(foundCached)?.fitForceRescore).toBe(true);
  });
});
