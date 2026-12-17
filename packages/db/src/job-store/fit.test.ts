import type { FoundJob } from "@nestor/contracts";
import { afterEach, expect, test } from "vitest";
import { createApplicationStore } from "./applications";
import { invalidateEmployerFits } from "./confirmed-submission-details";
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

test("a locked employer location refresh waits for return to Found, then clears on scoring", () => {
  const [id] = store.saveFoundJobs({ searchId: null, jobs: [job(1)] })
    .added as [number];
  const fit = { id, score: 18, summary: "Fit", reasons: [], gaps: [] };
  store.setFit([fit]);
  const move = store.moveJobs({ selection: { ids: [id] }, to: "shortlisted" });
  const evidence = {
    pageUrl: "https://employer.example.test/job",
    quote: "Remote, Canada",
  };
  store.recordEmployerPageLocation(id, evidence);
  expect(store.unscoredJobIds(10)).toEqual([]);
  expect(store.getJob(id)?.fitStale).toBe(false);
  store.undoMove(move.moveId!);
  expect(store.getJobForFit(id)?.facts.employerPageLocation).toEqual(evidence);
  store.setFit([{ ...fit, score: 83 }]);
  store.setStage([id], "shortlisted");
  store.recordEmployerPageLocation(id, evidence);
  store.moveJobs({ selection: { ids: [id] }, to: "found" });
  expect(store.unscoredJobIds(10)).toEqual([]);
});

test.each(["stage", "application", "removal"])(
  "an employer location change becomes due only when the last lock clears (%s)",
  (last) => {
    const [id] = store.saveFoundJobs({ searchId: null, jobs: [job(1)] })
      .added as [number];
    store.setFit([{ id, score: 96, summary: "Fit", reasons: [], gaps: [] }]);
    store.setStage([id], "shortlisted");
    // Returning to Found stops ordinary running work. A submission in
    // progress keeps the application lock until its outcome is recorded.
    store
      .sql(
        `INSERT INTO applications (job_id,mode,state,queued_at,updated_at)
         VALUES (?, 'autonomous_submit', 'submitting', 1, 1)`,
      )
      .run(id);
    store.recordEmployerPageLocation(id, {
      pageUrl: "https://employer.example.test/job",
      quote: "Remote, Canada",
    });
    const releaseApplication = () =>
      store
        .sql(
          last === "removal"
            ? "DELETE FROM applications WHERE job_id = ?"
            : "UPDATE applications SET state = 'stopped' WHERE job_id = ?",
        )
        .run(id);
    if (last === "stage") releaseApplication();
    else store.setStage([id], "found");
    expect(store.getJob(id)?.fitStale).toBe(false);
    expect(store.unscoredJobIds(10)).toEqual([]);
    if (last === "stage") store.setStage([id], "found");
    else releaseApplication();
    expect(store.unscoredJobIds(10)).toEqual([id]);
  },
);

test("scorer-version bump leaves shortlisted/resume locked and found/hidden cached (fit_stale=0), preserving existing listing-edit and unscored found rows", () => {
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

  // Scorer version bump (:19 -> :20) locks shortlisted/resume at fit_stale=0,
  // preserves existing fit_stale=1 (listing edit) and unscored (-1) found rows,
  // and leaves found/hidden cached at fit_stale=0 with scores and summaries intact.
  expect(store.syncFitContext("ctx-v20", "inputs:20")).toBe(true);

  const staleOf = (id: number) =>
    (
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
        fit_stale: number;
      }
    ).fit_stale;
  expect(staleOf(shortlisted)).toBe(0);
  expect(staleOf(resumeStage)).toBe(0);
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
  expect(ordered).toEqual([listingEdited, brandNew]);
  expect(store.getJobForFit(foundHigh)).toBeNull();
  expect(store.getJobForFit(hiddenCached)).toBeNull();
  expect(store.getJobForFit(shortlisted)).toBeNull();
  expect(store.getJobForFit(resumeStage)).toBeNull();
  expect(store.getJobForFit(listingEdited)?.id).toBe(listingEdited);
  // fitCounts counts only found rows that are genuinely unscored or fit_stale=1/2.
  expect(store.fitCounts()).toEqual({ checking: 2, rechecking: 1 });
  // List rows for cached found jobs show no "Earlier score" badge noise.
  expect(
    store.listJobs({ stage: "found" }).rows.find((row) => row.id === foundHigh)
      ?.fitStale,
  ).toBe(false);
});

test("syncFitContext accepts an array of legacyContext entries so scorer-version upgrades with added profile fields keep found/hidden cached while same-version edits still defer found/hidden and lock shortlisted", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: [job(1), job(2), job(3)],
  });
  const [foundJob, shortlistedJob, hiddenJob] = saved.added as [
    number,
    number,
    number,
  ];
  store.syncFitContext("ctx-v21-no-tz", "inputsNoTz:21");
  store.setFit([
    { id: foundJob, score: 78, summary: "Found", reasons: [], gaps: [] },
    { id: shortlistedJob, score: 82, summary: "Short", reasons: [], gaps: [] },
    { id: hiddenJob, score: 55, summary: "Hidden", reasons: [], gaps: [] },
  ]);
  store.setStage([shortlistedJob], "shortlisted");
  store.moveJobs({ selection: { ids: [hiddenJob] }, to: "hidden" });

  // Upgrading from v21 (without timeZone) to v22 (with timeZone) matches the
  // v21 legacyContext entry -> scorer bump (found/hidden/shortlisted stay fit_stale=0).
  expect(
    store.syncFitContext("ctx-v22-with-tz", "inputsWithTz:22", [
      {
        fingerprint: "ctx-v14-with-tz",
        scoringFingerprint: "legacy14-with-tz",
      },
      { fingerprint: "ctx-v21-no-tz", scoringFingerprint: "inputsNoTz:21" },
    ]),
  ).toBe(true);

  const staleOf = (id: number) =>
    (
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
        fit_stale: number;
      }
    ).fit_stale;
  expect(staleOf(foundJob)).toBe(0);
  expect(staleOf(hiddenJob)).toBe(0);
  expect(staleOf(shortlistedJob)).toBe(0);

  // Editing timeZone from omitted -> set on v22 itself does NOT match :21
  // legacyContext, so found/hidden are properly view-deferred (fit_stale=4)
  // while shortlisted stays locked at fit_stale=0.
  store.syncFitContext("ctx-v22-no-tz", "inputsNoTz:22");
  store
    .sql("UPDATE jobs SET fit_stale=0 WHERE id IN (?, ?)")
    .run(foundJob, hiddenJob);
  expect(
    store.syncFitContext("ctx-v22-with-tz", "inputsWithTz:22", [
      {
        fingerprint: "ctx-v14-with-tz",
        scoringFingerprint: "legacy14-with-tz",
      },
      { fingerprint: "ctx-v21-no-tz", scoringFingerprint: "inputsNoTz:21" },
    ]),
  ).toBe(true);
  expect(staleOf(foundJob)).toBe(4);
  expect(staleOf(hiddenJob)).toBe(4);
  expect(staleOf(shortlistedJob)).toBe(0);
});

