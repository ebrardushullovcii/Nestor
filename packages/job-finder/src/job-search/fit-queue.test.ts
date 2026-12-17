import {
  CandidateProfileSchema,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  JobSearchSettingsSchema,
} from "@nestor/contracts";
import {
  approveOriginalResumesForTests,
  createPreferencesStore,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createApplicationStore } from "@nestor/db/applications";
import { afterEach, expect, test, vi } from "vitest";
import type { JobSearchEngine } from "./engine";
import {
  createFitQueue,
  createFitRequests,
  createRecoveryFitLimit,
  hasActiveApplyWork,
} from "./fit-queue";
import type { JobSearchContext } from "./types";

const stores: JobStore[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
});

function createTestContext(): JobSearchContext {
  const target = JobDiscoveryTargetSchema.parse({
    id: "fit-board",
    label: "Fit Board",
    startingUrl: "https://fit.example.test/jobs",
  });
  return {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Platform Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 7,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-11-30T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Platform Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };
}

function seedJob(store: JobStore, index: number): number {
  const saved = store.saveFoundJobs({
    searchId: "search-1",
    jobs: [
      {
        title: `Platform Engineer ${index}`,
        company: `Acme ${index}`,
        location: "Remote",
        workModes: ["remote"],
        url: `https://fit.example.test/jobs/${index}`,
        applyUrl: null,
        sourceId: "fit-board",
        sourceLabel: "Fit Board",
        sourceJobId: `job-${index}`,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Distributed systems and TypeScript.",
        facts: { fullListingRead: true },
      },
    ],
  });
  return saved.ids[0]!;
}

test("awaitFlight preserves freshIds and triggers prompt lead dispatch when shared flight leaves job unscored", async () => {
  vi.useFakeTimers();
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const jobId = seedJob(store, 1);

  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
    Promise.resolve(
      jobs.map((job) => ({
        id: job.id,
        score: 88,
        summary: "Strong match",
        reasons: ["TypeScript"],
        gaps: [],
      })),
    ),
  );
  const engine = { fitJobs } as unknown as JobSearchEngine;

  let now = 1_000;
  const controller = new AbortController();
  const requests = createFitRequests(controller.signal, () => now);
  let resolveFlight!: () => void;
  const sharedFlight = new Promise<void>((resolve) => {
    resolveFlight = resolve;
  });
  requests.inFlight.set(jobId, sharedFlight);

  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    requests,
  );

  // Enqueue while another queue already holds jobId in flight.
  queue.enqueue([jobId], { fresh: true });
  expect(fitJobs).not.toHaveBeenCalled();

  // Shared flight settles WITHOUT scoring jobId (e.g. failed or omitted).
  now = 1_100;
  requests.inFlight.delete(jobId);
  resolveFlight();
  await Promise.resolve();
  await Promise.resolve();

  // Because freshIds was preserved across awaitFlight, the lead-batch wait
  // (250 ms) flushes promptly — well below the 3,000 ms priority wait.
  await vi.advanceTimersByTimeAsync(250);

  expect(fitJobs).toHaveBeenCalledTimes(1);
  expect(fitJobs.mock.calls[0]![0].jobs.map((j) => j.id)).toEqual([jobId]);
  expect(store.getJob(jobId)?.fitScore).toBe(88);
  expect(store.getJobForFit(jobId)).toBeNull();
  controller.abort();
});

