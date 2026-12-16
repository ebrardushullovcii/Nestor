import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  ApplyExecutionResultSchema,
  JobFilterSchema,
  ResumeDraftSchema,
  type ApplicationAuthorityEnvelope,
  type FoundJob,
} from "@nestor/contracts";
import { createHash } from "node:crypto";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createPreferencesStore,
  createProfileStore,
  createResumeStore,
  createSendGuards,
  openJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { RESUME_WRITER_VERSION } from "../resumes/write-resume";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createResumeService } from "../resumes/resume-service";
import { createSeed } from "../test-fixtures";
import { createDocumentManager } from "../test-runtimes";
import { createApplicationService } from "./application-service";

const stores: JobStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function makeFoundJob(n: number): FoundJob {
  return {
    title: `TypeScript Engineer ${n}`,
    company: `Synthetic Co ${n}`,
    location: "Remote",
    workModes: ["remote"],
    url: `https://synthetic.test/jobs/${n}`,
    applyUrl: `https://synthetic.test/jobs/${n}/apply`,
    sourceId: "synthetic",
    sourceLabel: "Synthetic Board",
    sourceJobId: String(n),
    facts: { fullListingRead: true },
    postedAt: null,
    salaryText: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    seniority: null,
    employmentType: null,
    summary: null,
    description:
      "Build full-stack TypeScript web apps with Next.js and NestJS APIs.",
  };
}