test("profile/goals edits keep shortlisted/resume locked (fit_stale=0), view-defer found/hidden (fit_stale=4), and preserve queued listing edits & unscored rows", () => {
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
    (
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
        fit_stale: number;
      }
    ).fit_stale;
  expect(staleOf(shortlisted)).toBe(0);
  expect(staleOf(resumeStage)).toBe(0);
  expect(staleOf(foundOne)).toBe(4);
  expect(staleOf(foundTwo)).toBe(1); // listing-edit fit_stale=1 preserved!
  expect(staleOf(hiddenOpen)).toBe(4);
  expect(staleOf(hiddenClosed)).toBe(0); // closed listing untouched

  // Only listing-edited + genuinely unscored found rows are queued.
  expect(store.unscoredJobIds(20)).toEqual([foundTwo, brandNew]);
  expect(store.getJobForFit(shortlisted)).toBeNull();
  expect(store.getJobForFit(resumeStage)).toBeNull();
  expect(store.getJobForFit(foundOne)).toBeNull();
  expect(store.getJobForFit(hiddenOpen)).toBeNull();
  // fitCounts does NOT inflate checking/rechecking with view-deferred rows (fit_stale=4).
  expect(store.fitCounts()).toEqual({ checking: 2, rechecking: 1 });
  // List view shows real fit label for view-deferred foundOne (no "Earlier score" noise).
  const listRows = store.listJobs({ stage: "found" }).rows;
  expect(listRows.find((r) => r.id === foundOne)?.fitStale).toBe(false);
  expect(listRows.find((r) => r.id === foundTwo)?.fitStale).toBe(true);

  // Requesting viewport IDs promotes ONLY eligible found/hidden view-deferred IDs (never shortlisted/resume).
  expect(
    store.requestDeferredFits([foundOne, shortlisted, resumeStage, hiddenClosed]),
  ).toEqual([foundOne]);
  expect(staleOf(foundOne)).toBe(1);
  expect(staleOf(shortlisted)).toBe(0);
  expect(staleOf(resumeStage)).toBe(0);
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
  expect(
    store.listJobs({ stage: "found" }).rows.map((r) => r.fitStale),
  ).toEqual([false, false]);
  expect(store.fitCounts()).toEqual({ checking: 0, rechecking: 0 });

  expect(store.requestDeferredFits([first])).toEqual([first]);
  expect(store.unscoredJobIds(10)).toEqual([first]);
  expect(store.getJobForFit(first)?.id).toBe(first);
  // Once promoted to fit_stale=1, list rows show fitStale=true.
  expect(
    store.listJobs({ stage: "found" }).rows.find((row) => row.id === first)
      ?.fitStale,
  ).toBe(true);
  expect(
    store.listJobs({ stage: "found" }).rows.find((row) => row.id === second)
      ?.fitStale,
  ).toBe(false);
});