test("awaitFlight rechecks eligibility on settlement and sends zero duplicate requests when already scored", async () => {
  vi.useFakeTimers();
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const jobId = seedJob(store, 2);

  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([]));
  const engine = { fitJobs } as unknown as JobSearchEngine;

  const controller = new AbortController();
  const requests = createFitRequests(controller.signal, () => 1_000);
  let resolveFlight!: () => void;
  const sharedFlight = new Promise<void>((resolve) => {
    resolveFlight = resolve;
  });
  requests.inFlight.set(jobId, sharedFlight);

  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    requests,
  );

  queue.enqueue([jobId], { fresh: true });
  expect(fitJobs).not.toHaveBeenCalled();

  // Shared flight scores jobId before settling.
  store.setFit([
    {
      id: jobId,
      score: 91,
      summary: "Scored by shared flight",
      reasons: [],
      gaps: [],
    },
  ]);
  requests.inFlight.delete(jobId);
  resolveFlight();
  await Promise.resolve();
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(5_000);

  expect(queue.pendingCount).toBe(0);
  expect(fitJobs).not.toHaveBeenCalled();
  controller.abort();
});

test("skips dispatching fit_batch when a job is shortlisted while liveContext is awaiting", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const jobId = seedJob(store, 70);

  let releaseContext!: () => void;
  const contextGate = new Promise<void>((resolve) => {
    releaseContext = resolve;
  });
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(() => Promise.resolve([]));
  const engine = { fitJobs } as unknown as JobSearchEngine;
  const controller = new AbortController();

  const queue = createFitQueue(
    {
      store,
      engine,
      readContext: async () => {
        await contextGate;
        return context;
      },
    },
    context,
    controller.signal,
    1,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    createFitRequests(controller.signal),
  );

  queue.enqueue([jobId], { fresh: true });
  // Move jobId to shortlisted while liveContext() is still pending.
  store.setStage([jobId], "shortlisted");
  releaseContext();
  await queue.drain();

  expect(fitJobs).not.toHaveBeenCalled();
  controller.abort();
});

test("warmWithSingleJob split restores freshIds on deferred sibling jobs", async () => {
  vi.useFakeTimers();
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const firstId = seedJob(store, 10);
  const secondId = seedJob(store, 11);
  const thirdNonFreshId = seedJob(store, 12);

  let releaseFirst!: () => void;
  const firstHold = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(async ({ jobs }) => {
    if (jobs.length === 1 && jobs[0]!.id === firstId) {
      await firstHold;
    }
    return jobs.map((job) => ({
      id: job.id,
      score: 85,
      summary: "Match",
      reasons: [],
      gaps: [],
    }));
  });
  const engine = { fitJobs } as unknown as JobSearchEngine;

  const controller = new AbortController();
  const requests = createFitRequests(controller.signal, () => 1_000);
  // Force a different prefix key so warmWithSingleJob splits a 2-job fresh lead batch.
  requests.lastDispatchedPrefix = "stale-previous-prefix";

  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    requests,
  );

  queue.enqueue([firstId, secondId], { fresh: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(fitJobs).toHaveBeenCalledTimes(1);
  expect(fitJobs.mock.calls[0]![0].jobs.map((j) => j.id)).toEqual([firstId]);

  // Add a non-fresh job before firstId settles; restored freshIds keeps secondId ahead of thirdNonFreshId.
  queue.enqueue([thirdNonFreshId], { fresh: false });
  releaseFirst();
  await vi.advanceTimersByTimeAsync(3_000);

  expect(fitJobs).toHaveBeenCalledTimes(2);
  expect(fitJobs.mock.calls[1]![0].jobs.map((j) => j.id)).toEqual([
    secondId,
    thirdNonFreshId,
  ]);
  expect(store.getJob(secondId)?.fitScore).toBe(85);
  controller.abort();
});

test("createRecoveryFitLimit yields all lanes (0) while Apply work is active, throttles to 1 on rate limit, and scales when idle", () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const { settings } = createPreferencesStore(store);
  settings.patch({
    fields: { speedLevel: "maximum" },
  });
  const applications = createApplicationStore(store);
  const jobId = seedJob(store, 20);
  store.setStage([jobId], "shortlisted");
  approveOriginalResumesForTests(store, [jobId]);

  let throttled = false;
  const limit = createRecoveryFitLimit(store, () => throttled);

  // Idle: background scales with speedLevel='maximum' (12); priority/visible unthrottled.
  expect(hasActiveApplyWork(store)).toBe(false);
  expect(limit("background")).toBe(12);
  expect(limit("priority")).toBeUndefined();
  expect(limit("visible")).toBeUndefined();

  // Active running application yields ALL lanes to 0.
  applications.applyJobs({ selection: { ids: [jobId] } });
  const row = applications.claimNext()!;
  expect(hasActiveApplyWork(store)).toBe(true);
  expect(limit("background")).toBe(0);
  expect(limit("priority")).toBe(0);
  expect(limit("visible")).toBe(0);

  // Submitting state also yields ALL lanes to 0.
  applications.beginSubmission(row.id, row.attempt);
  expect(hasActiveApplyWork(store)).toBe(true);
  expect(limit("background")).toBe(0);
  expect(limit("priority")).toBe(0);

  // Settled application releases yield; throttled caps all lanes to 1.
  applications.submissionRefused(row.id, row.attempt, "Paused for review.");
  expect(hasActiveApplyWork(store)).toBe(false);
  throttled = true;
  expect(limit("background")).toBe(1);
  expect(limit("priority")).toBe(1);
  expect(limit("visible")).toBe(1);

  // Explicit isApplyActive override takes precedence over DB state.
  let externalActive = true;
  const externalLimit = createRecoveryFitLimit(
    store,
    () => false,
    () => externalActive,
  );
  expect(externalLimit("priority")).toBe(0);
  externalActive = false;
  expect(externalLimit("background")).toBe(12);
});

