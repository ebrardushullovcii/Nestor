import {
  createDeterministicJobFinderAiClient,
  createOpenAiCompatibleJobFinderAiClient,
  ModelRequestHttpError,
} from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  ApplyExecutionResultSchema,
  CandidateProfileSchema,
  JobDiscoveryTargetSchema,
  JobSearchPreferencesSchema,
  SubmissionOutcomeRecordSchema,
  type ApplyExecutionResult,
  type FoundJob,
  type JobFitUpdate,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  approveOriginalResumesForTests,
  createResumeStore,
  createSendGuards,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  createApplicationService,
  type ApplicationService,
} from "../applications/application-service";
import { createSeed } from "../test-fixtures";
import type { JobSearchEngine } from "./engine";
import { fitContextFingerprints } from "./fit-input";
import { createJobSearchRunner } from "./runner";
import type { JobSearchContext, JobSearchRunner } from "./types";

const stores: JobStore[] = [];
const runners: JobSearchRunner[] = [];
const services: ApplicationService[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const service of services.splice(0)) service.stop();
  for (const runner of runners.splice(0)) runner.suspend();
  for (const store of stores.splice(0)) store.close();
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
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

function createTestContext(): JobSearchContext {
  const target = JobDiscoveryTargetSchema.parse({
    id: "board",
    label: "Board",
    startingUrl: "https://board.example.test/jobs",
  });
  return {
    profile: CandidateProfileSchema.parse({
      id: "synthetic",
      firstName: "Robin",
      lastName: "Ashford",
      fullName: "Robin Ashford",
      headline: "Senior Backend Engineer",
      summary: null,
      currentLocation: "Remote",
      yearsExperience: 8,
      baseResume: {
        id: "resume",
        fileName: "synthetic.txt",
        uploadedAt: "2026-12-01T00:00:00.000Z",
      },
    }),
    searchPreferences: JobSearchPreferencesSchema.parse({
      targetRoles: ["Backend Engineer"],
      locations: ["Remote"],
      minimumSalaryUsd: null,
      approvalMode: "review_before_submit",
      tailoringMode: "balanced",
    }),
    sources: [target],
    sourceInstructionArtifacts: [],
  };
}

function makeFoundJob(
  index: number,
  overrides: Partial<FoundJob> = {},
): FoundJob {
  return {
    title: `Backend Engineer ${index}`,
    company: "CloudScale Corp",
    location: "Remote",
    workModes: ["remote"],
    url: `https://board.example.test/jobs/${index}`,
    applyUrl: null,
    sourceId: "board",
    sourceLabel: "Board",
    sourceJobId: `job-${index}`,
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description:
      "Build reliable distributed systems in TypeScript and PostgreSQL.",
    facts: { fullListingRead: true },
    ...overrides,
  };
}