test("previewSavedJobsRescore and queueSavedJobsRescore respect scope, preserve cached rankings, and exclude applied/closed/shortlisted/resume/unscored-person-hidden rows", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 10 }, (_, index) => ({
      ...job(index + 1),
      description: `Detailed listing description ${index + 1}. `.repeat(30),
    })),
  });
  const [
    foundCached,
    foundDeferred,
    foundAlreadyQueued,
    foundUnscored,
    hiddenCached,
    hiddenDeferred,
    hiddenClosed,
    hiddenUnscoredPerson,
    shortlistedJob,
    appliedJob,
  ] = saved.added as [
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
  const ageHidden = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...job(11),
        hiddenReason:
          "Posted more than 30 days ago; this search kept newer listings. You can show it again.",
        hideOwner: "age_retention",
      },
    ],
  }).hidden[0]!;

  store.syncFitContext("ctx-rescore-1", "profileA:20");
  store.setFit([
    {
      id: foundCached,
      score: 91,
      summary: "Strong match",
      short: "Strong match",
      reasons: [],
      gaps: [],
    },
    {
      id: foundDeferred,
      score: 84,
      summary: "Good match",
      short: "Good match",
      reasons: [],
      gaps: [],
    },
    {
      id: foundAlreadyQueued,
      score: 77,
      summary: "Queued match",
      short: "Queued match",
      reasons: [],
      gaps: [],
    },
    {
      id: hiddenCached,
      score: 68,
      summary: "Hidden cached",
      short: "Hidden cached",
      reasons: [],
      gaps: [],
    },
    {
      id: hiddenDeferred,
      score: 62,
      summary: "Hidden deferred",
      short: "Hidden deferred",
      reasons: [],
      gaps: [],
    },
    {
      id: hiddenClosed,
      score: 80,
      summary: "Closed listing",
      short: "Closed listing",
      reasons: [],
      gaps: [],
    },
    {
      id: shortlistedJob,
      score: 95,
      summary: "Shortlisted",
      short: "Shortlisted",
      reasons: [],
      gaps: [],
    },
    {
      id: appliedJob,
      score: 88,
      summary: "Applied",
      short: "Applied",
      reasons: [],
      gaps: [],
    },
  ]);

  store.moveJobs({
    selection: { ids: [hiddenCached, hiddenDeferred, hiddenUnscoredPerson] },
    to: "hidden",
  });
  store.closeFoundUrls([store.getJob(hiddenClosed)!.url]);
  store.setStage([shortlistedJob], "shortlisted");
  store.setStage([appliedJob], "applied");
  store
    .sql("UPDATE jobs SET fit_stale=4 WHERE id IN (?, ?)")
    .run(foundDeferred, hiddenDeferred);
  store.sql("UPDATE jobs SET fit_stale=1 WHERE id=?").run(foundAlreadyQueued);

  const foundPreview = store.previewSavedJobsRescore("found");
  expect(foundPreview).toMatchObject({
    scope: "found",
    rowCount: 4,
    foundCount: 4,
    hiddenCount: 0,
    cachedCount: 1,
    deferredCount: 1,
    alreadyQueuedCount: 2,
    estimatedBatches: 1,
    estimatedCachedInputTokens: 0,
    estimatedOutputTokens: 4_000,
    modelLabel: "deepseek-v4.1-flash",
  });
  expect(foundPreview.estimatedInputTokens).toBeGreaterThan(2_400);
  expect(foundPreview.estimatedListCostUsd).toBeGreaterThan(0);
  expect(foundPreview.estimatedAllowanceUsd).toBeGreaterThan(0);
  expect(foundPreview.estimatedAllowanceUsd).toBeLessThan(
    foundPreview.estimatedListCostUsd,
  );

  const allPreview = store.previewSavedJobsRescore("found_and_hidden");
  expect(allPreview).toMatchObject({
    scope: "found_and_hidden",
    rowCount: 7,
    foundCount: 4,
    hiddenCount: 3, // hiddenCached + hiddenDeferred + ageHidden (excludes hiddenClosed & hiddenUnscoredPerson)
    cachedCount: 2,
    deferredCount: 2,
    alreadyQueuedCount: 3,
    estimatedBatches: 1,
    estimatedOutputTokens: 7_000,
  });

  const changes: Array<{ cause: string; stages: string[] }> = [];
  const off = store.onChange((change) =>
    changes.push({ cause: change.cause, stages: change.stages }),
  );
  try {
    // Queue only "found" scope first: hidden stays cached/deferred.
    const queuedFound = store.queueSavedJobsRescore("found");
    expect(queuedFound).toEqual({ queued: 2, alreadyQueued: 2 });
    expect(changes).toEqual([{ cause: "fit", stages: ["found"] }]);

    const staleOf = (id: number) =>
      (
        store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
          fit_stale: number;
        }
      ).fit_stale;
    expect(staleOf(foundCached)).toBe(5);
    expect(staleOf(foundDeferred)).toBe(5);
    expect(staleOf(foundAlreadyQueued)).toBe(5);
    expect(staleOf(hiddenCached)).toBe(0);
    expect(staleOf(hiddenDeferred)).toBe(4);
    expect(staleOf(hiddenClosed)).toBe(0);
    expect(staleOf(shortlistedJob)).toBe(0);
    expect(staleOf(appliedJob)).toBe(0);

    // Cached rankings remain intact (never wiped to -1) and fitForceRescore is exposed.
    expect(store.getJob(foundCached)).toMatchObject({
      fitScore: 91,
      fitSummary: "Strong match",
      fitShort: "Strong match",
      fitStale: true,
      fitForceRescore: true,
    });
    expect(store.getJobForFit(foundCached)?.fitForceRescore).toBe(true);
    expect(store.backgroundFitJobIds(20)).toEqual(
      expect.arrayContaining([foundCached, foundDeferred, foundAlreadyQueued]),
    );
    expect(store.backgroundFitJobIds(20)).not.toContain(hiddenDeferred);
    expect(store.getJob(foundDeferred)).toMatchObject({
      fitScore: 84,
      fitSummary: "Good match",
      fitShort: "Good match",
      fitStale: true,
      fitForceRescore: true,
    });

    // Discloses baseline rate assumptions when configured scorer differs from OpenCode Go Flash.
    const altModelPreview = store.previewSavedJobsRescore("found", {
      model: "claude-sonnet-5-5",
      provider: "https://api.anthropic.com",
    });
    expect(altModelPreview.modelLabel).toBe("claude-sonnet-5-5");
    expect(altModelPreview.usesBaselinePricing).toBe(true);
    expect(altModelPreview.pricingAssumption).toContain("claude-sonnet-5-5");
    // OpenCode Zen (non-Go) and unrelated hosts with "/opencode" must NOT get the Go label.
    const zenPreview = store.previewSavedJobsRescore("found", {
      model: "deepseek-v4.1-flash",
      provider: "https://opencode.ai/zen/v1",
    });
    expect(zenPreview.usesBaselinePricing).toBe(true);
    const proxyPreview = store.previewSavedJobsRescore("found", {
      model: "deepseek-v4.1-flash",
      provider: "https://proxy.example.com/opencode/zen/go/v1",
    });
    expect(proxyPreview.usesBaselinePricing).toBe(true);
    const goPreview = store.previewSavedJobsRescore("found", {
      model: "deepseek-v4.1-flash",
      provider: "https://opencode.ai/zen/go/v1",
    });
    expect(goPreview.usesBaselinePricing).toBe(false);
    expect(goPreview.pricingAssumption).toContain("OpenCode Go");
    const emberFreePreview = store.previewSavedJobsRescore("found", {
      model: "muse-ember-1.1-free",
      provider: "https://opencode.ai/zen/go/v1",
    });
    expect(emberFreePreview.usesBaselinePricing).toBe(false);
    expect(emberFreePreview.estimatedListCostUsd).toBe(0);
    expect(emberFreePreview.estimatedAllowanceUsd).toBe(0);
    expect(emberFreePreview.pricingAssumption).toContain("Muse Ember 1.1 Free");
    // Unknown / omitted / blank scorer route must disclose baseline pricing.
    expect(foundPreview.usesBaselinePricing).toBe(true);
    expect(
      store.previewSavedJobsRescore("found", { model: "", provider: "" })
        .usesBaselinePricing,
    ).toBe(true);
    expect(
      store.previewSavedJobsRescore("found", {
        model: "deepseek-v4.1-flash",
        provider: "",
      }).usesBaselinePricing,
    ).toBe(true);

    // Re-running queueSavedJobsRescore("found") when everything is already pending returns queued: 0, alreadyQueued: 4, and emits no redundant change.
    expect(store.queueSavedJobsRescore("found")).toEqual({
      queued: 0,
      alreadyQueued: 4,
    });
    expect(changes).toHaveLength(1);

    // Now queue "found_and_hidden": queues hiddenCached & hiddenDeferred without touching closed/applied/shortlisted/unscored-person-hidden.
    const queuedAll = store.queueSavedJobsRescore("found_and_hidden");
    expect(queuedAll).toEqual({ queued: 2, alreadyQueued: 5 });
    expect(changes[1]).toEqual({ cause: "fit", stages: ["hidden"] });
    expect(staleOf(hiddenCached)).toBe(5);
    expect(staleOf(hiddenDeferred)).toBe(5);
    expect(staleOf(hiddenClosed)).toBe(0);
    expect(staleOf(hiddenUnscoredPerson)).toBe(0);
    expect(staleOf(shortlistedJob)).toBe(0);
    expect(staleOf(appliedJob)).toBe(0);

    const pendingIds = store.unscoredJobIds(20);
    expect(pendingIds).toEqual(
      expect.arrayContaining([
        foundCached,
        foundDeferred,
        foundAlreadyQueued,
        foundUnscored,
        hiddenCached,
        hiddenDeferred,
        ageHidden,
      ]),
    );
    expect(pendingIds).not.toContain(hiddenClosed);
    expect(pendingIds).not.toContain(hiddenUnscoredPerson);
    expect(pendingIds).not.toContain(shortlistedJob);
    expect(pendingIds).not.toContain(appliedJob);
  } finally {
    off();
  }
});