test("fit queue yields cleanly mid-drain and before sending when Apply becomes active", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const ids = [seedJob(store, 30), seedJob(store, 31), seedJob(store, 32)];

  let releaseFirst!: () => void;
  const firstHold = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let applyActive = false;

  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(async ({ jobs }) => {
    if (jobs.some((job) => job.id === ids[0])) {
      await firstHold;
    }
    return jobs.map((job) => ({
      id: job.id,
      score: 86,
      summary: "Good fit",
      reasons: [],
      gaps: [],
    }));
  });
  const engine = { fitJobs } as unknown as JobSearchEngine;
  const controller = new AbortController();

  // Force cold-prefix single-job warmup so ids[0] runs alone while ids[1..2] wait in pending.
  const requests = createFitRequests(controller.signal, () => 1_000);
  requests.lastDispatchedPrefix = "earlier-prefix";
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    requests,
    {
      laneLimit: () => (applyActive ? 0 : undefined),
    },
  );

  queue.refresh(ids, [], false);
  const draining = queue.drain();
  await vi.waitFor(() => expect(fitJobs).toHaveBeenCalledTimes(1));

  // Apply becomes active while batch 1 is already in flight.
  applyActive = true;
  releaseFirst();
  await draining;

  // Already-sent batch 1 finished and persisted; zero new batches dispatched; remaining stayed durable.
  expect(fitJobs).toHaveBeenCalledTimes(1);
  expect(queue.yielded).toBe(true);
  expect(store.getJob(ids[0]!)?.fitScore).toBe(86);
  expect(store.unscoredJobIds(10).toSorted((a, b) => a - b)).toEqual(
    ids.slice(1).toSorted((a, b) => a - b),
  );
  controller.abort();
});

