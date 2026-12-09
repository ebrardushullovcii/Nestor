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
    (
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
        fit_stale: number;
      }
    ).fit_stale;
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
  expect(store.getJobForFit(foundHigh)).toBeNull();
  expect(store.getJobForFit(hiddenCached)).toBeNull();
  expect(store.getJobForFit(shortlisted)?.id).toBe(shortlisted);
  expect(store.getJobForFit(listingEdited)?.id).toBe(listingEdited);
  // fitCounts counts only found rows that are genuinely unscored or fit_stale=1/2.
  expect(store.fitCounts()).toEqual({ checking: 2, rechecking: 1 });
  // List rows for cached found jobs show no "Earlier score" badge noise.
  expect(
    store.listJobs({ stage: "found" }).rows.find((row) => row.id === foundHigh)
      ?.fitStale,
  ).toBe(false);
});

test("syncFitContext accepts an array of legacyContext entries so scorer-version upgrades with added profile fields keep found/hidden cached while same-version edits still defer", () => {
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
  // v21 legacyContext entry -> scorer bump (found/hidden stay fit_stale=0).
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
  expect(staleOf(shortlistedJob)).toBe(1);

  // Editing timeZone from omitted -> set on v22 itself does NOT match :21
  // legacyContext, so found/hidden are properly view-deferred (fit_stale=4).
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
  expect(staleOf(shortlistedJob)).toBe(1);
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
    (
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
        fit_stale: number;
      }
    ).fit_stale;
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

test("syncFitContext and invalidateEmployerFits skip dead/terminal shortlisted rows while still marking actionable rows stale", () => {
  const saved = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 10 }, (_, index) => ({
      ...job(index + 1),
      company: "Acme Corp",
    })),
  });
  const [
    actionableUnvetted,
    actionableReadyResume,
    actionableRecoverableVet,
    failedVet,
    stoppedApp,
    failedApp,
    submittedApp,
    uncertainApp,
    needsYouApp,
    archivedTracker,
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
  store.setStage(saved.added, "shortlisted");

  // Seed resumes / applications / tracker states mirroring real dead shortlisted backlog.
  const insertResume = store.sql(
    `INSERT INTO resumes (job_id, level, state, updated_at, error, recoverable_read)
     VALUES (?, 'tailored', ?, ?, ?, ?)`,
  );
  insertResume.run(actionableReadyResume, "ready", now, null, 0);
  insertResume.run(
    actionableRecoverableVet,
    "failed",
    now,
    "Temporary challenge",
    1,
  );
  insertResume.run(
    failedVet,
    "failed",
    now,
    "Region ineligible: US only",
    0,
  );

  const insertApp = store.sql(
    `INSERT INTO applications (job_id, mode, state, queued_at, updated_at, submitted_at)
     VALUES (?, 'autonomous_submit', ?, ?, ?, ?)`,
  );
  insertApp.run(stoppedApp, "stopped", now, now, null);
  insertApp.run(failedApp, "failed", now, now, null);
  insertApp.run(submittedApp, "submitted", now, now, now);
  insertApp.run(uncertainApp, "uncertain", now, now, null);
  insertApp.run(needsYouApp, "needs_you", now, now, null);

  store
    .sql(
      `INSERT INTO tracker (job_id, status, status_at, archived_at)
       VALUES (?, 'not_sent', ?, ?)`,
    )
    .run(archivedTracker, now, now);

  const staleOf = (id: number) =>
    (
      store.sql("SELECT fit_stale FROM jobs WHERE id=?").get(id) as {
        fit_stale: number;
      }
    ).fit_stale;

  // 1. Scorer-version bump (:21 -> :22): ONLY actionable shortlisted rows get fit_stale=1.
  expect(store.syncFitContext("ctx-v22", "inputsA:22")).toBe(true);
  expect(staleOf(actionableUnvetted)).toBe(1);
  expect(staleOf(actionableReadyResume)).toBe(1);
  expect(staleOf(actionableRecoverableVet)).toBe(1);
  expect(staleOf(failedVet)).toBe(0);
  expect(staleOf(stoppedApp)).toBe(0);
  expect(staleOf(failedApp)).toBe(0);
  expect(staleOf(submittedApp)).toBe(0);
  expect(staleOf(uncertainApp)).toBe(0);
  expect(staleOf(needsYouApp)).toBe(0);
  expect(staleOf(archivedTracker)).toBe(0);
  expect(store.unscoredJobIds(20).sort((a, b) => a - b)).toEqual(
    [actionableUnvetted, actionableReadyResume, actionableRecoverableVet].sort(
      (a, b) => a - b,
    ),
  );

  // Reset all to 0 and test Profile/Goals edit.
  store.sql("UPDATE jobs SET fit_stale=0").run();
  expect(store.syncFitContext("ctx-v22-edit", "inputsB:22")).toBe(true);
  expect(staleOf(actionableUnvetted)).toBe(1);
  expect(staleOf(actionableReadyResume)).toBe(1);
  expect(staleOf(actionableRecoverableVet)).toBe(1);
  // Parked needs_you and unresolved uncertain rows are view-deferred (4), NOT auto-queued (1).
  expect(staleOf(needsYouApp)).toBe(4);
  expect(staleOf(uncertainApp)).toBe(4);
  // Terminal rows are skipped completely (0).
  expect(staleOf(failedVet)).toBe(0);
  expect(staleOf(stoppedApp)).toBe(0);
  expect(staleOf(failedApp)).toBe(0);
  expect(staleOf(submittedApp)).toBe(0);
  expect(staleOf(archivedTracker)).toBe(0);

  // Reset all to 0 and test saved-answers-only edit.
  store.sql("UPDATE jobs SET fit_stale=0").run();
  expect(store.syncFitContext("ctx-v22-answers", "inputsB:22")).toBe(true);
  expect(staleOf(actionableUnvetted)).toBe(4);
  expect(staleOf(needsYouApp)).toBe(4);
  expect(staleOf(failedVet)).toBe(0);
  expect(staleOf(stoppedApp)).toBe(0);
  expect(staleOf(archivedTracker)).toBe(0);

  // Reset all to 0 and verify employer-history invalidation (on submission)
  // likewise skips dead/terminal shortlisted siblings while refreshing actionable ones.
  store.sql("UPDATE jobs SET fit_stale=0").run();
  void createApplicationStore(store);
  invalidateEmployerFits(store, "Acme Corp");
  expect(staleOf(actionableUnvetted)).toBe(1);
  expect(staleOf(actionableReadyResume)).toBe(1);
  expect(staleOf(actionableRecoverableVet)).toBe(1);
  expect(staleOf(needsYouApp)).toBe(4);
  expect(staleOf(uncertainApp)).toBe(1);
  expect(staleOf(failedVet)).toBe(0);
  expect(staleOf(stoppedApp)).toBe(0);
  expect(staleOf(failedApp)).toBe(0);
  expect(staleOf(submittedApp)).toBe(0);
  expect(staleOf(archivedTracker)).toBe(0);

  // Moving a failed-resume row back to `found` unfreezes it so subsequent
  // profile edits mark it view-deferred (`fit_stale = 4`).
  store.setStage([failedVet], "found");
  store.sql("UPDATE jobs SET fit_stale=0 WHERE id=?").run(failedVet);
  expect(store.syncFitContext("ctx-v22-edit-2", "inputsC:22")).toBe(true);
  expect(staleOf(failedVet)).toBe(4);
});