test("previewSavedJobsRescore returns zeroed preview on empty store and realistic OpenCode Go allowance on 8,033 found jobs", () => {
  expect(store.previewSavedJobsRescore("found")).toMatchObject({
    scope: "found",
    rowCount: 0,
    foundCount: 0,
    hiddenCount: 0,
    cachedCount: 0,
    deferredCount: 0,
    alreadyQueuedCount: 0,
    estimatedBatches: 0,
    estimatedInputTokens: 0,
    estimatedCachedInputTokens: 0,
    estimatedOutputTokens: 0,
    estimatedListCostUsd: 0,
    estimatedAllowanceUsd: 0,
    modelLabel: "deepseek-v4.1-flash",
    usesBaselinePricing: true,
  });

  // Seed 8,033 realistic found jobs directly in one transaction to verify scale, batching, warm-prefix caching, and OpenCode Go allowance math.
  const description = "Build distributed TypeScript services and APIs. ".repeat(
    32,
  ); // ~1,472 chars
  const now = Date.now();
  store.transaction(() => {
    const insertJob = store.sql(
      `INSERT INTO jobs (stage, stage_at, title, company, location, work_modes, fit_score, fit_stale, posted_at, found_at, seen_at, source_label, url)
       VALUES ('found', ?, 'Senior Software Engineer', 'Acme Corp', 'Remote', 1, 78, 0, 0, ?, ?, 'Board', ?)`,
    );
    const insertDetails = store.sql(
      `INSERT INTO job_details (job_id, description, facts_json) VALUES (?, ?, '{}')`,
    );
    for (let i = 1; i <= 8_033; i++) {
      const id = Number(
        insertJob.run(now, now, now, `https://board.example.test/bulk/${i}`)
          .lastInsertRowid,
      );
      insertDetails.run(id, description);
    }
  });

  const preview = store.previewSavedJobsRescore("found");
  expect(preview.rowCount).toBe(8_033);
  expect(preview.foundCount).toBe(8_033);
  expect(preview.cachedCount).toBe(8_033);
  expect(preview.estimatedBatches).toBeGreaterThanOrEqual(168);
  expect(preview.estimatedCachedInputTokens).toBeGreaterThan(0);
  expect(preview.estimatedInputTokens).toBeGreaterThan(
    preview.estimatedCachedInputTokens,
  );
  expect(preview.estimatedOutputTokens).toBe(8_033_000);
  // Lands in the realistic ~$4–$6 list / ~$2.5–$3.5 OpenCode Go allowance range.
  expect(preview.estimatedListCostUsd).toBeGreaterThanOrEqual(4.0);
  expect(preview.estimatedListCostUsd).toBeLessThanOrEqual(6.0);
  expect(preview.estimatedAllowanceUsd).toBeGreaterThanOrEqual(2.5);
  expect(preview.estimatedAllowanceUsd).toBeLessThanOrEqual(3.6);
});

test("syncFitContext, listing triggers, and invalidateEmployerFits lock all shortlisted/resume/applied rows and all active/open application states while still deferring plain found rows", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 12 }, (_, index) => ({
      ...job(index + 1),
      company: "Acme Corp",
    })),
  });
  const [
    plainFound,
    shortlistedRow,
    resumeRow,
    appliedRow,
    queuedAppOnFound,
    runningAppOnFound,
    submittingAppOnFound,
    needsYouAppOnFound,
    readyAppOnFound,
    submittedAppOnFound,
    uncertainAppOnFound,
    archivedTrackerFound,
  ] = saved.added as [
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
    number,
    number,
  ];
  const now = Date.now();
  store.syncFitContext("ctx-v21", "inputsA:21");
  store.setFit(
    saved.added.map((id) => ({
      id,
      score: 72,
      summary: "Scored",
      reasons: [],
      gaps: [],
    })),
  );
  store.setStage([shortlistedRow], "shortlisted");
  store.setStage([resumeRow], "resume");
  store.setStage([appliedRow], "applied");

  const insertApp = store.sql(
    `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, submitted_at)
     VALUES (?, 'autonomous_submit', ?, ?, ?, ?)`,
  );
  insertApp.run(queuedAppOnFound, "queued", now, now, null);
  insertApp.run(runningAppOnFound, "running", now, now, null);
  insertApp.run(submittingAppOnFound, "submitting", now, now, null);
  insertApp.run(needsYouAppOnFound, "needs_you", now, now, null);
  insertApp.run(readyAppOnFound, "ready", now, now, null);
  insertApp.run(submittedAppOnFound, "submitted", now, now, now);
  insertApp.run(uncertainAppOnFound, "uncertain", now, now, null);

  store
    .sql(
      `INSERT INTO tracker (job_id, status, status_at, archived_at)
       VALUES (?, 'not_sent', ?, ?)`,
    )
    .run(archivedTrackerFound, now, now);

  const lockedIds = [
    shortlistedRow,
    resumeRow,
    appliedRow,
    queuedAppOnFound,
    runningAppOnFound,
    submittingAppOnFound,
    needsYouAppOnFound,
    readyAppOnFound,
    submittedAppOnFound,
    uncertainAppOnFound,
  ];
  const staleOf = (id: number) =>
    (
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
        fit_stale: number;
      }
    ).fit_stale;

  // 1. Scorer-version bump (:21 -> :22) marks zero rows stale.
  expect(store.syncFitContext("ctx-v22", "inputsA:22")).toBe(true);
  for (const id of saved.added) expect(staleOf(id)).toBe(0);
  expect(store.unscoredJobIds(20)).toEqual([]);

  // 2. Profile/Goals edit marks ONLY plainFound view-deferred (4); every locked row stays 0.
  expect(store.syncFitContext("ctx-v22-edit", "inputsB:22")).toBe(true);
  expect(staleOf(plainFound)).toBe(4);
  for (const id of lockedIds) expect(staleOf(id)).toBe(0);
  expect(staleOf(archivedTrackerFound)).toBe(0);

  // 3. Saved-answers-only edit likewise marks ONLY plainFound view-deferred (4).
  store.sql("UPDATE jobs SET fit_stale=0").run();
  expect(store.syncFitContext("ctx-v22-answers", "inputsB:22")).toBe(true);
  expect(staleOf(plainFound)).toBe(4);
  for (const id of lockedIds) expect(staleOf(id)).toBe(0);

  // 4. Employer-history invalidation marks ONLY plainFound view-deferred (4); never locked rows.
  store.sql("UPDATE jobs SET fit_stale=0").run();
  void createApplicationStore(store);
  invalidateEmployerFits(store, "Acme Corp");
  expect(staleOf(plainFound)).toBe(4);
  for (const id of lockedIds) expect(staleOf(id)).toBe(0);
  expect(store.unscoredJobIds(20)).toEqual([]);

  // 5. Listing edit triggers fire fit_stale=1 on plainFound, NEVER on locked rows.
  store.sql("UPDATE jobs SET fit_stale=0").run();
  for (const id of [plainFound, ...lockedIds]) {
    store
      .sql("UPDATE job_details SET description = ? WHERE job_id = ?")
      .run(`Edited description for ${id}`, id);
    store
      .sql("UPDATE jobs SET title = ? WHERE id = ?")
      .run(`Edited title ${id}`, id);
  }
  expect(staleOf(plainFound)).toBe(1);
  for (const id of lockedIds) {
    expect(staleOf(id)).toBe(0);
    expect(store.getJobForFit(id)).toBeNull();
  }
  expect(store.unscoredJobIds(20)).toEqual([plainFound]);

  // 6. Moving a shortlisted row back to `found` (without an active app) unlocks it again.
  store.setStage([shortlistedRow], "found");
  store.sql("UPDATE jobs SET fit_stale=0 WHERE id=?").run(shortlistedRow);
  expect(store.syncFitContext("ctx-v22-edit-2", "inputsC:22")).toBe(true);
  expect(staleOf(shortlistedRow)).toBe(4);
});