describe("Aggressive exact-draft approval in resume-service and application-service", () => {
  it("enforces exact updatedAt matching on resume-service approve", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-aggressive-approve-"));
    dirs.push(dir);
    const store = openJobStore(path.join(dir, "jobs.sqlite"));
    stores.push(store);
    const resumes = createResumeStore(store);
    const seed = createSeed();
    const documentManager = createDocumentManager();

    const [jobId] = store.saveFoundJobs({
      searchId: null,
      jobs: [makeFoundJob(1)],
    }).ids;
    store.setStage([jobId!], "shortlisted");
    resumes.startWriting(jobId!, "aggressive");
    const draft = ResumeDraftSchema.parse({
      id: "draft-agg-1",
      jobId: String(jobId),
      status: "draft",
      templateId: "classic_ats",
      createdAt: "2026-12-13T10:00:00.000Z",
      updatedAt: "2026-12-13T10:00:00.000Z",
    });
    resumes.finishWriting(jobId!, draft);
    const stored = resumes.get(jobId!)!;

    const service = createResumeService({
      store,
      aiClient: createDeterministicJobFinderAiClient(),
      documentManager,
      readInputs: () =>
        Promise.resolve({
          profile: seed.profile,
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
    });

    await expect(service.approve(jobId!)).rejects.toThrow(
      /exact draft you reviewed/i,
    );
    await expect(
      service.approve(jobId!, "stale-updated-at"),
    ).rejects.toThrow(/changed since approval started/i);
    expect(resumes.get(jobId!)?.approvedAt).toBeNull();

    const approved = await service.approve(jobId!, stored.updatedAt);
    expect(approved.approvedAt).toBeTruthy();
    expect(approved.pdfPath).toBeTruthy();
    expect(resumes.get(jobId!)?.approvedAt).toBe(approved.approvedAt);
  });

  it("refuses to claim or launch a queued Aggressive application if the draft is edited after queueing", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-aggressive-apply-"));
    dirs.push(dir);
    const store = openJobStore(path.join(dir, "jobs.sqlite"));
    stores.push(store);
    const resumes = createResumeStore(store);
    const applications = createApplicationStore(store);
    const guards = createSendGuards(store);
    const preferences = createPreferencesStore(store);
    const profileStore = createProfileStore(store);
    const seed = createSeed();
    const documentManager = createDocumentManager();

    const pdfPath = path.join(dir, "approved-aggressive.pdf");
    writeFileSync(pdfPath, "%PDF-1.4\nsynthetic\n");
    profileStore.patch({ fields: { fullName: seed.profile.fullName } });
    preferences.settings.patch({
      fields: {
        writeResumesOnShortlist: true,
        resumeApplicationMode: "tailored_per_job",
      },
    });
    preferences.goals.patch({ fields: { tailoringMode: "aggressive" } });

    const [aggressiveJobId, tailoredJobId] = store.saveFoundJobs({
      searchId: null,
      jobs: [makeFoundJob(101), makeFoundJob(102)],
    }).ids;
    store.setStage([aggressiveJobId!, tailoredJobId!], "shortlisted");

    const makeDraft = (id: number, tag: string) =>
      ResumeDraftSchema.parse({
        id: `draft-${id}-${tag}`,
        jobId: String(id),
        status: "draft",
        templateId: "classic_ats",
        createdAt: "2026-12-13T10:00:00.000Z",
        updatedAt: "2026-12-13T10:00:00.000Z",
      });

    resumes.startWriting(aggressiveJobId!, "aggressive");
    resumes.finishWriting(aggressiveJobId!, makeDraft(aggressiveJobId!, "v1"));
    resumes.startWriting(tailoredJobId!, "tailored");
    resumes.finishWriting(tailoredJobId!, makeDraft(tailoredJobId!, "v1"));

    // Unapproved Tailored queues normally; unapproved Aggressive skips with resume_approval_required.
    const initialQueue = applications.applyJobs({
      selection: { ids: [aggressiveJobId!, tailoredJobId!] },
    });
    expect(initialQueue.queued).toBe(1);
    expect(initialQueue.skipped).toEqual([
      expect.objectContaining({
        jobId: aggressiveJobId,
        reason: "resume_approval_required",
      }),
    ]);

    // Approve Aggressive -> queue it -> then edit the draft before Apply claims/runs it!
    const approved = resumes.approve(aggressiveJobId!, pdfPath, "a".repeat(64));
    expect(approved?.approvedAt).toBeTruthy();

    const queuedAggressive = applications.applyJobs({
      selection: { ids: [aggressiveJobId!] },
    });
    expect(queuedAggressive.queued).toBe(1);

    // Simulate editing the Aggressive draft while its application is queued.
    const edited = resumes.saveDraft(
      aggressiveJobId!,
      makeDraft(aggressiveJobId!, "v2-edited"),
      approved.updatedAt,
    );
    expect(edited.approvedAt).toBeNull();
    expect(resumes.get(aggressiveJobId!)?.approvedAt).toBeNull();

    const browserOpenSpy = vi.fn();
    const browser = {
      openPage: browserOpenSpy,
    } as unknown as BrowserSessionRuntime;

    const appService = createApplicationService({
      jobs: store,
      applications,
      browser,
      aiClient: createDeterministicJobFinderAiClient(),
      documentManager,
      authorityRepository: guards,
      readInputs: () =>
        Promise.resolve({
          profile: seed.profile,
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: () => Promise.resolve<ApplicationAuthorityEnvelope | null>(null),
    });

    // Ensure the Tailored row is marked done so only the now-unapproved Aggressive row is queued.
    const tailoredApp = applications.listWorkInState("queued", 10).find(
      (r) => r.jobId === tailoredJobId,
    );
    if (tailoredApp) {
      store
        .sql("UPDATE applications SET state='stopped' WHERE id=?")
        .run(tailoredApp.id);
    }

    // DB-level claimNext refuses to claim an unapproved Aggressive queued row.
    expect(applications.claimNext()).toBeNull();

    // Starting the service MUST NOT open a browser; it settles the invalidated
    // queued row cleanly as stopped (attempt=0) so Shortlisted unlocks recovery.
    await appService.start();
    await new Promise((resolve) => setTimeout(resolve, 60));
    appService.stop();

    expect(browserOpenSpy).not.toHaveBeenCalled();
    const aggApp = applications
      .listApplications()
      .rows.find((r) => r.jobId === aggressiveJobId);
    expect(aggApp?.attempt).toBe(0);
    expect(aggApp?.state).toBe("stopped");
    expect(aggApp?.error).toBe(AGGRESSIVE_APPROVAL_REQUIRED_ERROR);
    expect(
      resumes.statusCounts(JobFilterSchema.parse({ stage: "shortlisted" }))
        .needs_approval,
    ).toBe(1);
  });

  it("recovers other prepared applications when an attachment record is damaged", async () => {
    const jobs = openJobStore(":memory:");
    stores.push(jobs);
    const applications = createApplicationStore(jobs);
    const resumes = createResumeStore(jobs);
    const seed = createSeed();
    const onError = vi.fn();
    const executeApplicationFlow = vi.fn();
    const service = createApplicationService({
      jobs,
      applications,
      browser: {
        executeApplicationFlow,
        releaseApplicationPageBinding: () => Promise.resolve(),
        readApplicationPageBinding: () => Promise.resolve(null),
      } as unknown as BrowserSessionRuntime,
      aiClient: createDeterministicJobFinderAiClient(),
      documentManager: createDocumentManager(),
      authorityRepository: createSendGuards(jobs),
      readInputs: () => Promise.resolve({
        profile: seed.profile,
        settings: seed.settings,
        searchPreferences: seed.searchPreferences,
      }),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: () => Promise.resolve(null),
      onError,
    });
    const ids = jobs.saveFoundJobs({
      searchId: null,
      jobs: [makeFoundJob(210), makeFoundJob(211)],
    }).ids;
    jobs.setStage(ids, "shortlisted");
    for (const id of ids) {
      resumes.startWriting(id, "aggressive");
      resumes.finishWriting(id, ResumeDraftSchema.parse({
        id: `draft-${id}`, jobId: String(id), status: "draft",
        templateId: "classic_ats", writerVersion: RESUME_WRITER_VERSION,
        createdAt: "2026-12-13T10:00:00.000Z",
        updatedAt: "2026-12-13T10:00:00.000Z",
      }));
      resumes.approve(id, `/tmp/role-${id}.pdf`, "a".repeat(64));
    }
    applications.applyJobs({ selection: { ids } }, "confirm_before_submit");
    const rows = ids.map(() => applications.claimNext()!);
    for (const [index, row] of rows.entries()) {
      jobs.sql("UPDATE applications SET state='ready' WHERE id=?").run(row.id);
      jobs.sql(`INSERT INTO application_details
        (application_id, attempt, resume_artifact_json, profile_digest)
        VALUES (?, ?, ?, 'test')`).run(
        row.id, row.attempt, index === 0 ? '{"id":"damaged-private-record"}' : '{}',
      );
    }
    try {
      await service.start();
      expect(applications.getApplication(rows[0]!.id)).toMatchObject({
        state: "stopped",
        error: expect.stringContaining("Could not read the resume") as unknown,
      });
      expect(applications.getApplication(rows[1]!.id)).toMatchObject({
        state: "stopped", error: AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
      });
      expect(onError).toHaveBeenCalledTimes(1);
      expect(String(onError.mock.calls[0]?.[0])).not.toContain("damaged-private-record");
      expect(executeApplicationFlow).not.toHaveBeenCalled();
    } finally {
      service.stop();
    }
  });

  it("keeps a waiting question and its answer across restarts, then resumes only with the newly approved file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nestor-waiting-approval-"));
    dirs.push(dir);
    const dbPath = path.join(dir, "jobs.sqlite");
    const seed = createSeed();
    const executeApplicationFlow = vi.fn(() => Promise.resolve(
      ApplyExecutionResultSchema.parse({
        state: "ready",
        outcome: "ready_for_review",
        nextActionLabel: "Review and send",
        summary: "Filled form.",
        detail: "Ready for review.",
        submittedAt: null,
      }),
    ));
    const onError = vi.fn();
    const open = () => {
      const jobs = openJobStore(dbPath);
      const applications = createApplicationStore(jobs);
      const resumes = createResumeStore(jobs);
      const service = createApplicationService({
        jobs,
        applications,
        browser: {
          executeApplicationFlow,
          releaseApplicationPageBinding: () => Promise.resolve(),
          readApplicationPageBinding: () => Promise.resolve(null),
        } as unknown as BrowserSessionRuntime,
        aiClient: createDeterministicJobFinderAiClient(),
        documentManager: createDocumentManager(),
        authorityRepository: createSendGuards(jobs),
        readInputs: () => Promise.resolve({
          profile: seed.profile,
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
        isPaused: () => Promise.resolve(false),
        isHoldingCurrent: () => Promise.resolve(false),
        authorizeSending: () => Promise.resolve(null),
        onError,
      });
      return { jobs, applications, resumes, service };
    };
    const file = (tag: string) => {
      const name = path.join(dir, `${tag}.pdf`);
      const bytes = Buffer.from(`%PDF-1.4\n${tag}\n`);
      writeFileSync(name, bytes);
      return { name, hash: createHash("sha256").update(bytes).digest("hex") };
    };
    const first = file("first");
    const next = file("edited");
    let session = open();
    try {
      const jobId = session.jobs.saveFoundJobs({
        searchId: null,
        jobs: [makeFoundJob(202)],
      }).ids[0]!;
      session.jobs.setStage([jobId], "shortlisted");
      const draft = ResumeDraftSchema.parse({
        id: "waiting-approval",
        jobId: String(jobId),
        status: "draft",
        templateId: "classic_ats",
        writerVersion: RESUME_WRITER_VERSION,
        createdAt: "2026-12-13T10:00:00.000Z",
        updatedAt: "2026-12-13T10:00:00.000Z",
      });
      session.resumes.startWriting(jobId, "aggressive");
      session.resumes.finishWriting(jobId, draft);
      const approved = session.resumes.approve(jobId, first.name, first.hash);
      session.applications.applyJobs({ selection: { ids: [jobId] } }, "confirm_before_submit");
      const row = session.applications.claimNext()!;
      const prompt = "Can you come to the Lisbon office?";
      const question = session.applications.needsYou.request({
        applicationId: row.id, attempt: row.attempt, fieldKey: "office",
        key: "office", scope: {}, kind: "question", prompt,
        input: "choice", options: ["Yes", "No"], answerScope: "employer",
      });
      if (question.status !== "needs_you") throw new Error("Expected a waiting form");
      const edited = session.resumes.saveDraft(
        jobId, { ...draft, id: "edited-waiting-approval" }, approved.updatedAt,
      );
      session.jobs.close();
      session = open();
      await session.service.start();
      expect(session.applications.needsYou.details(question.task.id)?.task.prompt).toBe(prompt);
      expect(session.applications.getApplication(row.id)).toMatchObject({
        state: "needs_you", attempt: 1, resumeApprovalRequired: true,
      });
      expect(session.applications.needsYou.answer({
        id: question.task.id, answer: "Yes", remember: false,
      })).toMatchObject({ queued: 1 });
      expect(session.applications.claimNext()).toBeNull();
      session.service.stop();
      session.jobs.close();
      session = open();
      await session.service.start();
      expect(session.applications.getApplication(row.id)).toMatchObject({
        state: "queued", attempt: 1, resumeApprovalRequired: true,
      });
      expect(session.applications.claimNext()).toBeNull();
      expect(executeApplicationFlow).not.toHaveBeenCalled();
      const current = session.resumes.approve(jobId, next.name, next.hash, edited.updatedAt);
      await vi.waitFor(() => expect(session.applications.getApplication(row.id)).toMatchObject({
        state: "ready", attempt: 2,
      }));
      expect(executeApplicationFlow).toHaveBeenCalledTimes(1);
      expect(session.applications.getResumeArtifact(row.id, 2)).toMatchObject({
        sha256: next.hash,
        exportArtifactId: `job_resume:${jobId}:${current.approvedAt}:${next.hash}`,
      });
      expect(onError).not.toHaveBeenCalled();
    } finally {
      session.service.stop();
      session.jobs.close();
    }
  });

  it("aborts and stops a running Aggressive application on mid-run edit, blocks send, and recovers cleanly after re-approval", async () => {
    const dir = mkdtempSync(
      path.join(tmpdir(), "nestor-aggressive-edit-running-"),
    );
    dirs.push(dir);
    const store = openJobStore(path.join(dir, "jobs.sqlite"));
    stores.push(store);
    const resumes = createResumeStore(store);
    const applications = createApplicationStore(store);
    const guards = createSendGuards(store);
    const seed = createSeed();
    const documentManager = createDocumentManager();

    const pdf1Path = path.join(dir, "agg-v1.pdf");
    const pdf1Bytes = Buffer.from("%PDF-1.4\naggressive v1\n");
    writeFileSync(pdf1Path, pdf1Bytes);
    const pdf1Sha = createHash("sha256").update(pdf1Bytes).digest("hex");

    const pdf2Path = path.join(dir, "agg-v2.pdf");
    const pdf2Bytes = Buffer.from("%PDF-1.4\naggressive v2\n");
    writeFileSync(pdf2Path, pdf2Bytes);
    const pdf2Sha = createHash("sha256").update(pdf2Bytes).digest("hex");

    const [jobId] = store.saveFoundJobs({
      searchId: null,
      jobs: [makeFoundJob(201)],
    }).ids;
    store.setStage([jobId!], "shortlisted");

    const makeCurrentDraft = (tag: string) =>
      ResumeDraftSchema.parse({
        id: `draft-${jobId}-${tag}`,
        jobId: String(jobId),
        status: "draft",
        templateId: "classic_ats",
        writerVersion: RESUME_WRITER_VERSION,
        createdAt: "2026-12-13T10:00:00.000Z",
        updatedAt: "2026-12-13T10:00:00.000Z",
      });

    resumes.startWriting(jobId!, "aggressive");
    resumes.finishWriting(jobId!, makeCurrentDraft("v1"));
    const approvedV1 = resumes.approve(jobId!, pdf1Path, pdf1Sha);

    const releasePage = vi.fn(() => Promise.resolve());
    const finalActionSpy = vi.fn();
    let resolveFirstRun!: () => void;
    let firstSignal!: AbortSignal;
    let runCount = 0;
    const executeApplicationFlow = vi.fn(
      (
        _source: string,
        input: {
          resumeArtifact: { sha256?: string | null; approvedAt?: string | null };
        },
        options?: { signal?: AbortSignal },
      ) => {
        runCount += 1;
        if (runCount === 1) {
          const signal = options!.signal!;
          firstSignal = signal;
          return new Promise<ReturnType<typeof ApplyExecutionResultSchema.parse>>(
            (resolve, reject) => {
              signal.addEventListener(
                "abort",
                () =>
                  reject(
                    signal.reason instanceof Error
                      ? signal.reason
                      : new Error("aborted"),
                  ),
                { once: true },
              );
              resolveFirstRun = () =>
                resolve(
                  ApplyExecutionResultSchema.parse({
                    state: "ready",
                    outcome: "ready_for_review",
                    nextActionLabel: "Review and send",
                    summary: "Filled form.",
                    detail: "Ready for review.",
                    submittedAt: null,
                  }),
                );
            },
          );
        }
        return Promise.resolve(
          ApplyExecutionResultSchema.parse({
            state: "ready",
            outcome: "ready_for_review",
            nextActionLabel: "Review and send",
            summary: `Filled with ${input.resumeArtifact.sha256}`,
            detail: "Ready for review.",
            submittedAt: null,
          }),
        );
      },
    );

    const browser = {
      executeApplicationFlow,
      releaseApplicationPageBinding: releasePage,
      executeExactlyOneFinalAction: finalActionSpy,
      readApplicationPageBinding: vi.fn(() => Promise.resolve(null)),
    } as unknown as BrowserSessionRuntime;

    const onError = vi.fn();
    const appService = createApplicationService({
      jobs: store,
      applications,
      browser,
      aiClient: createDeterministicJobFinderAiClient(),
      documentManager,
      authorityRepository: guards,
      readInputs: () =>
        Promise.resolve({
          profile: seed.profile,
          settings: seed.settings,
          searchPreferences: seed.searchPreferences,
        }),
      isPaused: () => Promise.resolve(false),
      isHoldingCurrent: () => Promise.resolve(false),
      authorizeSending: () =>
        Promise.resolve<ApplicationAuthorityEnvelope | null>(null),
      onError,
    });

    applications.applyJobs(
      { selection: { ids: [jobId!] } },
      "confirm_before_submit",
    );
    await appService.start();
    try {
      await vi.waitFor(() =>
        expect(executeApplicationFlow).toHaveBeenCalledTimes(1),
      );
      expect(executeApplicationFlow.mock.calls[0]![1].resumeArtifact.sha256).toBe(
        pdf1Sha,
      );

      // Edit the Aggressive draft WHILE Apply is running!
      const edited = resumes.saveDraft(
        jobId!,
        makeCurrentDraft("v2-edited"),
        approvedV1.updatedAt,
      );
      expect(edited.approvedAt).toBeNull();

      await vi.waitFor(() => expect(firstSignal.aborted).toBe(true));
      await vi.waitFor(() =>
        expect(applications.listApplications().rows[0]?.state).toBe("stopped"),
      );
      expect(applications.listApplications().rows[0]?.error).toBe(
        AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
      );
      expect(releasePage).toHaveBeenCalled();
      expect(finalActionSpy).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      expect(store.getJob(jobId!)?.stage).toBe("shortlisted");
      expect(
        resumes.statusCounts(JobFilterSchema.parse({ stage: "shortlisted" }))
          .needs_approval,
      ).toBe(1);

      // Re-approve the edited draft -> bulk & single Apply recover and attach ONLY pdf2!
      const approvedV2 = resumes.approve(
        jobId!,
        pdf2Path,
        pdf2Sha,
        edited.updatedAt,
      );
      expect(resumes.bulkApplyReadyIds([jobId!]).has(jobId!)).toBe(true);
      expect(
        applications.applyJobs(
          { selection: { ids: [jobId!] }, bulk: true },
          "confirm_before_submit",
        ),
      ).toMatchObject({ queued: 1, notReady: 0 });

      await vi.waitFor(() =>
        expect(executeApplicationFlow).toHaveBeenCalledTimes(2),
      );
      expect(executeApplicationFlow.mock.calls[1]![1].resumeArtifact).toMatchObject(
        {
          sha256: pdf2Sha,
          approvedAt: approvedV2.approvedAt,
          exportArtifactId: `job_resume:${jobId}:${approvedV2.approvedAt}:${pdf2Sha}`,
        },
      );
      await vi.waitFor(() =>
        expect(applications.listApplications().rows[0]).toMatchObject({
          state: "ready",
          error: null,
        }),
      );

      // Now invalidate via resume settings edit while the form is waiting in Ready:
      // approval is cleared, the stale ready application stops, and sendPrepared refuses.
      createPreferencesStore(store).settings.patch({
        fields: { fontPreset: "space_grotesk_display" },
      });
      const appRow = applications.listApplications().rows[0]!;
      await vi.waitFor(() =>
        expect(applications.getApplication(appRow.id)?.state).toBe("stopped"),
      );
      expect(await appService.sendPrepared(appRow.id)).toBe(false);
      expect(finalActionSpy).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      void resolveFirstRun;
    } finally {
      appService.stop();
    }
  });
});