test("prioritizeEmployerFits skips view-deferred fit_stale=4 rows and excludes backgroundIds on large invalidations", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const [deferredFound, backgroundRescore, activeFound] = [
    seedJob(store, 40),
    seedJob(store, 41),
    seedJob(store, 42),
  ] as [number, number, number];
  store.setFit([
    { id: deferredFound, score: 70, summary: "Old", reasons: [], gaps: [] },
    { id: backgroundRescore, score: 70, summary: "Old", reasons: [], gaps: [] },
    { id: activeFound, score: 70, summary: "Old", reasons: [], gaps: [] },
  ]);
  store.sql("UPDATE jobs SET fit_stale = 4 WHERE id = ?").run(deferredFound);
  store
    .sql("UPDATE jobs SET fit_stale = 5 WHERE id = ?")
    .run(backgroundRescore);
  store.sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?").run(activeFound);

  const holdFirst = new Promise<void>(() => {});
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(() =>
    holdFirst.then(() => []),
  );
  const engine = { fitJobs } as unknown as JobSearchEngine;
  const controller = new AbortController();

  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    createFitRequests(controller.signal),
    {
      backgroundIds: new Set([backgroundRescore]),
      laneLimit: () => 0,
    },
  );
  // Seed queue busy with activeFound so prioritizeEmployerFits listener is attached.
  queue.enqueue([activeFound], { fresh: false });
  expect(queue.pendingCount).toBe(1);

  // Explicit application_fit listing only a view-deferred (fit_stale=4) row must NOT enqueue it.
  store.notify({
    cause: "application_fit",
    stages: ["found"],
    ids: [deferredFound],
    searchId: null,
  });
  expect(queue.pendingCount).toBe(1);

  // Large application_fit (ids: null) must NOT pull backgroundIds (fit_stale=5) into priority pending.
  store.notify({
    cause: "application_fit",
    stages: ["found"],
    ids: null,
    searchId: null,
  });
  expect(queue.pendingCount).toBe(1);
  expect(fitJobs).not.toHaveBeenCalled();
  controller.abort();

  // Even a live search queue WITHOUT options.backgroundIds must exclude durable
  // fit_stale=5 rows when an application_fit notification omits ids (ids: null).
  const liveController = new AbortController();
  const liveFitJobs = vi.fn<JobSearchEngine["fitJobs"]>(() =>
    holdFirst.then(() => []),
  );
  const liveEngine = { fitJobs: liveFitJobs } as unknown as JobSearchEngine;
  const freshSearchJob1 = seedJob(store, 43);
  const freshSearchJob2 = seedJob(store, 44);
  const liveQueue = createFitQueue(
    { store, engine: liveEngine, readContext: () => Promise.resolve(context) },
    context,
    liveController.signal,
    1,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    createFitRequests(liveController.signal),
  );
  liveQueue.enqueue([freshSearchJob1, freshSearchJob2], { fresh: true });
  await vi.waitFor(() => expect(liveFitJobs).toHaveBeenCalledTimes(1));
  expect(liveQueue.pendingCount).toBe(0);
  // Reset activeFound to cached so only backgroundRescore (fit_stale=5) and deferredFound (fit_stale=4) remain.
  store.setFit([
    {
      id: activeFound,
      score: 80,
      summary: "Scored",
      reasons: [],
      gaps: [],
    },
  ]);
  store.notify({
    cause: "application_fit",
    stages: ["found"],
    ids: null,
    searchId: null,
  });
  expect(liveQueue.pendingCount).toBe(0);
  expect(liveFitJobs).toHaveBeenCalledTimes(1);
  liveController.abort();
});

test("enqueue ignores already-scored (fit_stale=0) and view-deferred (fit_stale=4) jobs without scheduling fitJobs", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const cachedId = seedJob(store, 60);
  const deferredId = seedJob(store, 61);
  const staleEditedId = seedJob(store, 62);
  store.setFit([
    { id: cachedId, score: 25, summary: "Cached low fit", reasons: [], gaps: [] },
    { id: deferredId, score: 31, summary: "Deferred low fit", reasons: [], gaps: [] },
    { id: staleEditedId, score: 40, summary: "Old score", reasons: [], gaps: [] },
  ]);
  store.sql("UPDATE jobs SET fit_stale = 4 WHERE id = ?").run(deferredId);
  store
    .sql("UPDATE job_details SET description = ? WHERE job_id = ?")
    .run("Updated responsibilities and stack requirements.", staleEditedId);

  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
    Promise.resolve(
      jobs.map((job) => ({
        id: job.id,
        score: 86,
        summary: "Updated match",
        reasons: [],
        gaps: [],
      })),
    ),
  );
  const engine = { fitJobs } as unknown as JobSearchEngine;
  const controller = new AbortController();
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
  );

  queue.enqueue([cachedId, deferredId], { fresh: false });
  expect(queue.pendingCount).toBe(0);
  await queue.drain();
  expect(fitJobs).not.toHaveBeenCalled();

  // Only the row whose content actually changed (fit_stale=1) is accepted & scored.
  queue.enqueue([cachedId, deferredId, staleEditedId], { fresh: false });
  await queue.drain();
  expect(fitJobs).toHaveBeenCalledTimes(1);
  expect(fitJobs.mock.calls[0]![0].jobs.map((job) => job.id)).toEqual([
    staleEditedId,
  ]);
  expect(
    store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(deferredId),
  ).toEqual({ fit_stale: 4 });
  controller.abort();
});