test("a Fit judgment that confirms the vacancy closed retires only an unlocked Found job", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3, 4, 5, 6, 7].map(job),
  }).added as [number, number, number, number, number, number, number];
  const [found, open, shortlisted, personHidden, queued, submitted, aged] =
    saved;
  store.setStage([shortlisted], "shortlisted");
  store.setStage([personHidden], "hidden");
  store
    .sql(
      `UPDATE jobs SET stage='hidden', hide_owner='age_retention', stage_note='Posted more than 30 days ago; this search kept newer listings. You can show it again.' WHERE id=?`,
    )
    .run(aged);
  const insertApplication = store.sql(
    `INSERT INTO applications (job_id,mode,state,queued_at,updated_at,submitted_at)
     VALUES (?, 'autonomous_submit', ?, 1, 1, ?)`,
  );
  insertApplication.run(queued, "queued", null);
  insertApplication.run(submitted, "submitted", 1);
  const changes: { cause: string; stages: readonly string[] }[] = [];
  const stop = store.onChange((change) => changes.push(change));
  const closedFit = (id: number) => ({
    id,
    score: 0,
    closed: true,
    summary:
      "React match, but the employer ATS returned 404 for this posting.",
    short: "React match; ATS gone",
    reasons: [],
    gaps: [],
  });
  store.setFit([
    closedFit(found),
    { ...closedFit(open), score: 72, closed: false },
    closedFit(shortlisted),
    closedFit(personHidden),
    closedFit(queued),
    closedFit(submitted),
    closedFit(aged),
  ]);
  stop();
  const row = (id: number) =>
    store
      .sql(
        "SELECT stage, hide_owner, closed_from_stage, stage_note, fit_score FROM jobs WHERE id = ?",
      )
      .get(id) as {
      stage: string;
      hide_owner: string | null;
      closed_from_stage: string | null;
      stage_note: string | null;
      fit_score: number;
    };
  expect(row(found)).toMatchObject({
    stage: "hidden",
    hide_owner: "closed_listing",
    closed_from_stage: "found",
    stage_note: "Closed: this vacancy is no longer accepting applications.",
    fit_score: 0,
  });
  expect(store.getJob(found)?.fit?.closed).toBe(true);
  expect(row(aged)).toMatchObject({
    stage: "hidden",
    hide_owner: "closed_listing",
    closed_from_stage: "found",
  });
  expect(row(open)).toMatchObject({ stage: "found", hide_owner: null });
  expect(store.getJob(open)?.fit?.closed).toBe(false);
  expect(row(shortlisted)).toMatchObject({
    stage: "shortlisted",
    hide_owner: null,
  });
  expect(row(personHidden)).toMatchObject({
    stage: "hidden",
    hide_owner: "person",
  });
  expect(row(queued).stage).toBe("found");
  expect(row(submitted).stage).toBe("found");
  // A retired job leaves the queue and is never scored again in the background.
  expect(store.unscoredJobIds(10)).not.toContain(found);
  expect(changes).toContainEqual(
    expect.objectContaining({ cause: "stage", stages: ["found", "hidden"] }),
  );
});

