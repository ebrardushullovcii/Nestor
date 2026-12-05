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

test("scorer-version bump queues only shortlisted/resume (fit_stale=1) and leaves found/hidden cached (fit_stale=0)", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 8 }, (_, index) => job(index + 1)),
  });
  const [
    foundLow,
    foundMid,
    foundHigh,
    shortlisted,
    resumeStage,
    listingEdited,
    brandNew,
    hiddenCached,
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

  store.syncFitContext("ctx-v19", "inputs:19");
  store.setFit([
    { id: foundLow, score: 62, summary: "Old low", reasons: [], gaps: [] },
    { id: foundMid, score: 78, summary: "Old mid", reasons: [], gaps: [] },
    { id: foundHigh, score: 94, summary: "Old high", reasons: [], gaps: [] },
    { id: shortlisted, score: 50, summary: "Short", reasons: [], gaps: [] },
    { id: resumeStage, score: 55, summary: "Resume", reasons: [], gaps: [] },
    { id: listingEdited, score: 45, summary: "Edited", reasons: [], gaps: [] },
    { id: hiddenCached, score: 99, summary: "Hidden", reasons: [], gaps: [] },
  ]);
  store.setStage([shortlisted], "shortlisted");
  store.setStage([resumeStage], "resume");
  store.moveJobs({ selection: { ids: [hiddenCached] }, to: "hidden" });
  // Simulate a listing edit trigger putting one found row into fit_stale=1.
  store
    .sql("UPDATE job_details SET description=? WHERE job_id=?")
    .run("Updated listing requirements.", listingEdited);
  expect(
    store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(listingEdited),
  ).toEqual({ fit_stale: 1 });

  // Scorer version bump (:19 -> :20) queues shortlisted/resume (fit_stale=1),
  // preserves existing fit_stale=1 (listing edit) and unscored (-1), and leaves
  // found/hidden cached at fit_stale=0 with scores and summaries intact.
  expect(store.syncFitContext("ctx-v20", "inputs:20")).toBe(true);

  const staleOf = (id: number) =>
    (store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
      fit_stale: number;
    }).fit_stale;
  expect(staleOf(shortlisted)).toBe(1);
  expect(staleOf(resumeStage)).toBe(1);
  expect(staleOf(listingEdited)).toBe(1);
  expect(staleOf(foundLow)).toBe(0);
  expect(staleOf(foundMid)).toBe(0);
  expect(staleOf(foundHigh)).toBe(0);
  expect(staleOf(hiddenCached)).toBe(0);

  // Cached scores, summaries, and fit_json remain completely intact and non-stale.
  expect(store.getJob(foundHigh)).toMatchObject({
    fitScore: 94,
    fitSummary: "Old high",
    fitStale: false,
    fit: { score: 94, summary: "Old high" },
  });
  expect(store.getJob(hiddenCached)).toMatchObject({
    fitScore: 99,
    fitSummary: "Hidden",
    fitStale: false,
  });

  // Viewing/scrolling cached found/hidden rows after a scorer bump costs $0.
  expect(
    store.requestDeferredFits([foundHigh, foundMid, hiddenCached]),
  ).toEqual([]);

  const ordered = store.unscoredJobIds(20);
  expect(ordered).toEqual([resumeStage, shortlisted, listingEdited, brandNew]);
  expect(store.unscoredJobIds(20, { includeBackground: true })).toEqual(
    ordered,
  );
  expect(store.getJobForFit(foundHigh)).toBeNull();
  expect(store.getJobForFit(hiddenCached)).toBeNull();
  expect(store.getJobForFit(shortlisted)?.id).toBe(shortlisted);
  expect(store.getJobForFit(listingEdited)?.id).toBe(listingEdited);
  // fitCounts counts only found rows that are genuinely unscored or fit_stale=1/2.
  expect(store.fitCounts()).toEqual({ checking: 2, rechecking: 1 });
  // List rows for cached found jobs show no "Earlier score" badge noise.
  expect(
    store
      .listJobs({ stage: "found" })
      .rows.find((row) => row.id === foundHigh)?.fitStale,
  ).toBe(false);
});

