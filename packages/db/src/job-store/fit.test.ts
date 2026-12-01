import type { FoundJob } from "@nestor/contracts";
import { afterEach, expect, test } from "vitest";
import { openJobStore } from "./job-store";

const store = openJobStore(":memory:");
afterEach(() => {
  store.db.exec("DELETE FROM jobs; DELETE FROM fit_context;");
});

function job(n: number): FoundJob {
  return {
    title: `Role ${n}`,
    company: `Company ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${n}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Board",
    sourceJobId: String(n),
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description: `Full description for role ${n}.`,
  };
}

test("unscoredJobIds orders high-priority work strictly ahead of scorer-stale found rows, and orders scorer-stale found rows highest stored score first", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 8 }, (_, index) => job(index + 1)),
  });
  const [
    staleLow,
    staleMid,
    staleHigh,
    shortlisted,
    resumeStage,
    readyFound,
    brandNew,
    hiddenStale,
  ] = saved.added as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  store.syncFitContext("ctx-v17", "inputs:17");
  store.setFit([
    { id: staleLow, score: 62, summary: "Old low", reasons: [], gaps: [] },
    { id: staleMid, score: 78, summary: "Old mid", reasons: [], gaps: [] },
    { id: staleHigh, score: 94, summary: "Old high", reasons: [], gaps: [] },
    { id: shortlisted, score: 50, summary: "Short", reasons: [], gaps: [] },
    { id: resumeStage, score: 55, summary: "Resume", reasons: [], gaps: [] },
    { id: readyFound, score: 45, summary: "Ready", reasons: [], gaps: [] },
    { id: hiddenStale, score: 99, summary: "Hidden", reasons: [], gaps: [] },
  ]);
  store.setStage([shortlisted], "shortlisted");
  store.setStage([resumeStage], "resume");
  store.moveJobs({ selection: { ids: [hiddenStale] }, to: "hidden" });

  // Scorer version bump puts shortlisted/resume in fit_stale=1 and found/hidden in fit_stale=3.
  expect(store.syncFitContext("ctx-v18", "inputs:18")).toBe(true);
  // Explicitly promote readyFound as a high-priority fit_stale=1 row.
  expect(store.requestDeferredFits([readyFound])).toEqual([readyFound]);

  const ordered = store.unscoredJobIds(20);
  // Tier 1 (high-priority READY_FOR_FIT): shortlisted/resume first, then fit_stale=1 / unscored.
  expect(ordered.slice(0, 4)).toEqual([
    resumeStage,
    shortlisted,
    readyFound,
    brandNew,
  ]);
  // Tier 2 (background scorer-stale found rows): strictly behind Tier 1, highest stored score first.
  expect(ordered.slice(4)).toEqual([staleHigh, staleMid, staleLow]);
  // Hidden scorer-stale rows remain deferred until viewed.
  expect(ordered).not.toContain(hiddenStale);
  expect(store.getJobForFit(staleHigh)?.id).toBe(staleHigh);
  expect(store.getJobForFit(hiddenStale)).toBeNull();
  expect(store.fitCounts()).toEqual({ checking: 5, rechecking: 4 });

  // Viewing the hidden row promotes it to fit_stale=1.
  expect(store.requestDeferredFits([hiddenStale])).toEqual([hiddenStale]);
  expect(store.getJobForFit(hiddenStale)?.id).toBe(hiddenStale);
});

test("saved-answer-only context changes stay view-deferred (fit_stale=4) without triggering background bulk refresh", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2)],
  });
  const [first, second] = saved.added as [number, number];
  store.syncFitContext("ctx-answers-1", "inputs:18");
  store.setFit([
    { id: first, score: 85, summary: "First", reasons: [], gaps: [] },
    { id: second, score: 75, summary: "Second", reasons: [], gaps: [] },
  ]);

  // Same scoringFingerprint, different full fingerprint -> saved-answer-only change.
  expect(store.syncFitContext("ctx-answers-2", "inputs:18")).toBe(true);
  expect(store.unscoredJobIds(10)).toEqual([]);
  expect(store.getJobForFit(first)).toBeNull();
  expect(store.getJob(first)?.fitStale).toBe(true);
  // Found list rows stay on their real fit label instead of showing "Earlier score".
  expect(store.listJobs({ stage: "found" }).rows.map((r) => r.fitStale)).toEqual(
    [false, false],
  );

  expect(store.requestDeferredFits([first])).toEqual([first]);
  expect(store.unscoredJobIds(10)).toEqual([first]);
  expect(store.getJobForFit(first)?.id).toBe(first);
  // Once promoted to fit_stale=1 (or after a core profile/goal change), list rows show fitStale=true.
  expect(
    store
      .listJobs({ stage: "found" })
      .rows.find((row) => row.id === first)?.fitStale,
  ).toBe(true);
  expect(
    store
      .listJobs({ stage: "found" })
      .rows.find((row) => row.id === second)?.fitStale,
  ).toBe(false);
});