function makeSubmittedReceipt(
  applicationId: number,
  attempt: number,
  jobId: number,
) {
  const at = "2026-12-08T01:00:00.000Z";
  return SubmissionOutcomeRecordSchema.parse({
    id: `receipt-${applicationId}-${attempt}`,
    preflightId: `pf-${applicationId}-${attempt}`,
    idempotencyKey: `idem-${applicationId}-${attempt}`,
    authorityEnvelopeId: `env-${applicationId}`,
    authorityRevision: 1,
    jobId: String(jobId),
    applicationRecordId: `application_${applicationId}`,
    runId: `application_run_${applicationId}`,
    resultId: `application_${applicationId}_attempt_${attempt}`,
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_1",
        kind: "employer_site_state",
        observedAt: at,
        destination: {
          origin: "https://ats.cloudscale.example.test",
          safePath: `/jobs/${jobId}/confirmation`,
        },
        artifactRefId: null,
        summary: "Application received.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
}

function createMockEngine() {
  const fitJobs = vi.fn<JobSearchEngine["fitJobs"]>(({ jobs }) =>
    Promise.resolve(
      jobs.map((job) => ({
        id: job.id,
        score: 84,
        summary: "Strong fit",
        short: "Strong fit",
        reasons: [],
        gaps: [],
      })),
    ),
  );
  const engine: JobSearchEngine = {
    collectSource: vi.fn(),
    screenCards: vi.fn(),
    readListings: vi.fn(),
    fitJobs,
  };
  return { engine, fitJobs };
}

test("background fit_batch yields during an active Apply wave, keeps unviewed found employer siblings view-deferred, and auto-resumes once Apply drains", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const traceDir = mkdtempSync(path.join(tmpdir(), "nestor-fit-yield-trace-"));
  tempDirs.push(traceDir);
  const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = traceDir;
  try {
    const store = openJobStore(":memory:");
    stores.push(store);
    const context = createTestContext();
    const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
    store.syncFitContext(fingerprint, scoringFingerprint);

    // Seed 2 jobs in the Apply wave + 1 locked shortlisted sibling + 1 ready found sibling + 40 unviewed found employer siblings.
    const saved = store.saveFoundJobs({
      searchId: null,
      jobs: Array.from({ length: 44 }, (_, index) =>
        makeFoundJob(index + 1, {
          company: index % 2 === 0 ? "CloudScale Corp" : "CloudScale, Inc.",
        }),
      ),
    }).added;
    store.setFit(
      saved.map((id) => ({
        id,
        score: 80,
        summary: "Cached score",
        reasons: [],
        gaps: [],
      })),
    );
    const [
      waveJob1,
      waveJob2,
      shortlistedSibling,
      readyFoundSibling,
      ...foundSiblings
    ] = saved as [number, number, number, number, ...number[]];
    store.setStage([waveJob1, waveJob2, shortlistedSibling], "shortlisted");
    approveOriginalResumesForTests(store, [waveJob1, waveJob2]);
    // Mark readyFoundSibling fit_stale=1 (e.g. edited listing) so Fit wants to run once Apply drains.
    store
      .sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?")
      .run(readyFoundSibling);

    const applications = createApplicationStore(store);
    applications.applyJobs({ selection: { ids: [waveJob1, waveJob2] } });
    const app1 = applications.claimNext()!;
    const app2 = applications.claimNext()!;

    const { engine, fitJobs } = createMockEngine();
    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(runner);

    // App #1 submits mid-wave while App #2 is still running.
    applications.beginSubmission(app1.id, app1.attempt);
    expect(
      applications.recordSubmission(
        app1.id,
        app1.attempt,
        makeSubmittedReceipt(app1.id, app1.attempt, app1.jobId),
      ),
    ).toBe(true);

    // Explicit scoreUnscored, application_fit, and timer advances must all yield with 0 fit_batch calls.
    expect(await runner.scoreUnscored()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fitJobs).not.toHaveBeenCalled();
    expect(runner.status().fitError).toBeNull();

    // Submitted app1, still-running waveJob2, and shortlistedSibling all stay locked at fit_stale=0;
    // 40 unviewed found siblings are view-deferred (fit_stale=4); only readyFoundSibling is fit_stale=1.
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(waveJob1),
    ).toEqual({ fit_stale: 0 });
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(waveJob2),
    ).toEqual({ fit_stale: 0 });
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(shortlistedSibling),
    ).toEqual({ fit_stale: 0 });
    expect(
      store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(readyFoundSibling),
    ).toEqual({ fit_stale: 1 });
    for (const id of foundSiblings) {
      expect(
        store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(id),
      ).toEqual({ fit_stale: 4 });
    }

    // Now App #2 finishes and the Apply wave drains.
    applications.beginSubmission(app2.id, app2.attempt);
    expect(
      applications.recordSubmission(
        app2.id,
        app2.attempt,
        makeSubmittedReceipt(app2.id, app2.attempt, app2.jobId),
      ),
    ).toBe(true);

    // Background fit automatically resumes and scores ONLY readyFoundSibling (0 locked or unviewed rows!).
    await vi.advanceTimersByTimeAsync(500);
    expect(fitJobs).toHaveBeenCalledTimes(1);
    expect(fitJobs.mock.calls[0]![0].jobs.map((job) => job.id)).toEqual([
      readyFoundSibling,
    ]);
    expect(store.getJob(readyFoundSibling)?.fitStale).toBe(false);
    expect(store.getJob(shortlistedSibling)?.fitStale).toBe(false);
    expect(store.unscoredJobIds(100)).toEqual([]);
    for (const id of foundSiblings) {
      expect(
        store.sql("SELECT fit_stale FROM jobs WHERE id = ?").get(id),
      ).toEqual({ fit_stale: 4 });
    }

    const events = readFileSync(
      path.join(traceDir, `events-${process.pid}.jsonl`),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event?: string });
    expect(events.some((ev) => ev.event === "fit_yielded_to_apply")).toBe(true);
    expect(events.some((ev) => ev.event === "fit_resumed_after_apply")).toBe(
      true,
    );
  } finally {
    if (previousTraceDir === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
  }
});