test("a Fit judgment with eligibility.assessment === 'blocked' auto-hides only unlocked Found/age_retention jobs and never touches protected stages", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(job),
  }).added as [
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
    number,
  ];
  const [
    foundBlocked,
    foundCompatible,
    foundReview,
    shortlisted,
    resumeStage,
    applied,
    personHidden,
    closedHidden,
    queued,
    submitted,
    aged,
  ] = saved;
  store.setStage([shortlisted], "shortlisted");
  store.setStage([resumeStage], "resume");
  store.setStage([applied], "applied");
  store.setStage([personHidden], "hidden");
  store
    .sql(
      `UPDATE jobs SET stage='hidden', hide_owner='closed_listing', closed_from_stage='found', stage_note='Closed: this vacancy is no longer accepting applications.' WHERE id=?`,
    )
    .run(closedHidden);
  store
    .sql(
      `UPDATE jobs SET stage='hidden', hide_owner='age_retention', stage_note='Posted more than 30 days ago; this search kept newer listings. You can show it again.' WHERE id=?`,
    )
    .run(aged);
  const insertApplication = store.sql(
    `INSERT INTO applications (job_id,mode,state,queued_at,updated_at,submitted_at)
     VALUES (?, 'autonomous_submit', ?, 1, 1, ?)`,
  );
  insertApplication.run(queued, "queued", null);
  insertApplication.run(submitted, "submitted", 1);

  expect(store.stageCounts()).toMatchObject({
    found: 5,
    hidden: 3,
    shortlisted: 1,
    resume: 1,
    applied: 1,
  });

  const changes: { cause: string; stages: readonly string[]; ids: number[] | null }[] = [];
  const stop = store.onChange((change) => changes.push(change));
  const blockedFit = (id: number, explanation = "Requires US work authorization without sponsorship.") => ({
    id,
    score: 12,
    summary: "Strong stack match, but restricted to US-authorized residents.",
    short: "US authorization required",
    reasons: ["React/TypeScript match"],
    gaps: ["US work authorization"],
    limit: { kind: "eligibility" as const, countries: ["US"] },
    eligibility: {
      assessment: "blocked" as const,
      explanation,
      quote: "Must be authorized to work in the United States without sponsorship.",
      kind: "country_remote",
      countries: ["US"],
    },
  });
  store.setFit([
    blockedFit(foundBlocked),
    {
      ...blockedFit(foundCompatible),
      score: 84,
      summary: "Strong match and EU-eligible.",
      eligibility: {
        assessment: "compatible",
        explanation: "Remote across Europe, matching your work authorization.",
        quote: "Remote (Europe)",
        kind: "broader_remote",
        countries: ["EU"],
      },
    },
    {
      ...blockedFit(foundReview),
      score: 68,
      summary: "Good match; confirm timezone.",
      eligibility: {
        assessment: "review",
        explanation: "Timezone overlap needs confirmation.",
        quote: "CET +/- 2h",
        kind: "unknown",
        countries: [],
      },
    },
    blockedFit(shortlisted),
    blockedFit(resumeStage),
    blockedFit(applied),
    blockedFit(personHidden),
    blockedFit(closedHidden),
    blockedFit(queued),
    blockedFit(submitted),
    blockedFit(aged),
  ]);
  stop();

  const row = (id: number) =>
    store
      .sql(
        "SELECT stage, hide_owner, closed_from_stage, stage_note, fit_score FROM jobs WHERE id = ?",
      )
      .get(id) as {
      stage: string;
      hide_owner: string | null;
      closed_from_stage: string | null;
      stage_note: string | null;
      fit_score: number;
    };

  expect(row(foundBlocked)).toMatchObject({
    stage: "hidden",
    hide_owner: "ineligible_listing",
    closed_from_stage: null,
    stage_note: "Not eligible: Requires US work authorization without sponsorship.",
    fit_score: 12,
  });
  expect(store.getJob(foundBlocked)).toMatchObject({
    stage: "hidden",
    hideOwner: "ineligible_listing",
    stageNote: "Not eligible: Requires US work authorization without sponsorship.",
  });
  expect(row(aged)).toMatchObject({
    stage: "hidden",
    hide_owner: "ineligible_listing",
    closed_from_stage: null,
    stage_note: "Not eligible: Requires US work authorization without sponsorship.",
  });
  expect(row(foundCompatible)).toMatchObject({
    stage: "found",
    hide_owner: null,
    stage_note: null,
  });
  expect(row(foundReview)).toMatchObject({
    stage: "found",
    hide_owner: null,
    stage_note: null,
  });
  expect(row(shortlisted)).toMatchObject({ stage: "shortlisted", hide_owner: null });
  expect(row(resumeStage)).toMatchObject({ stage: "resume", hide_owner: null });
  expect(row(applied)).toMatchObject({ stage: "applied", hide_owner: null });
  expect(row(personHidden)).toMatchObject({ stage: "hidden", hide_owner: "person" });
  expect(row(closedHidden)).toMatchObject({
    stage: "hidden",
    hide_owner: "closed_listing",
    closed_from_stage: "found",
  });
  expect(row(queued)).toMatchObject({ stage: "found", hide_owner: null });
  expect(row(submitted)).toMatchObject({ stage: "found", hide_owner: null });

  expect(store.stageCounts()).toMatchObject({
    found: 4,
    hidden: 4,
    shortlisted: 1,
    resume: 1,
    applied: 1,
  });
  const actualCounts = store
    .sql("SELECT stage, COUNT(*) AS n FROM jobs GROUP BY stage ORDER BY stage")
    .all();
  const storedCounts = store
    .sql("SELECT stage, n FROM job_stage_counts WHERE n > 0 ORDER BY stage")
    .all();
  expect(storedCounts).toEqual(actualCounts);
  expect(changes).toContainEqual(
    expect.objectContaining({
      cause: "stage",
      stages: ["found", "hidden"],
      ids: [foundBlocked, aged],
    }),
  );
});

test("closed: true takes precedence over eligibility.assessment === 'blocked' and supersedes an existing ineligible_listing hide", () => {
  const [closedAndBlocked, previouslyIneligible] = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2].map(job),
  }).added as [number, number];

  store.setFit([
    {
      id: previouslyIneligible,
      score: 10,
      summary: "Blocked on location.",
      reasons: [],
      gaps: ["Location"],
      eligibility: {
        assessment: "blocked",
        explanation: "Onsite in Tokyo only.",
        quote: "Tokyo onsite",
        kind: "onsite",
        countries: ["JP"],
      },
    },
  ]);
  expect(store.getJob(previouslyIneligible)).toMatchObject({
    stage: "hidden",
    hideOwner: "ineligible_listing",
  });

  store.setFit([
    {
      id: closedAndBlocked,
      score: 0,
      closed: true,
      summary: "Closed and US-only.",
      reasons: [],
      gaps: [],
      eligibility: {
        assessment: "blocked",
        explanation: "US-only role.",
        quote: "US only",
        kind: "country_remote",
        countries: ["US"],
      },
    },
    {
      id: previouslyIneligible,
      score: 0,
      closed: true,
      summary: "Posting now returns 404.",
      reasons: [],
      gaps: [],
    },
  ]);

  for (const id of [closedAndBlocked, previouslyIneligible]) {
    expect(
      store
        .sql(
          "SELECT stage, hide_owner, closed_from_stage, stage_note FROM jobs WHERE id = ?",
        )
        .get(id),
    ).toEqual({
      stage: "hidden",
      hide_owner: "closed_listing",
      closed_from_stage: "found",
      stage_note: "Closed: this vacancy is no longer accepting applications.",
    });
  }
});