test("a Fit answer that confirms the vacancy closed retires the Found job; an open answer leaves it in Found", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const closedId = seedJob(store, 90);
  const openId = seedJob(store, 91);
  // The fit_batch call carries the model's own `closed` conclusion through
  // onBatch exactly as the engine returns it.
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(async ({ jobs, onBatch }) => {
    const fits = jobs.map((job) =>
      job.id === closedId
        ? {
            id: job.id,
            score: 0,
            closed: true,
            summary:
              "React match, but the employer ATS returned 404 for this posting.",
            short: "React match; ATS gone",
            reasons: [],
            gaps: [],
          }
        : {
            id: job.id,
            score: 70,
            closed: false,
            summary: "Strong match",
            reasons: [],
            gaps: [],
          },
    );
    await onBatch?.(fits);
    return fits;
  });
  const engine = { fitJobs } as unknown as JobSearchEngine;
  const controller = new AbortController();
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    createFitRequests(controller.signal),
  );
  queue.enqueue([closedId, openId], { fresh: true });
  await queue.drain();
  expect(fitJobs).toHaveBeenCalled();
  expect(store.getJob(closedId)).toMatchObject({
    stage: "hidden",
    stageNote: "Closed: this vacancy is no longer accepting applications.",
    fitScore: 0,
  });
  expect(
    store
      .sql("SELECT hide_owner, closed_from_stage FROM jobs WHERE id = ?")
      .get(closedId),
  ).toEqual({ hide_owner: "closed_listing", closed_from_stage: "found" });
  expect(store.getJob(openId)).toMatchObject({
    stage: "found",
    stageNote: null,
    fitScore: 70,
  });
  controller.abort();
});