test("profile/goals edits auto-rescore shortlisted/resume (fit_stale=1), view-defer found/hidden (fit_stale=4), and preserve queued listing edits & unscored rows", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 7 }, (_, index) => job(index + 1)),
  });
  const [
    foundOne,
    foundTwo,
    shortlisted,
    resumeStage,
    hiddenOpen,
    hiddenClosed,
    brandNew,
  ] = saved.added as [number, number, number, number, number, number, number];

  store.syncFitContext("ctx-profile-1", "profileA:20");
  store.setFit([
    { id: foundOne, score: 88, summary: "Match 1", reasons: [], gaps: [] },
    { id: foundTwo, score: 74, summary: "Match 2", reasons: [], gaps: [] },
    { id: shortlisted, score: 82, summary: "Short", reasons: [], gaps: [] },
    { id: resumeStage, score: 91, summary: "Resume", reasons: [], gaps: [] },
    { id: hiddenOpen, score: 65, summary: "Hidden", reasons: [], gaps: [] },
    { id: hiddenClosed, score: 70, summary: "Closed", reasons: [], gaps: [] },
  ]);
  store.setStage([shortlisted], "shortlisted");
  store.setStage([resumeStage], "resume");
  store.moveJobs({ selection: { ids: [hiddenOpen] }, to: "hidden" });
  store.closeFoundUrls([store.getJob(hiddenClosed)!.url]);
  // Simulate a listing edit on foundTwo so it is already durably queued (fit_stale=1).
  store
    .sql("UPDATE jobs SET title=? WHERE id=?")
    .run("Updated Role 2", foundTwo);

  // Profile / Search Goals change (different scoring inputs).
  expect(store.syncFitContext("ctx-profile-2", "profileB:20")).toBe(true);

  const staleOf = (id: number) =>
    (store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
      fit_stale: number;
    }).fit_stale;
  expect(staleOf(shortlisted)).toBe(1);
  expect(staleOf(resumeStage)).toBe(1);
  expect(staleOf(foundOne)).toBe(4);
  expect(staleOf(foundTwo)).toBe(1); // listing-edit fit_stale=1 preserved!
  expect(staleOf(hiddenOpen)).toBe(4);
  expect(staleOf(hiddenClosed)).toBe(0); // closed listing untouched

  // Only shortlisted/resume + listing-edited + genuinely unscored are queued.
  expect(store.unscoredJobIds(20)).toEqual([
    resumeStage,
    shortlisted,
    foundTwo,
    brandNew,
  ]);
  expect(store.getJobForFit(foundOne)).toBeNull();
  expect(store.getJobForFit(hiddenOpen)).toBeNull();
  // fitCounts does NOT inflate checking/rechecking with view-deferred rows (fit_stale=4).
  expect(store.fitCounts()).toEqual({ checking: 2, rechecking: 1 });
  // List view shows real fit label for view-deferred foundOne (no "Earlier score" noise).
  const listRows = store.listJobs({ stage: "found" }).rows;
  expect(listRows.find((r) => r.id === foundOne)?.fitStale).toBe(false);
  expect(listRows.find((r) => r.id === foundTwo)?.fitStale).toBe(true);

  // Requesting viewport IDs promotes ONLY those requested view-deferred IDs.
  expect(store.requestDeferredFits([foundOne, hiddenClosed])).toEqual([
    foundOne,
  ]);
  expect(staleOf(foundOne)).toBe(1);
  expect(staleOf(hiddenOpen)).toBe(4);
  expect(store.unscoredJobIds(20)).toContain(foundOne);
  expect(store.unscoredJobIds(20)).not.toContain(hiddenOpen);
});

test("already-applied rows and legacy fit_stale=3 rows are excluded from unscoredJobIds, getJobForFit, and fitCounts", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2), job(3)],
  });
  const [appliedJob, legacyStale3, queuedFound] = saved.added as [
    number,
    number,
    number,
  ];
  store.setFit([
    { id: appliedJob, score: 85, summary: "Applied", reasons: [], gaps: [] },
    { id: legacyStale3, score: 80, summary: "Legacy", reasons: [], gaps: [] },
    { id: queuedFound, score: 75, summary: "Queued", reasons: [], gaps: [] },
  ]);
  store.setStage([appliedJob], "applied");
  store.sql("UPDATE jobs SET fit_stale=1 WHERE id=?").run(appliedJob);
  store.sql("UPDATE jobs SET fit_stale=3 WHERE id=?").run(legacyStale3);
  store.sql("UPDATE jobs SET fit_stale=1 WHERE id=?").run(queuedFound);

  expect(store.unscoredJobIds(10)).toEqual([queuedFound]);
  expect(store.unscoredJobIds(10, { includeBackground: true })).toEqual([
    queuedFound,
  ]);
  expect(store.getJobForFit(appliedJob)).toBeNull();
  expect(store.getJobForFit(legacyStale3)).toBeNull();
  expect(store.getJobForFit(queuedFound)?.id).toBe(queuedFound);
  expect(store.getJob(appliedJob)?.fitStale).toBe(false);
  expect(store.getJob(legacyStale3)?.fitStale).toBe(false);
  expect(store.requestDeferredFits([appliedJob, legacyStale3])).toEqual([]);
  expect(store.fitCounts()).toEqual({ checking: 1, rechecking: 1 });
});

test("saved-answer-only context changes stay view-deferred (fit_stale=4) without triggering background bulk refresh", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2)],
  });
  const [first, second] = saved.added as [number, number];
  store.syncFitContext("ctx-answers-1", "inputs:20");
  store.setFit([
    { id: first, score: 85, summary: "First", reasons: [], gaps: [] },
    { id: second, score: 75, summary: "Second", reasons: [], gaps: [] },
  ]);

  // Same scoringFingerprint, different full fingerprint -> saved-answer-only change.
  expect(store.syncFitContext("ctx-answers-2", "inputs:20")).toBe(true);
  expect(store.unscoredJobIds(10)).toEqual([]);
  expect(store.getJobForFit(first)).toBeNull();
  expect(store.getJob(first)?.fitStale).toBe(true);
  // Found list rows stay on their real fit label instead of showing "Earlier score".
  expect(store.listJobs({ stage: "found" }).rows.map((r) => r.fitStale)).toEqual(
    [false, false],
  );
  expect(store.fitCounts()).toEqual({ checking: 0, rechecking: 0 });

  expect(store.requestDeferredFits([first])).toEqual([first]);
  expect(store.unscoredJobIds(10)).toEqual([first]);
  expect(store.getJobForFit(first)?.id).toBe(first);
  // Once promoted to fit_stale=1, list rows show fitStale=true.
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
