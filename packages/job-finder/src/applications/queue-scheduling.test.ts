import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import {
  createApplicationPreparationScheduler,
  type BrowserSessionRuntime,
  type ExecuteApplicationFlowInput,
} from "@nestor/browser-runtime";
import {
  ApplyExecutionResultSchema,
  type ApplyExecutionResult,
  type FoundJob,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createResumeStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSeed } from "../test-fixtures";
import {
  createApplicationService,
  type ApplicationServiceDeps,
} from "./application-service";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()?.();
  }
});

interface PendingExecution {
  jobId: number;
  url: string;
  input: ExecuteApplicationFlowInput;
  resolve: (result?: ApplyExecutionResult) => void;
}

function readyResult(url: string): ApplyExecutionResult {
  return ApplyExecutionResultSchema.parse({
    state: "ready",
    summary: "Prepared",
    detail: "Prepared",
    submittedAt: null,
    outcome: null,
    nextActionLabel: "Open form",
    replay: {
      lastUrl: url,
    },
  });
}

function pausedQuestionResult(
  url: string,
  questionId: string,
  prompt: string,
): ApplyExecutionResult {
  const now = new Date().toISOString();
  return ApplyExecutionResultSchema.parse({
    state: "paused",
    summary: "Needs answer",
    detail: "Needs answer",
    submittedAt: null,
    outcome: null,
    nextActionLabel: "Open form",
    questions: [
      {
        id: questionId,
        prompt,
        answerControlType: "radio",
        answerOptions: ["Yes", "No"],
        isRequired: true,
        detectedAt: now,
      },
    ],
    replay: {
      lastUrl: url,
    },
  });
}