test("a Fit answer with eligibility.assessment === 'blocked' auto-hides the Found job and restores it cleanly if a later rescore marks it eligible", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  let context = createTestContext();
  const blockedId = seedJob(store, 92);
  const eligibleId = seedJob(store, 93);
  const personHiddenId = seedJob(store, 94);
  store.setStage([personHiddenId], "hidden");

  let allowGermany = false;
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(async ({ jobs, onBatch }) => {
    const fits = jobs.map((job) => {
      if (job.id === blockedId && !allowGermany) {
        return {
          id: job.id,
          score: 14,
          summary: "Strong match, but requires Germany residence.",
          short: "Germany residence required",
          reasons: ["Stack match"],
          gaps: ["Germany work location"],
          limit: { kind: "eligibility" as const, countries: ["DE"] },
          eligibility: {
            assessment: "blocked" as const,
            explanation: "Requires physical residence in Germany.",
            quote: "Must be based in Germany",
            kind: "country_remote",
            countries: ["DE"],
          },
        };
      }
      return {
        id: job.id,
        score: 82,
        summary: "Strong eligible match.",
        reasons: ["Stack match"],
        gaps: [],
        eligibility: {
          assessment: "compatible" as const,
          explanation: "Matches your relocation and work authorization.",
          quote: "Remote in Germany / EU",
          kind: "broader_remote",
          countries: ["DE"],
        },
      };
    });
    await onBatch?.(fits);
    return fits;
  });

  const engine = { fitJobs } as unknown as JobSearchEngine;
  const controller = new AbortController();
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    createFitRequests(controller.signal),
  );

  queue.enqueue([blockedId, eligibleId], { fresh: true });
  await queue.drain();

  expect(store.getJob(blockedId)).toMatchObject({
    stage: "hidden",
    hideOwner: "ineligible_listing",
    stageNote: "Not eligible: Requires physical residence in Germany.",
    fitScore: 14,
  });
  expect(store.getJob(eligibleId)).toMatchObject({
    stage: "found",
    stageNote: null,
    fitScore: 82,
  });
  expect(store.stageCounts()).toMatchObject({ found: 1, hidden: 2 });

  // User updates relocation countries -> profile context changes, and rescoring
  // hidden jobs restores only the ineligible_listing job (never person-hidden).
  allowGermany = true;
  context = {
    ...context,
    searchPreferences: {
      ...context.searchPreferences,
      locations: ["Germany", "Remote"],
    },
  };
  store.syncFitContext("ctx-after-de-relocation", "inputs:de");
  store.queueSavedJobsRescore("found_and_hidden");
  queue.enqueue([blockedId, personHiddenId], { fresh: true });
  await queue.drain();

  expect(store.getJob(blockedId)).toMatchObject({
    stage: "found",
    stageNote: null,
    fitScore: 82,
  });
  expect(store.getJob(blockedId)?.hideOwner).toBeUndefined();
  expect(store.getJob(personHiddenId)).toMatchObject({
    stage: "hidden",
    hideOwner: "person",
  });
  expect(store.stageCounts()).toMatchObject({ found: 2, hidden: 1 });
  controller.abort();
});

test("in-flight fit replies drop jobs shortlisted or closed mid-flight without overwriting or spinning", async () => {
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const shortlistedMidFlight = seedJob(store, 95);
  const closedMidFlight = seedJob(store, 96);
  store.setFit([
    {
      id: shortlistedMidFlight,
      score: 84,
      summary: "Original shortlisted score",
      reasons: [],
      gaps: [],
    },
    {
      id: closedMidFlight,
      score: 72,
      summary: "Original score before close",
      reasons: [],
      gaps: [],
    },
  ]);
  store
    .sql("UPDATE jobs SET fit_stale = 1 WHERE id IN (?, ?)")
    .run(shortlistedMidFlight, closedMidFlight);

  let observedAssessmentDate: string | undefined;
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(
    ({ jobs, assessmentDate }) => {
      observedAssessmentDate = assessmentDate;
      store.moveJobs({
        selection: { ids: [shortlistedMidFlight] },
        to: "shortlisted",
      });
      store.closeFoundUrls([store.getJob(closedMidFlight)!.url]);
      return Promise.resolve(jobs.map((job) => ({
        id: job.id,
        score: 11,
        summary: "Stale in-flight reply",
        reasons: [],
        gaps: [],
      })));
    },
  );

  const engine = { fitJobs } as unknown as JobSearchEngine;
  const controller = new AbortController();
  const requests = createFitRequests(controller.signal);
  const queue = createFitQueue(
    { store, engine, readContext: () => Promise.resolve(context) },
    context,
    controller.signal,
    4,
    () => {},
    () => {},
    JobSearchSettingsSchema.parse({ postedWithin: "any" }),
    () => {},
    requests,
  );

  queue.enqueue([shortlistedMidFlight, closedMidFlight], { fresh: true });
  await queue.drain();

  expect(fitJobs).toHaveBeenCalledTimes(1);
  expect(observedAssessmentDate).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  expect(store.getJob(shortlistedMidFlight)).toMatchObject({
    stage: "shortlisted",
    fitScore: 84,
  });
  expect(store.getJob(closedMidFlight)).toMatchObject({
    stage: "hidden",
    hideOwner: "closed_listing",
    fitScore: 72,
  });
  controller.abort();
});