test("in-flight background fit_batch yields remaining batches when Apply starts mid-pass and resumes cleanly afterward", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
  store.syncFitContext(fingerprint, scoringFingerprint);

  // Seed enough long-description jobs to require multiple fit_batch requests + 1 Apply job.
  const longDesc = "Distributed systems architecture requirement. ".repeat(450);
  const rescoreIds = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 12 }, (_, index) =>
      makeFoundJob(index + 1, {
        company: `Rescore Studio ${index}`,
        description: longDesc,
      }),
    ),
  }).added;
  const [applyJobId] = store.saveFoundJobs({
    searchId: null,
    jobs: [makeFoundJob(100, { company: "Active Apply Co" })],
  }).added as [number];
  store.setFit(
    [...rescoreIds, applyJobId].map((id) => ({
      id,
      score: 70,
      summary: "Earlier",
      reasons: [],
      gaps: [],
    })),
  );
  store.setStage([applyJobId], "shortlisted");
  approveOriginalResumesForTests(store, [applyJobId]);
  store.queueSavedJobsRescore("found");

  const firstBatchGate = deferred<void>();
  let callIndex = 0;
  const { engine, fitJobs } = createMockEngine();
  fitJobs.mockImplementation(async ({ jobs }) => {
    callIndex += 1;
    if (callIndex === 1) await firstBatchGate.promise;
    return jobs.map((job) => ({
      id: job.id,
      score: 91,
      summary: "Rescored",
      short: "Rescored",
      reasons: [],
      gaps: [],
    }));
  });

  let applyActive = false;
  const applyListeners = new Set<(busy: boolean) => void>();
  const setApplyActive = (busy: boolean) => {
    applyActive = busy;
    for (const listener of [...applyListeners]) listener(busy);
  };
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
    fitRequests: () => 4,
    isApplyActive: () => applyActive,
    onApplyActivityChange: (listener) => {
      applyListeners.add(listener);
      return () => {
        applyListeners.delete(listener);
      };
    },
  });
  runners.push(runner);

  // Start background bulk rescore; batch 1 is cold-prefix warmup in flight.
  const initialPass = runner.scoreUnscored(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(fitJobs).toHaveBeenCalledTimes(1);

  // Apply wave starts while batch 1 is in flight!
  setApplyActive(true);
  firstBatchGate.resolve();
  await initialPass;

  // Batch 1 persisted cleanly; ZERO further batches dispatched while Apply is active!
  expect(fitJobs).toHaveBeenCalledTimes(1);
  expect(runner.status().fitRunning).toBe(false);
  expect(runner.status().fitError).toBeNull();
  expect(store.unscoredJobIds(100).length).toBeGreaterThan(0);

  await vi.advanceTimersByTimeAsync(15_000);
  expect(fitJobs).toHaveBeenCalledTimes(1);

  // Apply wave drains -> setApplyActive(false) automatically resumes remaining rescore batches.
  setApplyActive(false);
  await vi.advanceTimersByTimeAsync(500);
  await vi.waitFor(() => expect(store.unscoredJobIds(100)).toEqual([]));
  for (const id of rescoreIds) {
    expect(store.getJob(id)).toMatchObject({ fitScore: 91, fitStale: false });
  }
});