test("rescoring an ineligible_listing job restores it to Found when no longer blocked, refreshes note when still blocked, and never touches person-hidden jobs", () => {
  const [ineligibleJob, stillBlockedJob, personHiddenJob] = store.saveFoundJobs({
    searchId: null,
    jobs: [1, 2, 3].map(job),
  }).added as [number, number, number];
  store.setStage([personHiddenJob], "hidden");

  store.setFit([
    {
      id: ineligibleJob,
      score: 15,
      summary: "Blocked before relocation update.",
      reasons: [],
      gaps: ["Germany relocation"],
      eligibility: {
        assessment: "blocked",
        explanation: "Requires relocation to Germany.",
        quote: "Berlin onsite",
        kind: "onsite",
        countries: ["DE"],
      },
    },
    {
      id: stillBlockedJob,
      score: 12,
      summary: "Blocked on US citizenship.",
      reasons: [],
      gaps: ["US citizenship"],
      eligibility: {
        assessment: "blocked",
        explanation: "Requires US citizenship.",
        quote: "US citizens only",
        kind: "country_remote",
        countries: ["US"],
      },
    },
    {
      id: personHiddenJob,
      score: 40,
      summary: "Earlier score.",
      reasons: [],
      gaps: [],
    },
  ]);

  expect(store.stageCounts()).toMatchObject({ found: 0, hidden: 3 });

  // Simulate user editing relocation / work permissions -> syncFitContext marks hidden jobs stale (fit_stale = 4).
  expect(store.syncFitContext("profile-with-germany", "inputs:de")).toBe(true);
  expect(
    store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(ineligibleJob),
  ).toEqual({ fit_stale: 4 });

  // Rescoring stillBlockedJob with updated blocked explanation refreshes stage_note without firing a stage move.
  const refreshChanges: { cause: string }[] = [];
  const stopRefresh = store.onChange((c) => refreshChanges.push(c));
  store.setFit([
    {
      id: stillBlockedJob,
      score: 10,
      summary: "Still blocked.",
      reasons: [],
      gaps: ["US security clearance"],
      eligibility: {
        assessment: "blocked",
        explanation: "Requires active US security clearance.",
        quote: "US clearance required",
        kind: "country_remote",
        countries: ["US"],
      },
    },
  ]);
  stopRefresh();
  expect(store.getJob(stillBlockedJob)).toMatchObject({
    stage: "hidden",
    hideOwner: "ineligible_listing",
    stageNote: "Not eligible: Requires active US security clearance.",
  });
  expect(refreshChanges.some((c) => c.cause === "stage")).toBe(false);

  // Rescoring ineligibleJob and personHiddenJob as compatible restores only ineligibleJob back to Found.
  const restoreChanges: { cause: string; stages: readonly string[]; ids: number[] | null }[] = [];
  const stopRestore = store.onChange((c) => restoreChanges.push(c));
  store.setFit([
    {
      id: ineligibleJob,
      score: 86,
      summary: "Great fit now that Germany relocation is enabled.",
      reasons: ["Relocation matches Berlin"],
      gaps: [],
      eligibility: {
        assessment: "compatible",
        explanation: "Berlin onsite matches your accepted relocation countries.",
        quote: "Berlin onsite",
        kind: "onsite",
        countries: ["DE"],
      },
    },
    {
      id: personHiddenJob,
      score: 90,
      summary: "Strong fit, but hidden by the person.",
      reasons: ["Great role"],
      gaps: [],
      eligibility: {
        assessment: "compatible",
        explanation: "Eligible.",
        quote: "Remote",
        kind: "broader_remote",
        countries: [],
      },
    },
  ]);
  stopRestore();

  expect(store.getJob(ineligibleJob)).toMatchObject({
    stage: "found",
    stageNote: null,
    fitScore: 86,
  });
  expect(store.getJob(ineligibleJob)?.hideOwner).toBeUndefined();
  expect(
    store.sql("SELECT stage, hide_owner, stage_note FROM jobs WHERE id = ?").get(ineligibleJob),
  ).toEqual({ stage: "found", hide_owner: null, stage_note: null });
  expect(
    store.sql("SELECT stage, hide_owner FROM jobs WHERE id = ?").get(personHiddenJob),
  ).toEqual({ stage: "hidden", hide_owner: "person" });
  expect(store.stageCounts()).toMatchObject({ found: 1, hidden: 2 });
  expect(restoreChanges).toContainEqual(
    expect.objectContaining({
      cause: "stage",
      stages: ["found", "hidden"],
      ids: [ineligibleJob],
    }),
  );

  // Manual Unhide ("Show again") moves stillBlockedJob back to Found cleanly, and Undo restores it.
  const unhide = store.moveJobs({
    selection: { ids: [stillBlockedJob] },
    to: "found",
  });
  expect(unhide.moved).toBe(1);
  expect(unhide.counts).toMatchObject({ found: 2, hidden: 1 });
  expect(
    store.sql("SELECT stage, hide_owner, stage_note FROM jobs WHERE id = ?").get(stillBlockedJob),
  ).toEqual({ stage: "found", hide_owner: null, stage_note: null });

  store.undoMove(unhide.moveId!);
  expect(
    store.sql("SELECT stage, hide_owner, stage_note FROM jobs WHERE id = ?").get(stillBlockedJob),
  ).toEqual({
    stage: "hidden",
    hide_owner: "ineligible_listing",
    stage_note: "Not eligible: Requires active US security clearance.",
  });
  expect(store.stageCounts()).toMatchObject({ found: 1, hidden: 2 });
});

const staleOf = (id: number) =>
  (store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(id) as { fit_stale: number })
    .fit_stale;

test("availability, redirect, and active-feed absence facts invalidate cached fit, and a fresh live employer snapshot clears stale unavailability", () => {
  const [absentJob, notFoundJob] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...job(10),
        sourceId: "active-feed-src",
        sourceLabel: "Active Feed",
        url: "https://employer.example.test/jobs/10",
      },
      {
        ...job(11),
        sourceId: "board-src",
        sourceLabel: "Board",
        url: "https://board.example.test/jobs/11",
        applyUrl: "https://employer.example.test/jobs/11",
      },
    ],
  }).added as [number, number];

  store.setFit([
    { id: absentJob, score: 88, summary: "Strong fit.", reasons: [], gaps: [] },
    { id: notFoundJob, score: 86, summary: "Strong fit.", reasons: [], gaps: [] },
  ]);
  expect(staleOf(absentJob)).toBe(0);
  expect(staleOf(notFoundJob)).toBe(0);

  // Presence on an active feed must NOT churn fit_stale.
  const fitEvents: { cause: string; ids: number[] | null }[] = [];
  const stop = store.onChange((c) => {
    if (c.cause === "fit") fitEvents.push({ cause: c.cause, ids: c.ids });
  });
  const firstRead = store.recordActiveFeedRead({
    sourceId: "active-feed-src",
    liveUrls: ["https://employer.example.test/jobs/10"],
    observedAt: Date.parse("2026-12-10T10:00:00.000Z"),
  });
  expect(firstRead.changedJobIds).toEqual([]);
  expect(staleOf(absentJob)).toBe(0);
  expect(fitEvents).toHaveLength(0);

  // Disappearing from a complete active-feed read sets fit_stale = 1, reports changedJobIds and notifies fit.
  const secondRead = store.recordActiveFeedRead({
    sourceId: "active-feed-src",
    liveUrls: [],
    observedAt: Date.parse("2026-12-11T10:00:00.000Z"),
  });
  expect(secondRead.changedJobIds).toEqual([absentJob]);
  expect(staleOf(absentJob)).toBe(1);
  expect(fitEvents).toContainEqual({ cause: "fit", ids: [absentJob] });
  stop();

  // Persisting atsAvailabilityEvidence on a previously high-fit job marks fit_stale = 1.
  store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...job(11),
        sourceId: "board-src",
        sourceLabel: "Board",
        url: "https://board.example.test/jobs/11",
        applyUrl: "https://employer.example.test/jobs/11",
        facts: {
          fullListingRead: true,
          atsAvailabilityEvidence: {
            provider: "employer_page",
            requestedUrl: "https://employer.example.test/jobs/11",
            observedUrl: "https://employer.example.test/jobs/11",
            observedAt: "2026-12-11T10:00:00.000Z",
            reason: "http_not_found",
            status: 404,
            detail: "HTTP 404",
          },
        },
      },
    ],
  });
  expect(staleOf(notFoundJob)).toBe(1);
  expect(store.getJob(notFoundJob)?.facts.atsAvailabilityEvidence?.status).toBe(404);

  // A subsequent live employerPosting snapshot clears stale atsAvailabilityEvidence.
  store.setFit([
    { id: notFoundJob, score: 10, summary: "Unavailable.", reasons: [], gaps: [] },
  ]);
  expect(staleOf(notFoundJob)).toBe(0);
  store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...job(11),
        sourceId: "board-src",
        sourceLabel: "Board",
        url: "https://board.example.test/jobs/11",
        applyUrl: "https://employer.example.test/jobs/11",
        facts: {
          fullListingRead: true,
          employerPosting: {
            pageUrl: "https://employer.example.test/jobs/11",
            title: "Role 11",
            jobLocations: ["Remote - Europe"],
          },
        },
      },
    ],
  });
  expect(store.getJob(notFoundJob)?.facts.atsAvailabilityEvidence).toBeUndefined();
  expect(staleOf(notFoundJob)).toBe(1);
});