async function createQueueHarness(options: {
  jobs: Array<{ title: string; company: string; url: string; applyUrl?: string }>;
  concurrency?: number;
  useRealScheduler?: boolean;
}) {
  const dir = await mkdtemp(path.join(tmpdir(), "nestor-queue-sched-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const imported = path.join(dir, "imported.txt");
  await writeFile(imported, "Synthetic imported resume");
  const pdfPath = path.join(dir, "resume.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4 Synthetic");
  await writeFile(pdfPath, pdfBytes);
  const pdfSha256 = createHash("sha256").update(pdfBytes).digest("hex");

  const jobs = openJobStore(":memory:");
  cleanups.push(() => jobs.close());
  const resumes = createResumeStore(jobs);
  const applications = createApplicationStore(jobs);
  const guards = createSendGuards(jobs);
  const seed = createSeed();
  seed.profile.baseResume.storagePath = imported;
  seed.profile.baseResume.sha256 = createHash("sha256")
    .update("Synthetic imported resume")
    .digest("hex");

  const ids = jobs.saveFoundJobs({
    searchId: null,
    jobs: options.jobs.map(
      (entry, index): FoundJob => ({
        title: entry.title,
        company: entry.company,
        location: "Remote",
        workModes: ["remote"],
        url: entry.url,
        applyUrl: entry.applyUrl ?? entry.url,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: `job-${index}`,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic posting",
      }),
    ),
  }).added;
  jobs.setStage(ids, "shortlisted");
  for (const id of ids) {
    resumes.startWriting(id, "original");
    resumes.finishWriting(id, null);
    resumes.approve(id, null);
  }

  const concurrency = options.concurrency ?? 4;
  const scheduler = options.useRealScheduler
    ? createApplicationPreparationScheduler(concurrency)
    : null;
  const pending: PendingExecution[] = [];
  const startedJobIds: number[] = [];

  const execute = vi.fn(
    async (
      _source: "target_site",
      input: ExecuteApplicationFlowInput,
      execOptions?: { signal?: AbortSignal },
    ) => {
      const requestedUrl =
        input.startingUrl ?? input.job.applicationUrl ?? input.job.canonicalUrl;
      const lease = scheduler
        ? await scheduler.acquire(
            requestedUrl,
            execOptions?.signal,
            "normal",
            input.onApplicationSiteKeyChange,
          )
        : null;
      const jobId = Number(input.job.id);
      startedJobIds.push(jobId);
      try {
        return await new Promise<ApplyExecutionResult>((resolve, reject) => {
          const onAbort = () =>
            reject(
              execOptions?.signal?.reason instanceof Error
                ? execOptions.signal.reason
                : new DOMException("Aborted", "AbortError"),
            );
          if (execOptions?.signal?.aborted) {
            onAbort();
            return;
          }
          execOptions?.signal?.addEventListener("abort", onAbort, { once: true });
          pending.push({
            jobId,
            url: requestedUrl,
            input,
            resolve: (result) => {
              execOptions?.signal?.removeEventListener("abort", onAbort);
              resolve(result ?? readyResult(requestedUrl));
            },
          });
        });
      } finally {
        lease?.release();
      }
    },
  );

  const browser: BrowserSessionRuntime = {
    getSessionState: vi.fn().mockResolvedValue({
      source: "target_site",
      status: "ready",
      label: "Browser ready",
      detail: "Browser ready",
      updatedAt: new Date().toISOString(),
    }),
    openSession: vi.fn(),
    closeSession: vi.fn(),
    runDiscovery: vi.fn(),
    executeEasyApply: vi.fn(),
    executeApplicationFlow: execute,
    ...(scheduler
      ? {
          applicationSitePausedUntil: (url: string) =>
            scheduler.pausedUntil(url),
        }
      : {}),
    hasApplicationPageBinding: vi.fn().mockResolvedValue(false),
    handApplicationPageToPerson: vi.fn().mockResolvedValue(undefined),
    releaseApplicationPageBinding: vi.fn().mockResolvedValue(undefined),
  };

  const deps: ApplicationServiceDeps = {
    jobs,
    applications,
    authorityRepository: guards,
    browser,
    aiClient: createDeterministicJobFinderAiClient(),
    documentManager: {
      renderResumeArtifact: vi.fn().mockResolvedValue({
        fileName: "resume.pdf",
        storagePath: pdfPath,
        format: "pdf" as const,
        sha256: pdfSha256,
      }),
    } as unknown as ApplicationServiceDeps["documentManager"],
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        settings: seed.settings,
        searchPreferences: seed.searchPreferences,
      }),
    authorizeSending: vi.fn().mockResolvedValue(null),
    isPaused: () => Promise.resolve(false),
    isHoldingCurrent: () => Promise.resolve(false),
    concurrency,
    onError: vi.fn(),
  };

  const service = createApplicationService(deps);
  cleanups.push(() => service.stop());

  return {
    jobs,
    applications,
    browser,
    service,
    ids,
    execute,
    pending,
    startedJobIds,
    scheduler,
    deps,
  };
}