test("real ApplicationService wave keeps background fit paused across worker handoffs and resumes automatically when the wave drains", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-fit-apply-int-"));
  tempDirs.push(dir);
  const importedPath = path.join(dir, "imported.txt");
  writeFileSync(importedPath, "Synthetic base resume text");
  const pdfPath = path.join(dir, "resume.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4 Synthetic resume");
  writeFileSync(pdfPath, pdfBytes);
  const pdfSha = createHash("sha256").update(pdfBytes).digest("hex");

  const store = openJobStore(":memory:");
  stores.push(store);
  const resumes = createResumeStore(store);
  const applications = createApplicationStore(store);
  const context = createTestContext();
  const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
  store.syncFitContext(fingerprint, scoringFingerprint);

  const [job1, job2, siblingFound] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      makeFoundJob(1, { company: "WaveCo" }),
      makeFoundJob(2, { company: "WaveCo" }),
      makeFoundJob(3, { company: "WaveCo" }),
    ],
  }).added as [number, number, number];
  store.setFit([
    { id: job1, score: 85, summary: "Cached", reasons: [], gaps: [] },
    { id: job2, score: 85, summary: "Cached", reasons: [], gaps: [] },
    {
      id: siblingFound,
      score: 85,
      summary: "Cached",
      reasons: [],
      gaps: [],
    },
  ]);
  store.setStage([job1, job2], "shortlisted");
  for (const id of [job1, job2]) {
    resumes.startWriting(id, "original");
    resumes.finishWriting(id, null);
    resumes.approve(id, null);
  }
  // Pre-mark siblingFound stale so Fit wants to run immediately once Apply drains.
  store
    .sql("UPDATE jobs SET fit_stale = 1 WHERE id = ?")
    .run(siblingFound);

  const releases: ((result: ApplyExecutionResult) => void)[] = [];
  const executeApplicationFlow = vi.fn<
    NonNullable<BrowserSessionRuntime["executeApplicationFlow"]>
  >(
    (_source, _input, options) =>
      new Promise((resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => reject(new Error("Stopped")),
          { once: true },
        );
        releases.push((result) => resolve(result));
      }),
  );
  const browser = {
    executeApplicationFlow,
    openSession: vi.fn(() => Promise.resolve({})),
    focusApplicationPageBinding: vi.fn(() => Promise.resolve(false)),
    focusRetainedApplicationPage: vi.fn(() => Promise.resolve(false)),
    readApplicationPageBinding: vi.fn(() => Promise.resolve(null)),
    reloadApplicationPageBinding: vi.fn(() => Promise.resolve()),
    transferApplicationPageBinding: vi.fn(() => Promise.resolve(true)),
    handApplicationPageToPerson: vi.fn(() => Promise.resolve({ ok: true })),
    releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
    readApplicationPageWithPerson: vi.fn(() => Promise.resolve(null)),
  };
  const seed = createSeed();
  seed.profile.baseResume.storagePath = importedPath;
  seed.profile.baseResume.sha256 = createHash("sha256")
    .update("Synthetic base resume text")
    .digest("hex");

  const onError = vi.fn();
  const applicationService = createApplicationService({
    jobs: store,
    applications,
    browser: browser as unknown as BrowserSessionRuntime,
    aiClient: createDeterministicJobFinderAiClient(),
    documentManager: {
      renderResumeArtifact: () =>
        Promise.resolve({
          fileName: "resume.pdf",
          storagePath: pdfPath,
          format: "pdf",
          sha256: pdfSha,
        }),
    } as unknown as Parameters<
      typeof createApplicationService
    >[0]["documentManager"],
    authorityRepository: createSendGuards(store),
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        settings: seed.settings,
        searchPreferences: seed.searchPreferences,
      }),
    isPaused: () => Promise.resolve(false),
    isHoldingCurrent: () => Promise.resolve(false),
    authorizeSending: () => Promise.resolve(null),
    concurrency: 1,
    onError,
  });
  services.push(applicationService);

  const { engine, fitJobs } = createMockEngine();
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
    isApplyActive: () => applicationService.isActive(),
    onApplyActivityChange: (listener) =>
      applicationService.onActivityChange(listener),
  });
  runners.push(runner);

  await applicationService.start();
  // Queue a 2-job wave at concurrency=1 so job2 waits queued while job1 runs.
  applications.applyJobs({ selection: { ids: [job1, job2] } });
  await vi.waitFor(() =>
    expect(executeApplicationFlow).toHaveBeenCalledTimes(1),
  );
  expect(applicationService.isActive()).toBe(true);

  // Trigger background fit during job1 -> must yield with 0 fit_batch calls.
  expect(await runner.scoreUnscored()).toBe(0);
  expect(fitJobs).not.toHaveBeenCalled();

  // Settle job1 as ready/stopped -> job2 is still queued and gets claimed next;
  // Fit must stay paused across the handoff between job1 and job2!
  releases.shift()!(
    ApplyExecutionResultSchema.parse({
      state: "ready",
      summary: "Ready",
      detail: "Filled",
      submittedAt: null,
      outcome: null,
      nextActionLabel: "Open form",
    }),
  );
  await vi.waitFor(() =>
    expect(executeApplicationFlow).toHaveBeenCalledTimes(2),
  );
  expect(applicationService.isActive()).toBe(true);
  expect(fitJobs).not.toHaveBeenCalled();

  // Settle job2 -> Apply wave is completely drained -> Fit auto-resumes and scores siblingFound!
  releases.shift()!(
    ApplyExecutionResultSchema.parse({
      state: "ready",
      summary: "Ready",
      detail: "Filled",
      submittedAt: null,
      outcome: null,
      nextActionLabel: "Open form",
    }),
  );
  await vi.waitFor(() => expect(applicationService.isActive()).toBe(false));
  await vi.waitFor(() => expect(fitJobs).toHaveBeenCalledTimes(1));
  expect(fitJobs.mock.calls[0]![0].jobs.map((job) => job.id)).toEqual([
    siblingFound,
  ]);
  expect(store.getJob(siblingFound)?.fitStale).toBe(false);
  expect(onError).not.toHaveBeenCalled();
});