test("setFit respects an explicit user Show again restore of an ineligible_listing job instead of re-hiding it", () => {
  const [restoredId] = store.saveFoundJobs({
    searchId: null,
    jobs: [job(20)],
  }).added as [number];

  const blockedFit = {
    id: restoredId,
    score: 12,
    summary: "US work authorization required.",
    reasons: [],
    gaps: ["US work authorization"],
    eligibility: {
      assessment: "blocked" as const,
      explanation: "Requires US work authorization.",
      quote: "US authorized only",
      kind: "country_remote" as const,
      countries: ["US"],
    },
  };
  store.setFit([blockedFit]);
  expect(store.getJob(restoredId)).toMatchObject({
    stage: "hidden",
    hideOwner: "ineligible_listing",
  });

  // User explicitly restores the job to Found ("Show again").
  const move = store.moveJobs({
    selection: { ids: [restoredId] },
    to: "found",
  });
  expect(move.moved).toBe(1);
  expect(store.getJob(restoredId)?.stage).toBe("found");

  // A subsequent rescore that still reports blocked must keep the job in Found.
  store.setFit([{ ...blockedFit, score: 15 }]);
  expect(store.getJob(restoredId)).toMatchObject({
    stage: "found",
    stageNote: null,
    fitScore: 15,
  });
  expect(store.getJob(restoredId)?.hideOwner).toBeUndefined();
});

test("previewSavedJobsRescore uses exact published paid rates for muse-ember-1.1 on OpenCode Go and direct providers", () => {
  store.saveFoundJobs({
    searchId: null,
    jobs: [job(21)],
  });

  const goPaid = store.previewSavedJobsRescore("found", {
    model: "muse-ember-1.1",
    provider: "https://opencode.ai/zen/go/v1",
  });
  const directPaid = store.previewSavedJobsRescore("found", {
    model: "meta/muse-ember-1.1",
    provider: "https://api.meta.com/v1",
  });
  const flashGo = store.previewSavedJobsRescore("found", {
    model: "deepseek-v4.1-flash",
    provider: "https://opencode.ai/zen/go/v1",
  });

  expect(goPaid.usesBaselinePricing).toBe(false);
  expect(goPaid.estimatedListCostUsd).toBeGreaterThan(0);
  expect(goPaid.estimatedListCostUsd).toBeLessThan(
    flashGo.estimatedListCostUsd,
  );
  expect(goPaid.estimatedAllowanceUsd).toBeLessThan(
    goPaid.estimatedListCostUsd,
  );
  expect(goPaid.pricingAssumption).toContain("Muse Ember 1.1 paid rates");
  expect(goPaid.pricingAssumption).toContain("0.6× allowance");

  expect(directPaid.usesBaselinePricing).toBe(false);
  expect(directPaid.estimatedListCostUsd).toBe(goPaid.estimatedListCostUsd);
  expect(directPaid.estimatedAllowanceUsd).toBe(
    directPaid.estimatedListCostUsd,
  );
  expect(directPaid.pricingAssumption).toContain("published Muse Ember 1.1");
});

test("changed applyUrl or fresh open employer read clears stale 404/redirect evidence and marks fit_stale", () => {
  const [boardJobId] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...job(22),
        url: "https://board.example.test/jobs/22",
        applyUrl: "https://old-ats.example.test/jobs/22",
        facts: {
          fullListingRead: true,
          atsAvailabilityEvidence: {
            provider: "employer_page",
            requestedUrl: "https://old-ats.example.test/jobs/22",
            observedUrl: "https://old-ats.example.test/jobs/22",
            observedAt: "2026-12-10T00:00:00.000Z",
            reason: "http_not_found",
            status: 404,
            detail: "HTTP 404",
          },
          applyLinkRedirectEvidence: {
            requestedUrl: "https://old-ats.example.test/jobs/22",
            landedUrl: "https://old-ats.example.test/careers",
            observedAt: "2026-12-10T00:00:00.000Z",
            differentHost: false,
            genericOrNonPosting: true,
          },
        },
      },
    ],
  }).added as [number];

  store.setFit([
    {
      id: boardJobId,
      score: 40,
      summary: "Old 404 observation",
      reasons: [],
      gaps: [],
    },
  ]);
  expect(staleOf(boardJobId)).toBe(0);

  // Repeat read with the SAME applyUrl must preserve existing 404/redirect evidence.
  store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...job(22),
        url: "https://board.example.test/jobs/22",
        applyUrl: "https://old-ats.example.test/jobs/22",
        facts: { fullListingRead: true },
      },
    ],
  });
  expect(store.getJob(boardJobId)?.facts.atsAvailabilityEvidence?.status).toBe(
    404,
  );
  expect(
    store.getJob(boardJobId)?.facts.applyLinkRedirectEvidence
      ?.genericOrNonPosting,
  ).toBe(true);

  // Updating applyUrl to a new destination clears stale 404/redirect evidence and marks fit_stale=1.
  store.saveFoundJobs({
    searchId: null,
    jobs: [
      {
        ...job(22),
        url: "https://board.example.test/jobs/22",
        applyUrl: "https://new-ats.example.test/jobs/22-v2",
        facts: { fullListingRead: true },
      },
    ],
  });
  expect(store.getJob(boardJobId)?.facts.atsAvailabilityEvidence).toBeUndefined();
  expect(
    store.getJob(boardJobId)?.facts.applyLinkRedirectEvidence,
  ).toBeUndefined();
  expect(staleOf(boardJobId)).toBe(1);
});