describe("application queue site scheduling and active/queued status", () => {
  it("reserves a repost across boards while a different opening at the same employer runs", async () => {
    const h = await createQueueHarness({
      concurrency: 2,
      useRealScheduler: true,
      jobs: [
        {
          title: "Senior Frontend Engineer",
          company: "Northwind",
          url: "https://first.test/jobs/1",
        },
        {
          title: "Senior  FRONTEND Engineer",
          company: "Northwind LLC",
          url: "https://second.test/jobs/2",
        },
        {
          title: "Staff Platform Engineer",
          company: "Northwind",
          url: "https://third.test/jobs/3",
        },
      ],
    });
    expect(h.ids).toHaveLength(3);
    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } });
    await vi.waitFor(() => expect(h.pending).toHaveLength(2));
    expect(h.applications.forJobs(h.ids)).toMatchObject([
      { state: "running", attempt: 1 },
      { state: "queued", attempt: 0 },
      { state: "running", attempt: 1 },
    ]);
    const first = h.pending.find((p) => p.jobId === h.ids[0])!;
    first.resolve();
    await vi.waitFor(() => expect(h.startedJobIds[2]).toBe(h.ids[1]));
    for (const p of h.pending) if (p !== first) p.resolve();
    await vi.waitFor(() =>
      expect(
        h.applications.forJobs(h.ids).every((r) => r.state === "ready"),
      ).toBe(true),
    );
  });

  it.each(["listing", "apply"])(
    "keeps the original %s URL reserved after redirecting to a different site",
    async (kind) => {
      const h = await createQueueHarness({
        concurrency: 2,
        jobs: [
          {
            title: "Role A",
            company: "Northwind",
            url: "https://first.test/jobs/1",
          },
          {
            title: "Role B",
            company: "Northwind",
            url: "https://second.test/jobs/2",
          },
          {
            title: "Role C",
            company: "Northwind",
            url: "https://third.test/jobs/3",
          },
        ],
      });
      // A shared destination discovered after the listings were saved.
      const update = h.jobs.sql(
        kind === "apply"
          ? "UPDATE jobs SET apply_url=? WHERE id=?"
          : "UPDATE jobs SET url=? WHERE id=?",
      );
      update.run("https://forms.test/openings/17", h.ids[0]!);
      update.run("https://forms.test/openings/17?utm_source=other", h.ids[1]!);
      await h.service.start();
      h.applications.applyJobs({ selection: { ids: [h.ids[0]!] } });
      await vi.waitFor(() => expect(h.pending).toHaveLength(1));
      h.pending[0]!.input.onApplicationSiteKeyChange?.("redirect.test");
      h.applications.applyJobs({ selection: { ids: h.ids.slice(1) } });
      await vi.waitFor(() => expect(h.pending).toHaveLength(2));
      expect(h.startedJobIds).toEqual([h.ids[0], h.ids[2]]);
      h.pending.shift()!.resolve();
      await vi.waitFor(() => expect(h.startedJobIds[2]).toBe(h.ids[1]));
      for (const p of h.pending) p.resolve();
      await vi.waitFor(() =>
        expect(
          h.applications.forJobs(h.ids).every((r) => r.state === "ready"),
        ).toBe(true),
      );
    },
  );

  it("never reloads parked forms to route an idle wake or a new claim", async () => {
    const h = await createQueueHarness({
      useRealScheduler: true,
      jobs: Array.from({ length: 148 }, (_, i) => ({
        title: `Position ${i}`,
        company: `Workplace ${i}`,
        url: `https://company-${i}.test/jobs/1`,
      })),
    });
    const parked = h.ids.slice(1);
    h.applications.applyJobs({ selection: { ids: parked } });
    h.jobs.sql("UPDATE applications SET state='needs_you', attempt=1").run();
    await h.service.start();
    const readWork = vi.spyOn(h.applications, "getWork");
    const readJob = vi.spyOn(h.jobs, "getJob");
    const readInputs = vi.spyOn(h.deps, "readInputs");
    const idle = vi.spyOn(h.applications, "hasClaimableWork");
    h.service.wake();
    await vi.waitFor(() => expect(idle).toHaveBeenCalled());
    expect(readInputs).not.toHaveBeenCalled();
    expect(readWork).not.toHaveBeenCalled();
    expect(readJob).not.toHaveBeenCalled();

    h.applications.applyJobs({ selection: { ids: [h.ids[0]!] } });
    await vi.waitFor(() => expect(h.pending).toHaveLength(1));
    expect(h.pending[0]!.jobId).toBe(h.ids[0]);
    const parkedIds = new Set(h.applications.forJobs(parked).map((row) => row.id));
    expect(readWork.mock.calls.some(([id]) => parkedIds.has(id))).toBe(false);
    expect(readJob.mock.calls.some(([id]) => parked.includes(id))).toBe(false);
    h.pending.shift()!.resolve();
    await vi.waitFor(() => expect(h.applications.forJobs([h.ids[0]!])[0]?.state).toBe("ready"));
  });

  it("keeps same-site siblings queued (not falsely running) and executes them strictly FIFO", async () => {
    const origin = "http://127.0.0.1:54021";
    const h = await createQueueHarness({
      concurrency: 4,
      useRealScheduler: true,
      jobs: [
        { title: "Role 1", company: "Star Studio", url: `${origin}/form/question` },
        { title: "Role 2", company: "Faraday Support", url: `${origin}/form/question2` },
        { title: "Role 3", company: "Inkwell", url: `${origin}/form/office` },
        { title: "Role 4", company: "Hatch Studio", url: `${origin}/form/office2` },
        { title: "Role 5", company: "Rosa Software", url: `${origin}/form/prior` },
        { title: "Role 6", company: "Meadow Software", url: `${origin}/form/prior2` },
      ],
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } });

    await vi.waitFor(() => expect(h.pending).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 40));

    // Only Star Studio is running ("Filling in the form"); Inkwell, Hatch, etc.
    // stay queued ("Waiting to apply") with attempt=0 until their turn opens.
    expect(h.execute).toHaveBeenCalledTimes(1);
    const statesAtStart = h.applications
      .forJobs(h.ids)
      .map((row) => ({ jobId: row.jobId, state: row.state, attempt: row.attempt }));
    expect(statesAtStart).toEqual([
      { jobId: h.ids[0]!, state: "running", attempt: 1 },
      { jobId: h.ids[1]!, state: "queued", attempt: 0 },
      { jobId: h.ids[2]!, state: "queued", attempt: 0 },
      { jobId: h.ids[3]!, state: "queued", attempt: 0 },
      { jobId: h.ids[4]!, state: "queued", attempt: 0 },
      { jobId: h.ids[5]!, state: "queued", attempt: 0 },
    ]);

    // Finish each job one at a time and verify strict FIFO order.
    for (let i = 0; i < h.ids.length; i += 1) {
      await vi.waitFor(() => expect(h.pending).toHaveLength(1));
      const current = h.pending.shift()!;
      expect(current.jobId).toBe(h.ids[i]!);
      current.resolve();
    }

    await vi.waitFor(() => {
      const states = h.applications.forJobs(h.ids).map((r) => r.state);
      expect(states.every((s) => s === "ready")).toBe(true);
    });
    expect(h.startedJobIds).toEqual(h.ids);
  });

  it("does not head-of-line block other sites when earlier queued jobs share one site", async () => {
    const h = await createQueueHarness({
      concurrency: 4,
      useRealScheduler: true,
      jobs: [
        { title: "Acme 1", company: "Acme", url: "https://careers.acme.test/jobs/1" },
        { title: "Acme 2", company: "Acme", url: "https://careers.acme.test/jobs/2" },
        { title: "Acme 3", company: "Acme", url: "https://careers.acme.test/jobs/3" },
        { title: "Acme 4", company: "Acme", url: "https://careers.acme.test/jobs/4" },
        { title: "Beta 1", company: "Beta", url: "https://careers.beta.test/jobs/1" },
        { title: "Gamma 1", company: "Gamma", url: "https://careers.gamma.test/jobs/1" },
      ],
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } });

    // Acme 1, Beta 1, and Gamma 1 must all start in parallel immediately,
    // while Acme 2..4 remain queued waiting on Acme's site slot.
    await vi.waitFor(() => expect(h.pending).toHaveLength(3));
    await new Promise((resolve) => setTimeout(resolve, 40));

    // Independent sites can reach the browser in any order. FIFO applies
    // to Acme's shared slot, which the assertions below exercise.
    expect(new Set(h.pending.map((p) => p.jobId))).toEqual(
      new Set([h.ids[0]!, h.ids[4]!, h.ids[5]!]),
    );
    const rows = h.applications.forJobs(h.ids);
    expect(rows.map((r) => r.state)).toEqual([
      "running",
      "queued",
      "queued",
      "queued",
      "running",
      "running",
    ]);

    // Beta and Gamma can finish even while Acme 1 is still stalled/open.
    const beta = h.pending.find((p) => p.jobId === h.ids[4]!)!;
    const gamma = h.pending.find((p) => p.jobId === h.ids[5]!)!;
    h.pending.splice(h.pending.indexOf(beta), 1);
    h.pending.splice(h.pending.indexOf(gamma), 1);
    beta.resolve();
    gamma.resolve();

    await vi.waitFor(() => {
      const states = h.applications.forJobs([h.ids[4]!, h.ids[5]!]).map((r) => r.state);
      expect(states).toEqual(["ready", "ready"]);
    });

    // Acme 2..4 must still stay queued until Acme 1 finishes.
    expect(
      h.applications.forJobs([h.ids[1]!, h.ids[2]!, h.ids[3]!]).map((r) => r.state),
    ).toEqual(["queued", "queued", "queued"]);

    // Releasing Acme 1 immediately starts Acme 2 (and leaves 3, 4 queued).
    const acme1 = h.pending.shift()!;
    acme1.resolve();
    await vi.waitFor(() => expect(h.pending).toHaveLength(1));
    expect(h.pending[0]!.jobId).toBe(h.ids[1]!);
    expect(
      h.applications.forJobs([h.ids[1]!, h.ids[2]!, h.ids[3]!]).map((r) => r.state),
    ).toEqual(["running", "queued", "queued"]);

    while (h.pending.length) {
      h.pending.shift()!.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await vi.waitFor(() => {
      expect(
        h.applications.forJobs(h.ids).every((r) => r.state === "ready"),
      ).toBe(true);
    });
  });

  it("releases the old site immediately and reserves the destination site on a cross-site redirect", async () => {
    const h = await createQueueHarness({
      concurrency: 4,
      useRealScheduler: false,
      jobs: [
        { title: "Board 1", company: "Board", url: "https://board.example.test/jobs/1" },
        { title: "Board 2", company: "Board", url: "https://board.example.test/jobs/2" },
        { title: "ATS 1", company: "ATS", url: "https://ats.example.test/acme/jobs/1" },
      ],
    });

    await h.service.start();
    // Queue Board 1 and Board 2 first.
    h.applications.applyJobs({ selection: { ids: [h.ids[0]!, h.ids[1]!] } });
    await vi.waitFor(() => expect(h.pending).toHaveLength(1));
    expect(h.pending[0]!.jobId).toBe(h.ids[0]!);
    expect(h.applications.forJobs([h.ids[1]!])[0]!.state).toBe("queued");

    // Board 1 redirects onto ats.example.test/acme mid-run.
    h.pending[0]!.input.onApplicationSiteKeyChange?.("ats.example.test/acme");

    // Board 2 should start immediately since board.example.test was freed.
    await vi.waitFor(() => expect(h.pending).toHaveLength(2));
    expect(h.pending[1]!.jobId).toBe(h.ids[1]!);

    // Queueing ATS 1 now must wait because Board 1 currently owns ats.example.test/acme.
    h.applications.applyJobs({ selection: { ids: [h.ids[2]!] } });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(h.applications.forJobs([h.ids[2]!])[0]!.state).toBe("queued");
    expect(h.pending).toHaveLength(2);

    // Finishing Board 1 frees ats.example.test/acme and immediately starts ATS 1.
    const board1 = h.pending.shift()!;
    board1.resolve();
    await vi.waitFor(() =>
      expect(h.applications.forJobs([h.ids[2]!])[0]!.state).toBe("running"),
    );

    while (h.pending.length) h.pending.shift()!.resolve();
    await vi.waitFor(() => {
      expect(
        h.applications.forJobs(h.ids).every((r) => r.state === "ready"),
      ).toBe(true);
    });
  });

  it("defers a rate-limited site without claiming it as running and resumes when its cooldown expires", async () => {
    const h = await createQueueHarness({
      concurrency: 2,
      useRealScheduler: true,
      jobs: [
        { title: "Limited", company: "LimitedCo", url: "https://limited.example.test/jobs/1" },
        { title: "Other", company: "OtherCo", url: "https://other.example.test/jobs/1" },
      ],
    });

    // Record a short 120ms Retry-After on limited.example.test.
    h.scheduler!.recordResponse("https://limited.example.test/jobs/1", 429, "0.12");

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } });

    // OtherCo starts immediately while LimitedCo stays queued during its cooldown.
    await vi.waitFor(() => expect(h.pending).toHaveLength(1));
    expect(h.pending[0]!.jobId).toBe(h.ids[1]!);
    expect(h.applications.forJobs([h.ids[0]!])[0]!.state).toBe("queued");
    expect(h.applications.forJobs([h.ids[0]!])[0]!.attempt).toBe(0);

    // Once the 120ms cooldown expires, LimitedCo wakes and starts automatically.
    await vi.waitFor(
      () => {
        expect(h.applications.forJobs([h.ids[0]!])[0]!.state).toBe("running");
        // Claim precedes browser preparation. Wait for its resolver before
        // draining the queue, or the newly started run can be left pending.
        expect(h.pending).toHaveLength(2);
      },
      { timeout: 2_000 },
    );

    while (h.pending.length) h.pending.shift()!.resolve();
    await vi.waitFor(() => {
      expect(
        h.applications.forJobs(h.ids).every((r) => r.state === "ready"),
      ).toBe(true);
    });
  });

  it("serializes same-site continuations after answering a shared Needs you question", async () => {
    const origin = "http://127.0.0.1:54022";
    const h = await createQueueHarness({
      concurrency: 4,
      useRealScheduler: true,
      jobs: [
        { title: "Q1", company: "Star Studio", url: `${origin}/form/question` },
        { title: "Q2", company: "Faraday Support", url: `${origin}/form/question2` },
      ],
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } });

    // Attempt 1 pauses both on the same question (one at a time).
    await vi.waitFor(() => expect(h.pending).toHaveLength(1));
    const first = h.pending.shift()!;
    first.resolve(
      pausedQuestionResult(first.url, "cert", "What is your Portuguese certificate level?"),
    );

    await vi.waitFor(() => expect(h.pending).toHaveLength(1));
    const second = h.pending.shift()!;
    second.resolve(
      pausedQuestionResult(second.url, "cert", "What is your Portuguese certificate level?"),
    );

    await vi.waitFor(() =>
      expect(
        h.applications.forJobs(h.ids).every((r) => r.state === "needs_you"),
      ).toBe(true),
    );

    // Answer the shared question, which requeues both applications.
    const task = h.applications.needsYou.list().rows[0]!;
    h.applications.needsYou.answer({
      id: task.id,
      answer: "Yes",
      remember: true,
    });

    // Only attempt 2 of the first application starts; the second stays queued.
    await vi.waitFor(() => expect(h.pending).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(h.pending[0]!.jobId).toBe(h.ids[0]!);
    expect(h.applications.forJobs(h.ids).map((r) => ({ state: r.state, attempt: r.attempt }))).toEqual([
      { state: "running", attempt: 2 },
      { state: "queued", attempt: 1 },
    ]);

    h.pending.shift()!.resolve();
    await vi.waitFor(() => expect(h.pending).toHaveLength(1));
    expect(h.pending[0]!.jobId).toBe(h.ids[1]!);
    h.pending.shift()!.resolve();

    await vi.waitFor(() =>
      expect(h.applications.forJobs(h.ids).every((r) => r.state === "ready")).toBe(
        true,
      ),
    );
  });
});