test("fit_batch recovers cleanly from provider HTTP 429 on priority fit_stale=1 rows without dropping work, yields if Apply starts during backoff, preserves Retry-After across short Apply waves, and still flags funding 429s as access refusals", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const traceDir = mkdtempSync(path.join(tmpdir(), "nestor-fit-429-trace-"));
  tempDirs.push(traceDir);
  const previousTraceDir = process.env.NESTOR_RUN_TRACE_DIR;
  process.env.NESTOR_RUN_TRACE_DIR = traceDir;
  try {
    const store = openJobStore(":memory:");
    stores.push(store);
    const context = createTestContext();
    const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
    store.syncFitContext(fingerprint, scoringFingerprint);

    const [jobA, jobB] = store.saveFoundJobs({
      searchId: null,
      jobs: [
        makeFoundJob(1, { company: "Alpha Co" }),
        makeFoundJob(2, { company: "Beta Co" }),
      ],
    }).added as [number, number];
    store.setFit([
      { id: jobA, score: 70, summary: "Old A", reasons: [], gaps: [] },
      { id: jobB, score: 70, summary: "Old B", reasons: [], gaps: [] },
    ]);
    // Priority fit_stale=1 found rows (backgroundIds is empty!).
    store
      .sql("UPDATE jobs SET fit_stale = 1 WHERE id IN (?, ?)")
      .run(jobA, jobB);

    let attempt = 0;
    const { engine, fitJobs } = createMockEngine();
    fitJobs.mockImplementation(({ jobs }) => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(
          new ModelRequestHttpError(
            "Too many requests, retry later.",
            429,
            1_500,
          ),
        );
      }
      return Promise.resolve<JobFitUpdate[]>(
        jobs.map((job) => ({
          id: job.id,
          score: 89,
          summary: "Recovered after 429",
          short: "Recovered",
          reasons: [],
          gaps: [],
        })),
      );
    });

    let applyActive = false;
    const applyListeners = new Set<(busy: boolean) => void>();
    const setApplyActive = (busy: boolean) => {
      applyActive = busy;
      for (const listener of [...applyListeners]) listener(busy);
    };
    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
      isApplyActive: () => applyActive,
      onApplyActivityChange: (listener) => {
        applyListeners.add(listener);
        return () => {
          applyListeners.delete(listener);
        };
      },
    });
    runners.push(runner);

    // 1. Priority fit_stale=1 hits transient 429 -> backs off 1,500ms -> retries and scores both jobs cleanly.
    const pass = runner.scoreUnscored();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fitJobs).toHaveBeenCalledTimes(1);
    expect(runner.status().fitError).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(await pass).toBe(2);
    expect(fitJobs).toHaveBeenCalledTimes(2);
    expect(store.getJob(jobA)).toMatchObject({ fitScore: 89, fitStale: false });
    expect(store.getJob(jobB)).toMatchObject({ fitScore: 89, fitStale: false });
    expect(runner.status().fitError).toBeNull();

    const events = readFileSync(
      path.join(traceDir, `events-${process.pid}.jsonl`),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event?: string; kind?: string });
    expect(
      events.some(
        (ev) =>
          ev.event === "fit_background_rate_limit_backoff" &&
          ev.kind === "provider_http_429",
      ),
    ).toBe(true);

    // 2. If Apply starts DURING a 429 backoff sleep, fit yields immediately instead of retrying into Apply.
    store
      .sql("UPDATE job_details SET description = ? WHERE job_id = ?")
      .run("Updated requirements for backoff-yield test", jobA);
    fitJobs.mockClear();
    let retryAttempt = 0;
    fitJobs.mockImplementation(({ jobs }) => {
      retryAttempt += 1;
      if (retryAttempt === 1) {
        return Promise.reject(
          new ModelRequestHttpError("Rate limited", 429, 30_000),
        );
      }
      return Promise.resolve<JobFitUpdate[]>(
        jobs.map((job) => ({
          id: job.id,
          score: 92,
          summary: "Scored after Apply",
          short: "Scored",
          reasons: [],
          gaps: [],
        })),
      );
    });
    const backoffPass = runner.scoreUnscored();
    await vi.advanceTimersByTimeAsync(0);
    expect(fitJobs).toHaveBeenCalledTimes(1);

    // Apply starts 500ms into the 30s 429 backoff sleep -> backoffPass exits immediately and yields!
    await vi.advanceTimersByTimeAsync(500);
    setApplyActive(true);
    expect(await backoffPass).toBe(0);
    expect(runner.status().fitRunning).toBe(false);
    expect(runner.status().fitError).toBeNull();

    // Short Apply wave drains at t=2s (28s BEFORE the 30s Retry-After deadline!).
    // Fit MUST preserve the remaining Retry-After cooldown instead of retrying at 2.3s!
    await vi.advanceTimersByTimeAsync(1_500);
    setApplyActive(false);
    await vi.advanceTimersByTimeAsync(27_000);
    expect(fitJobs).toHaveBeenCalledTimes(1);

    // Once the original 30s Retry-After deadline passes, Fit resumes and finishes jobA cleanly!
    await vi.advanceTimersByTimeAsync(1_500);
    expect(fitJobs).toHaveBeenCalledTimes(2);
    expect(store.getJob(jobA)).toMatchObject({ fitScore: 92, fitStale: false });

    // 3. A funding-refusal HTTP 429 (insufficient_quota) is treated as an account refusal, not rate-limit backoff.
    store.setStage([jobB], "found");
    store
      .sql("UPDATE job_details SET description = ? WHERE job_id = ?")
      .run("Updated requirements for funding-refusal test", jobB);
    fitJobs.mockClear();
    fitJobs.mockRejectedValueOnce(
      new ModelRequestHttpError(
        "insufficient_quota: your credit balance is too low",
        429,
        null,
      ),
    );
    expect(await runner.scoreUnscored()).toBe(0);
    expect(fitJobs).toHaveBeenCalledTimes(1);
    expect(runner.status().fitError).toBeTruthy();
    expect(store.unscoredJobIds(10)).toEqual([jobB]);
    // Subsequent automatic scoreUnscored stays paused until explicit retry because fitRefused is set.
    expect(await runner.scoreUnscored()).toBe(0);
    expect(fitJobs).toHaveBeenCalledTimes(1);
  } finally {
    if (previousTraceDir === undefined) delete process.env.NESTOR_RUN_TRACE_DIR;
    else process.env.NESTOR_RUN_TRACE_DIR = previousTraceDir;
  }
});

