import {
  CandidateProfileSchema,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  JobSearchSettingsSchema,
} from "@nestor/contracts";
import { openJobStore, type JobStore } from "@nestor/db/job-store";
import { afterEach, expect, test, vi } from "vitest";
import type { JobSearchEngine } from "./engine";
import { createFitQueue, createFitRequests } from "./fit-queue";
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