test("yielded background fit queue never dispatches after runner.stop() even when an employer invalidation fires after Apply drains", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
  store.syncFitContext(fingerprint, scoringFingerprint);

  // Seed 49 unscored jobs (exceeds BATCH_JOBS=48 -> 1 batch in flight + 1 job pending).
  const jobIds = store.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: 49 }, (_, index) =>
      makeFoundJob(index + 1, { company: "Pending Co" }),
    ),
  }).added;
  const firstBatchGate = deferred<void>();
  const { engine, fitJobs } = createMockEngine();
  fitJobs.mockImplementation(async ({ jobs }) => {
    await firstBatchGate.promise;
    return jobs.map((job) => ({
      id: job.id,
      score: 80,
      summary: "Scored",
      short: "Scored",
      reasons: [],
      gaps: [],
    }));
  });

  let applyActive = false;
  const applyListeners = new Set<(busy: boolean) => void>();
  const setApplyActive = (busy: boolean) => {
    applyActive = busy;
    for (const listener of [...applyListeners]) listener(busy);
  };
  const runner = createJobSearchRunner({
    store,
    engine,
    readContext: () => Promise.resolve(context),
    fitRequests: () => 4,
    isApplyActive: () => applyActive,
    onApplyActivityChange: (listener) => {
      applyListeners.add(listener);
      return () => {
        applyListeners.delete(listener);
      };
    },
  });
  runners.push(runner);

  // Start pass: cold-prefix batch 1 starts while 1+ jobs remain pending.
  const pass = runner.scoreUnscored();
  await vi.advanceTimersByTimeAsync(0);
  expect(fitJobs).toHaveBeenCalledTimes(1);

  // Apply starts mid-pass -> pass yields with pending jobs remaining.
  setApplyActive(true);
  firstBatchGate.resolve();
  await pass;
  expect(fitJobs).toHaveBeenCalledTimes(1);
  expect(runner.status().fitRunning).toBe(false);

  // User presses Stop, Apply drains, and an employer application_fit notification fires.
  runner.stop();
  setApplyActive(false);
  store.notify({
    cause: "application_fit",
    stages: ["found"],
    ids: [jobIds.at(-1)!],
    searchId: null,
  });
  await vi.advanceTimersByTimeAsync(50);
  // The stopped/yielded pass's queue MUST NOT send another fit request!
  expect(fitJobs).toHaveBeenCalledTimes(1);
});

test("real provider transport HTTP 429 in background fit yields immediately when Apply starts instead of retrying on the shared route, and resumes cleanly after Retry-After", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
  store.syncFitContext(fingerprint, scoringFingerprint);

  const [jobA] = store.saveFoundJobs({
    searchId: null,
    jobs: [makeFoundJob(1, { company: "Transport Co" })],
  }).added as [number];

  let fetchCount = 0;
  const observedTags: string[] = [];
  const sharedFetch = vi.fn(
    (_url: string | URL | Request, init?: RequestInit) => {
      fetchCount += 1;
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      const body = JSON.parse(rawBody) as {
        messages?: { content?: string }[];
      };
      const tag = body.messages?.[0]?.content ?? "";
      observedTags.push(tag);
      if (fetchCount === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                message:
                  "You have reached the concurrency limit for this model (current limit: 1).",
              },
            }),
            {
              status: 429,
              headers: {
                "content-type": "application/json",
                "retry-after": "10",
              },
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ ok: tag }) } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  );

  vi.stubGlobal("fetch", sharedFetch);
  try {
    const aiClient = createOpenAiCompatibleJobFinderAiClient({
      baseUrl: "https://transport-yield.example.test/v1",
      apiKey: "synthetic-test-key",
      model: "synthetic-model",
      streaming: false,
    });

    const { engine, fitJobs } = createMockEngine();
    fitJobs.mockImplementation(async ({ jobs, signal }) => {
      await aiClient.chatWithTools(
        [{ role: "user", content: "fit-call" }],
        [],
        {
          reasoningTask: "fit_batch",
          ...(signal ? { signal } : {}),
        },
      );
      return jobs.map((job) => ({
        id: job.id,
        score: 94,
        summary: "Transport recovered cleanly",
        short: "Recovered",
        reasons: [],
        gaps: [],
      }));
    });

    let applyActive = false;
    const applyListeners = new Set<(busy: boolean) => void>();
    const setApplyActive = (busy: boolean) => {
      applyActive = busy;
      for (const listener of [...applyListeners]) listener(busy);
    };
    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
      isApplyActive: () => applyActive,
      onApplyActivityChange: (listener) => {
        applyListeners.add(listener);
        return () => {
          applyListeners.delete(listener);
        };
      },
    });
    runners.push(runner);

    // Start background fit -> attempt 0 hits real transport HTTP 429 (Retry-After: 10s).
    const pass = runner.scoreUnscored();
    await vi.advanceTimersByTimeAsync(100);
    expect(sharedFetch).toHaveBeenCalledTimes(1);

    // Apply starts 100ms into transport's 10s retry wait -> Fit yields out of transport immediately!
    setApplyActive(true);
    expect(await pass).toBe(0);
    expect(runner.status().fitRunning).toBe(false);
    expect(runner.status().fitError).toBeNull();
    expect(sharedFetch).toHaveBeenCalledTimes(1);

    // Apply runs on the exact same shared route after cooldown -> zero Fit retries compete for the slot!
    const applyCall = aiClient.chatWithTools(
      [{ role: "user", content: "apply-call" }],
      [],
      { reasoningTask: "apply" },
    );
    await vi.advanceTimersByTimeAsync(10_200);
    const applyReply = await applyCall;
    expect(applyReply.content).toContain("apply-call");
    expect(observedTags).toEqual(["fit-call", "apply-call"]);

    // Apply drains -> Fit automatically resumes and scores jobA cleanly!
    setApplyActive(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(store.getJob(jobA)).toMatchObject({ fitScore: 94, fitStale: false });
    expect(observedTags).toEqual(["fit-call", "apply-call", "fit-call"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Apply worker triggered synchronously during a background Fit store write never inherits Fit's yield scope", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nestor-fit-als-isolation-"));
  tempDirs.push(dir);
  const importedPath = path.join(dir, "imported.txt");
  writeFileSync(importedPath, "Synthetic base resume text");
  const pdfPath = path.join(dir, "resume.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4 Synthetic resume");
  writeFileSync(pdfPath, pdfBytes);
  const pdfSha = createHash("sha256").update(pdfBytes).digest("hex");

  const store = openJobStore(":memory:");
  stores.push(store);
  const resumes = createResumeStore(store);
  const applications = createApplicationStore(store);
  const context = createTestContext();
  const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
  store.syncFitContext(fingerprint, scoringFingerprint);

  const [applyJobId, fitJobId] = store.saveFoundJobs({
    searchId: null,
    jobs: [
      makeFoundJob(1, { company: "Isolation Co" }),
      makeFoundJob(2, { company: "Fit Only Co" }),
    ],
  }).added as [number, number];
  store.setFit([
    { id: applyJobId, score: 85, summary: "Ready", reasons: [], gaps: [] },
  ]);
  store.setStage([applyJobId], "shortlisted");
  resumes.startWriting(applyJobId, "original");
  resumes.finishWriting(applyJobId, null);
  resumes.approve(applyJobId, null);
  expect(store.unscoredJobIds(10)).toEqual([fitJobId]);

  const sharedFetch = vi.fn(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "apply-ok" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ),
  );

  vi.stubGlobal("fetch", sharedFetch);
  try {
    const aiClient = createOpenAiCompatibleJobFinderAiClient({
      baseUrl: "https://als-isolation.example.test/v1",
      apiKey: "synthetic-test-key",
      model: "synthetic-model",
      streaming: false,
    });

    const applyReplies: string[] = [];
    const executeApplicationFlow = vi.fn<
      NonNullable<BrowserSessionRuntime["executeApplicationFlow"]>
    >(async () => {
      const reply = await aiClient.chatWithTools(
        [{ role: "user", content: "apply-turn" }],
        [],
        { reasoningTask: "apply" },
      );
      applyReplies.push(reply.content ?? "");
      return ApplyExecutionResultSchema.parse({
        state: "ready",
        summary: "Ready",
        detail: "Filled",
        submittedAt: null,
        outcome: null,
        nextActionLabel: "Open form",
      });
    });
    const browser = {
      executeApplicationFlow,
      openSession: vi.fn(() => Promise.resolve({})),
      focusApplicationPageBinding: vi.fn(() => Promise.resolve(false)),
      focusRetainedApplicationPage: vi.fn(() => Promise.resolve(false)),
      readApplicationPageBinding: vi.fn(() => Promise.resolve(null)),
      reloadApplicationPageBinding: vi.fn(() => Promise.resolve()),
      transferApplicationPageBinding: vi.fn(() => Promise.resolve(true)),
      handApplicationPageToPerson: vi.fn(() => Promise.resolve({ ok: true })),
      releaseApplicationPageBinding: vi.fn(() => Promise.resolve()),
      readApplicationPageWithPerson: vi.fn(() => Promise.resolve(null)),
    };
    const seed = createSeed();
    seed.profile.baseResume.storagePath = importedPath;
    seed.profile.baseResume.sha256 = createHash("sha256")
      .update("Synthetic base resume text")
      .digest("hex");

    const onError = vi.fn();
    let allowApply = false;
    const applicationService = createApplicationService({
      jobs: store,
      applications,
      browser: browser as unknown as BrowserSessionRuntime,
      aiClient,
      documentManager: {
        renderResumeArtifact: () =>
          Promise.resolve({
            fileName: "resume.pdf",
            storagePath: pdfPath,
            format: "pdf",
            sha256: pdfSha,
          }),
      } as unknown as Parameters<
        typeof createApplicationService
      >[0]["documentManager"],
      authorityRepository: createSendGuards(store),
      readInputs: () =>
        Promise.resolve({
          profile: seed.profile,
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      isPaused: () => Promise.resolve(!allowApply),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: () => Promise.resolve(null),
      concurrency: 1,
      onError,
    });
    services.push(applicationService);
    await applicationService.start();

    // Queue applyJobId while paused so Apply waits until onBatch unpauses and
    // triggers a synchronous store.onChange -> applicationService.wake() during Fit's store.setFit!
    applications.applyJobs({ selection: { ids: [applyJobId] } });
    const unsubWake = store.onChange((change) => {
      if (change.cause === "fit" && allowApply) {
        applicationService.wake();
      }
    });

    const { engine, fitJobs } = createMockEngine();
    fitJobs.mockImplementation(async ({ jobs, onBatch }) => {
      // Unpause right before onBatch triggers store.setFit -> synchronous store.onChange -> ApplicationService.wake().
      allowApply = true;
      const updates: JobFitUpdate[] = jobs.map((job) => ({
        id: job.id,
        score: 88,
        summary: "Good fit",
        short: "Good fit",
        reasons: [],
        gaps: [],
      }));
      await onBatch?.(updates);
      return updates;
    });

    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
      isApplyActive: () => applicationService.isActive(),
      onApplyActivityChange: (listener) =>
        applicationService.onActivityChange(listener),
    });
    runners.push(runner);

    expect(await runner.scoreUnscored()).toBe(1);
    await vi.waitFor(() =>
      expect(executeApplicationFlow).toHaveBeenCalledTimes(1),
    );
    await vi.waitFor(() => expect(applyReplies).toEqual(["apply-ok"]));
    expect(onError).not.toHaveBeenCalled();
    expect(sharedFetch).toHaveBeenCalledTimes(1);
    unsubWake();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("runner.stop() prevents a provider-waiting Fit batch from making its first HTTP request after Stop", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const store = openJobStore(":memory:");
  stores.push(store);
  const context = createTestContext();
  const { fingerprint, scoringFingerprint } = fitContextFingerprints(context);
  store.syncFitContext(fingerprint, scoringFingerprint);

  store.saveFoundJobs({
    searchId: null,
    jobs: [makeFoundJob(1, { company: "Stop Wait Co" })],
  });

  const observedTags: string[] = [];
  const sharedFetch = vi.fn(
    (_url: string | URL | Request, init?: RequestInit) => {
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      const body = JSON.parse(rawBody) as {
        messages?: { content?: string }[];
      };
      const tag = body.messages?.[0]?.content ?? "";
      observedTags.push(tag);
      if (tag === "prime-cooldown") {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: "rate limited" } }), {
            status: 429,
            headers: {
              "content-type": "application/json",
              "retry-after": "15",
            },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: `ok:${tag}` } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  );

  vi.stubGlobal("fetch", sharedFetch);
  try {
    const aiClient = createOpenAiCompatibleJobFinderAiClient({
      baseUrl: "https://stop-prewait.example.test/v1",
      apiKey: "synthetic-test-key",
      model: "synthetic-model",
      streaming: false,
    });

    // Prime a 15-second cooldown on the shared ProviderRoute (then cancel the priming caller).
    const primeAbort = new AbortController();
    const prime = aiClient
      .chatWithTools([{ role: "user", content: "prime-cooldown" }], [], {
        reasoningTask: "apply",
        signal: primeAbort.signal,
      })
      .catch(() => undefined);
    await vi.advanceTimersByTimeAsync(50);
    expect(observedTags).toEqual(["prime-cooldown"]);
    primeAbort.abort();
    await prime;

    const { engine, fitJobs } = createMockEngine();
    fitJobs.mockImplementation(async ({ jobs, signal }) => {
      await aiClient.chatWithTools(
        [{ role: "user", content: "fit-first-http" }],
        [],
        { reasoningTask: "fit_batch", ...(signal ? { signal } : {}) },
      );
      return jobs.map((job) => ({
        id: job.id,
        score: 85,
        summary: "Scored",
        short: "Scored",
        reasons: [],
        gaps: [],
      }));
    });

    const runner = createJobSearchRunner({
      store,
      engine,
      readContext: () => Promise.resolve(context),
    });
    runners.push(runner);

    // Start background fit while the route is in 15s cooldown -> Fit sits in pre-attempt wait with 0 HTTP calls yet.
    const pass = runner.scoreUnscored();
    await vi.advanceTimersByTimeAsync(100);
    expect(fitJobs).toHaveBeenCalledTimes(1);
    expect(observedTags).toEqual(["prime-cooldown"]);

    // User presses Stop BEFORE Fit's first HTTP call fires -> Fit must yield immediately and NEVER send HTTP after Stop!
    runner.stop();
    expect(await pass).toBe(0);
    expect(runner.status().fitRunning).toBe(false);

    // Advance well past the 15s cooldown -> ZERO Fit HTTP requests fired!
    await vi.advanceTimersByTimeAsync(20_000);
    expect(observedTags).toEqual(["prime-cooldown"]);
  } finally {
    vi.unstubAllGlobals();
  }
});
