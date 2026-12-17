import { createDeterministicJobFinderAiClient } from "@nestor/ai-providers";
import type {
  BrowserSessionRuntime,
  ExecuteApplicationFlowInput,
} from "@nestor/browser-runtime";
import {
  ApplicationAuthorityEnvelopeSchema,
  ApplyExecutionResultSchema,
  serializeApplicationAuthorityDecisionPolicyForDigest,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import { createApplicationStore } from "@nestor/db/applications";
import {
  createReplyScheduleStore,
  createResumeStore,
  createSendGuards,
  openJobStore,
} from "@nestor/db/job-store";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ApplicationPreparation from "../internal/agent-application-preparation";
import { createSeed } from "../test-fixtures";
import {
  LATE_RECEIPT_CHECK_DELAY_MS,
  createApplicationService,
  type ApplicationServiceDeps,
} from "./application-service";

type PreparerInput = Parameters<
  typeof ApplicationPreparation.createApplyFormPreparer
>[0];
const capturedPreparers = vi.hoisted(() => [] as PreparerInput[]);
vi.mock("../internal/agent-application-preparation", async (importOriginal) => {
  const actual = await importOriginal<typeof ApplicationPreparation>();
  return {
    ...actual,
    createApplyFormPreparer: (input: PreparerInput) => {
      capturedPreparers.push(input);
      return actual.createApplyFormPreparer(input);
    },
  };
});

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  capturedPreparers.length = 0;
  while (cleanups.length) await cleanups.pop()?.();
});

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

type FlowHandler = (
  input: ExecuteApplicationFlowInput,
  preparer: PreparerInput,
  options?: { signal?: AbortSignal },
) => Promise<ApplyExecutionResult>;

async function createHarness(options?: {
  onDisk?: boolean;
  jobCount?: number;
  handler: FlowHandler;
}) {
  const dir = await mkdtemp(path.join(tmpdir(), "nestor-sched-receipt-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const imported = path.join(dir, "imported.txt");
  await writeFile(imported, "Synthetic imported resume");
  const pdfPath = path.join(dir, "resume.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4 Synthetic");
  await writeFile(pdfPath, pdfBytes);
  const dbPath = options?.onDisk ? path.join(dir, "jobs.sqlite") : ":memory:";

  const jobs = openJobStore(dbPath);
  const resumes = createResumeStore(jobs);
  const applications = createApplicationStore(jobs);
  const authorityRepository = createSendGuards(jobs);
  const seed = createSeed();
  seed.settings.applicationAutomationMode = "autonomous_submit";
  seed.profile.baseResume.storagePath = imported;
  seed.profile.baseResume.sha256 = createHash("sha256")
    .update("Synthetic imported resume")
    .digest("hex");

  const count = options?.jobCount ?? 1;
  const ids = jobs.saveFoundJobs({
    searchId: null,
    jobs: Array.from({ length: count }, (_, i) => {
      const url = `https://replica-${i + 1}.example.test/jobs/${i + 1}`;
      return {
        title: `Platform Engineer ${i + 1}`,
        company: `Replica Co ${i + 1}`,
        location: "Remote",
        workModes: ["remote" as const],
        url,
        applyUrl: url,
        sourceId: "replica",
        sourceLabel: "Replica",
        sourceJobId: `job-${i + 1}`,
        postedAt: null,
        salaryText: null,
        salaryMin: null,
        salaryMax: null,
        salaryCurrency: null,
        seniority: null,
        employmentType: null,
        summary: null,
        description: "Synthetic posting",
      };
    }),
  }).added;
  jobs.setStage(ids, "shortlisted");
  for (const jobId of ids) {
    resumes.startWriting(jobId, "original");
    resumes.finishWriting(jobId, null);
    resumes.approve(jobId, null);
  }

  let currentHandler = options?.handler;
  const makeObservation = (jobUrl: string) => {
    const parsed = new URL(jobUrl);
    return {
      identity: { id: "form", revision: 1, digest: "a".repeat(64) },
      page: { origin: parsed.origin, safePath: parsed.pathname },
      complete: true,
      controls: [
        {
          identity: { ref: "a0", signature: "c".repeat(64) },
          ordinal: 0,
          kind: "button" as const,
          label: "Send application",
          formIndex: -1,
          action: { origin: parsed.origin, safePath: parsed.pathname },
        },
      ],
    };
  };
  let activeJobUrl = "https://replica-1.example.test/jobs/1";
  const execute = vi.fn(
    (
      _source: "target_site",
      input: ExecuteApplicationFlowInput,
      execOptions?: { signal?: AbortSignal },
    ) => {
      activeJobUrl =
        input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1";
      const preparer = capturedPreparers.at(-1)!;
      return currentHandler!(input, preparer, execOptions);
    },
  );
  const executeExactlyOneFinalAction = vi.fn<
    NonNullable<BrowserSessionRuntime["executeExactlyOneFinalAction"]>
  >(async (_source, input) => {
    const observation = makeObservation(activeJobUrl);
    const control = observation.controls[0]!;
    await input.veto({ observation, control });
    return {
      outcome: "outcome_uncertain" as const,
      reason: "action_issued" as const,
      detail: "Site returned scheduled status without immediate receipt.",
      observation,
      control,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted: true,
        pageBefore: observation.page,
        pageAfter: observation.page,
        urlChanged: false,
        requestsObservedDuringAction: 1,
        requestsAfterClick: [
          {
            method: "POST",
            status: 200,
            host: new URL(activeJobUrl).host,
            path: "/send",
            failure: null,
            finalSubmit: true,
          },
        ],
      },
    };
  });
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
    observeApplicationForm: vi.fn(() =>
      Promise.resolve(makeObservation(activeJobUrl)),
    ),
    executeExactlyOneFinalAction,
    hasApplicationPageBinding: vi.fn().mockResolvedValue(false),
    handApplicationPageToPerson: vi.fn().mockResolvedValue(undefined),
    releaseApplicationPageBinding: vi.fn().mockResolvedValue(undefined),
  };
  const pdfSha256 = createHash("sha256").update(pdfBytes).digest("hex");
  const authorizeSending = vi.fn().mockImplementation(async (authInput?: {
    application?: { mode?: "autonomous_submit" | "confirm_before_submit" };
    job?: { id?: number | string; url?: string };
    artifact?: { sha256?: string };
  }) => {
    const jobId = String(authInput?.job?.id ?? ids[0]);
    const origin = authInput?.job?.url
      ? new URL(authInput.job.url).origin
      : "https://replica-1.example.test";
    const content = {
      version: 1 as const,
      answerPolicy: {
        approvedAnswerSnapshot: { revision: 1, digest: "b".repeat(64) },
        preApprovedAttestationKinds: [],
        salaryDisclosure: "pause_for_user" as const,
      },
    };
    const envelope = ApplicationAuthorityEnvelopeSchema.parse({
      id: `env_${jobId}`,
      mode: authInput?.application?.mode ?? "autonomous_submit",
      status: "active",
      revision: 1,
      scope: { campaignId: null, jobIds: [jobId] },
      maxApplicationsPerRun: 1,
      intermediateMutationsAuthorized: true,
      revokedAt: null,
      allowedResumeSha256: [authInput?.artifact?.sha256 ?? pdfSha256],
      allowedOrigins: [
        ...new Set([
          origin,
          "https://replica-1.example.test",
          "https://replica-2.example.test",
          "https://replica-3.example.test",
        ]),
      ],
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      decisionPolicy: {
        ...content,
        revision: 1,
        digest: createHash("sha256")
          .update(serializeApplicationAuthorityDecisionPolicyForDigest(content))
          .digest("hex"),
      },
    });
    await authorityRepository.commitApplicationAuthorityEnvelope({ envelope, expectedRevision: null });
    return envelope;
  });
  const makeDeps = (
    j = jobs,
    a = applications,
    auth = authorityRepository,
  ): ApplicationServiceDeps => ({
    jobs: j,
    applications: a,
    authorityRepository: auth,
    browser,
    aiClient: createDeterministicJobFinderAiClient(),
    documentManager: {
      renderResumeArtifact: vi.fn().mockResolvedValue({
        fileName: "resume.pdf",
        storagePath: pdfPath,
        format: "pdf" as const,
        sha256: createHash("sha256").update(pdfBytes).digest("hex"),
      }),
    } as unknown as ApplicationServiceDeps["documentManager"],
    readInputs: () =>
      Promise.resolve({
        profile: seed.profile,
        settings: seed.settings,
        searchPreferences: seed.searchPreferences,
      }),
    authorizeSending,
    isPaused: () => Promise.resolve(false),
    isHoldingCurrent: () => Promise.resolve(false),
    concurrency: 1,
    onError: vi.fn(),
  });

  const service = createApplicationService(makeDeps());
  cleanups.push(() => {
    service.stop();
    try {
      jobs.close();
    } catch {
      /* already closed by restart test */
    }
  });
  return {
    dbPath,
    jobs,
    applications,
    authorityRepository,
    browser,
    service,
    ids,
    execute,
    executeExactlyOneFinalAction,
    authorizeSending,
    makeDeps,
    setHandler: (next: FlowHandler) => {
      currentHandler = next;
    },
  };
}

function readyResult(url: string, summary = "Done"): ApplyExecutionResult {
  return ApplyExecutionResultSchema.parse({
    state: "ready",
    summary,
    detail: summary,
    submittedAt: null,
    outcome: null,
    nextActionLabel: "Open form",
    replay: { lastUrl: url },
  });
}

describe("model-scheduled automatic receipt checks", () => {
  it("waits through the observed release window, does not block other queued jobs, and automatically confirms once due without replaying Send", async () => {
    const checkDelayMs = 250;
    let checkAtMs = 0;
    let checkExecutedAt = 0;
    let sendCallId = "";

    const h = await createHarness({
      jobCount: 2,
      handler: async (input, prep) => {
        if (input.job.company === "Replica Co 2") {
          return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Prepared sibling job");
        }
        if (!input.submitAuthorized) {
          checkExecutedAt = Date.now();
          // Confirm verification-only check receives prior observation and never allows send.
          expect(input.instructions?.join(" ")).toContain(
            "Application scheduled with Undo window",
          );
          prep.saveAttemptProgress?.({
            pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
            step: { label: null, index: null, total: null },
            filledFields: [],
            uploadedFiles: [],
            investigations: [
              { channel: "employer_site", result: "receipt_observed" },
            ],
          });
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "confirmed",
            evidence: "Employer applied list now shows application received.",
            pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
          });
          return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Confirmed receipt");
        }
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        if (!submitted?.sendCallId) {
          throw new Error(`submitApplication did not return sendCallId: ${JSON.stringify(submitted)}`);
        }
        sendCallId = submitted?.sendCallId ?? "";
        expect(submitted?.content).toMatch(/local \d{4}-\d{2}-\d{2}T/u);
        checkAtMs = Date.now() + checkDelayMs;
        const recorded = await prep.recordSendOutcome?.({
          sendCallId,
          outcome: "uncertain",
          evidence: "Application scheduled with Undo window.",
          pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
          receiptCheck: {
            checkAt: new Date(checkAtMs).toISOString(),
            reason: "Undo window ends in 250ms",
          },
        });
        expect(recorded?.recorded).toBe(true);
        expect(recorded?.content).toContain("Scheduled an automatic verification-only receipt check");
        return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Application scheduled");
      },
    });

    await h.service.start();
    h.applications.applyJobs(
      { selection: { ids: [h.ids[0]!] } },
      "autonomous_submit",
    );

    await vi.waitFor(() => {
      const row = h.applications.forJobs([h.ids[0]!])[0];
      if (row?.state === "failed") throw new Error(`Row failed: ${row.error}`);
      expect(row).toMatchObject({
        state: "uncertain",
        receiptCheckPending: true,
      });
      expect(row?.receiptCheckAt).toBe(new Date(checkAtMs).toISOString());
    });

    // While waiting for checkAt: not active, no early check, sibling job is NOT blocked!
    expect(h.service.isActive()).toBe(false);
    expect(h.execute).toHaveBeenCalledTimes(1);
    h.applications.applyJobs({ selection: { ids: [h.ids[1]!] } });
    await vi.waitFor(() =>
      expect(h.applications.forJobs([h.ids[1]!])[0]?.state).toBe("ready"),
    );

    // Once checkAt arrives, automatic verification runs and confirms without human click.
    await vi.waitFor(
      () => {
        expect(h.applications.forJobs([h.ids[0]!])[0]?.state).toBe("submitted");
      },
      { timeout: 3000 },
    );

    expect(checkExecutedAt).toBeGreaterThanOrEqual(checkAtMs - 15);
    expect(h.jobs.getJob(h.ids[0]!)?.stage).toBe("applied");
    expect(h.applications.hasPendingReceiptCheck()).toBe(false);
    expect(h.executeExactlyOneFinalAction).toHaveBeenCalledTimes(1);
    expect(h.authorizeSending).toHaveBeenCalledTimes(1);
    const receipt = h.applications.getSubmissionReceipt(
      h.applications.forJobs([h.ids[0]!])[0]!.id,
    );
    expect(receipt?.outcome).toBe("submitted");
    expect(receipt?.evidence[0]?.receiptCheck).toEqual({
      automatic: true,
      investigations: [{ channel: "employer_site", result: "receipt_observed" }],
    });
  });

  it("finishes cleanly without looping when the automatic check is still inconclusive", async () => {
    let sendCallId = "";
    const h = await createHarness({
      handler: async (input, prep) => {
        if (!input.submitAuthorized) {
          prep.saveAttemptProgress?.({
            pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
            step: { label: null, index: null, total: null },
            filledFields: [],
            uploadedFiles: [],
            investigations: [{ channel: "employer_site", result: "inconclusive" }],
          });
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "uncertain",
            evidence: "Site status is still unavailable after release time.",
            pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
          });
          return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Still inconclusive");
        }
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        if (!submitted?.sendCallId) {
          throw new Error(`submitApplication did not return sendCallId: ${JSON.stringify(submitted)}`);
        }
        sendCallId = submitted?.sendCallId ?? "";
        await prep.recordSendOutcome?.({
          sendCallId,
          outcome: "uncertain",
          evidence: "Scheduled release.",
          pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
          receiptCheck: { checkAt: new Date(Date.now() + 80).toISOString() },
        });
        return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Scheduled");
      },
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");

    await vi.waitFor(() => expect(h.execute).toHaveBeenCalledTimes(2), {
      timeout: 3000,
    });
    await vi.waitFor(() =>
      expect(h.applications.hasPendingReceiptCheck()).toBe(false),
    );
    await delay(150);
    // Must not loop or run a third time.
    expect(h.execute).toHaveBeenCalledTimes(2);
    const row = h.applications.forJobs(h.ids)[0]!;
    expect(row.state).toBe("uncertain");
    expect(row.receiptCheckPending).toBeUndefined();
    expect(row.receiptCheckAt).toBeUndefined();
    expect(h.applications.getSubmissionReceipt(row.id)?.evidence[0]?.receiptCheck).toEqual({
      automatic: true,
      investigations: [{ channel: "employer_site", result: "inconclusive" }],
    });
  });

  it("keeps one record for a repeated non-delivery report but retains new evidence", async () => {
    let sendCallId = "";
    const recorded: boolean[] = [];
    const h = await createHarness({
      handler: async (input, prep) => {
        const pageUrl = input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1";
        if (input.submitAuthorized) {
          const sent = await prep.submitApplication?.({
            actionRef: "a0",
            actionLabel: "Send application",
          });
          sendCallId = sent!.sendCallId!;
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "uncertain",
            evidence: "Release pending.",
            pageUrl,
            receiptCheck: { checkAt: new Date(Date.now() + 100).toISOString() },
          });
          return readyResult(pageUrl, "Scheduled");
        }
        const evidence = "The employer reports no application was received.";
        for (const summary of [evidence, evidence, "The portal also shows an unsent draft."]) {
          const result = await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "failed",
            evidence: summary,
            pageUrl,
          });
          recorded.push(result?.recorded === true);
        }
        return readyResult(pageUrl, "No receipt");
      },
    });
    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");
    await vi.waitFor(() => expect(recorded).toEqual([true, true, true]));
    const row = h.applications.forJobs(h.ids)[0]!;
    const findings = h.applications.getSendHistory(row.id)
      .filter((entry) => entry.outcome === "not_submitted");
    expect(findings).toHaveLength(2);
    expect(h.applications.getSubmissionReceipt(row.id)?.evidence[0]?.summary)
      .toBe("The portal also shows an unsent draft.");
    expect(h.execute).toHaveBeenCalledTimes(2);
  });

  it("persists a follow-up before the check finishes and resumes it after a mid-check shutdown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    cleanups.push(() => {
      vi.useRealTimers();
    });
    const checkAt = new Date(Date.now() + 60_000).toISOString();
    const pageUrl = "https://replica-1.example.test/jobs/1";
    let sendCallId = "";
    let checkCount = 0;
    let accepted = false;
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = await createHarness({
      onDisk: true,
      handler: async (_, prep) => {
        if (!prep.receiptOnly) {
          const sent = await prep.submitApplication?.({
            actionRef: "a0",
            actionLabel: "Send application",
          });
          sendCallId = sent!.sendCallId!;
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "uncertain",
            evidence: "Delivery pending.",
            pageUrl,
            receiptCheck: { checkAt: new Date().toISOString() },
          });
        } else if (++checkCount === 1) {
          const result = await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "uncertain",
            evidence: "Still processing.",
            pageUrl,
            receiptCheck: { checkAt },
          });
          // A later observation revises the receipt without changing checkAt.
          const updated = await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "uncertain",
            evidence: "Processing, no acknowledgement in the portal yet.",
            pageUrl,
          });
          accepted = result?.recorded === true && updated?.recorded === true;
          // Simulate quitting after the tool result but before finish.
          await paused;
        } else {
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "confirmed",
            evidence: "The employer confirmed receipt.",
            pageUrl,
          });
        }
        return readyResult(pageUrl);
      },
    });
    await h.service.start();
    h.applications.applyJobs(
      { selection: { ids: h.ids } },
      "autonomous_submit",
    );
    await vi.waitFor(() => expect(accepted).toBe(true));
    const row = h.applications.forJobs(h.ids)[0]!;
    // Join the active check so shutdown completes before closing SQLite.
    const operation = h.service.checkUncertainSend(row.id);
    h.service.stop();
    release();
    await operation;
    h.jobs.close();

    const jobs = openJobStore(h.dbPath);
    const apps = createApplicationStore(jobs);
    const service = createApplicationService(
      h.makeDeps(jobs, apps, createSendGuards(jobs)),
    );
    cleanups.push(() => {
      service.stop();
      jobs.close();
    });
    expect(apps.getApplication(row.id)).toMatchObject({
      state: "uncertain",
      attempt: row.attempt,
      receiptCheckPending: true,
      receiptCheckAt: checkAt,
    });
    expect(apps.getSubmissionReceipt(row.id)?.idempotencyKey).toBe(sendCallId);
    await service.start();
    expect(apps.hasDueReceiptCheck()).toBe(false);
    vi.setSystemTime(new Date(checkAt));
    service.wake();
    await vi.waitFor(() =>
      expect(apps.getApplication(row.id)?.state).toBe("submitted"),
    );
    expect(checkCount).toBe(2);
    expect(h.executeExactlyOneFinalAction).toHaveBeenCalledTimes(1);
    expect(apps.hasPendingReceiptCheck()).toBe(false);
  });

  it("survives restart during the waiting period and automatically confirms once checkAt arrives", async () => {
    let sendCallId = "";
    let checkAtMs = 0;
    let checkExecutedAt = 0;

    const h = await createHarness({
      onDisk: true,
      handler: async (input, prep) => {
        if (!input.submitAuthorized) {
          checkExecutedAt = Date.now();
          prep.saveAttemptProgress?.({
            pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
            step: { label: null, index: null, total: null },
            filledFields: [],
            uploadedFiles: [],
            investigations: [
              { channel: "employer_site", result: "receipt_observed" },
            ],
          });
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "confirmed",
            evidence: "Confirmed after restart.",
            pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
          });
          return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Confirmed");
        }
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        if (!submitted?.sendCallId) {
          throw new Error(`submitApplication did not return sendCallId: ${JSON.stringify(submitted)}`);
        }
        sendCallId = submitted?.sendCallId ?? "";
        checkAtMs = Date.now() + 350;
        await prep.recordSendOutcome?.({
          sendCallId,
          outcome: "uncertain",
          evidence: "Scheduled release before restart.",
          pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
          receiptCheck: { checkAt: new Date(checkAtMs).toISOString() },
        });
        return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Scheduled");
      },
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");
    await vi.waitFor(() =>
      expect(h.applications.forJobs(h.ids)[0]?.receiptCheckPending).toBe(true),
    );

    // Simulate app close before checkAt arrives.
    h.service.stop();
    h.jobs.close();

    // Reopen from disk while still in waiting window.
    const jobs2 = openJobStore(h.dbPath);
    const apps2 = createApplicationStore(jobs2);
    const auth2 = createSendGuards(jobs2);
    const service2 = createApplicationService(h.makeDeps(jobs2, apps2, auth2));
    cleanups.push(() => {
      service2.stop();
      jobs2.close();
    });

    expect(apps2.forJobs(h.ids)[0]).toMatchObject({
      state: "uncertain",
      receiptCheckPending: true,
      receiptCheckAt: new Date(checkAtMs).toISOString(),
    });
    await service2.start();
    await vi.waitFor(
      () => expect(apps2.forJobs(h.ids)[0]?.state).toBe("submitted"),
      { timeout: 3000 },
    );
    expect(checkExecutedAt).toBeGreaterThanOrEqual(checkAtMs - 15);
    expect(h.execute).toHaveBeenCalledTimes(2);
    expect(h.executeExactlyOneFinalAction).toHaveBeenCalledTimes(1);
    expect(apps2.hasPendingReceiptCheck()).toBe(false);
  });

  it("honors explicit Stop check, person settlement, and manual early check during wait without duplicate runs", async () => {
    const sendCallIds = new Map<string, string>();
    const h = await createHarness({
      jobCount: 3,
      handler: async (input, prep) => {
        if (!input.submitAuthorized) {
          prep.saveAttemptProgress?.({
            pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
            step: { label: null, index: null, total: null },
            filledFields: [],
            uploadedFiles: [],
            investigations: [
              { channel: "employer_site", result: "receipt_observed" },
            ],
          });
          await prep.recordSendOutcome?.({
            sendCallId: sendCallIds.get(input.job.company) ?? "",
            outcome: "confirmed",
            evidence: "Manual early check confirmed receipt.",
            pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
          });
          return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Manual check confirmed");
        }
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        if (!submitted?.sendCallId) {
          throw new Error(`submitApplication did not return sendCallId: ${JSON.stringify(submitted)}`);
        }
        sendCallIds.set(input.job.company, submitted?.sendCallId ?? "");
        await prep.recordSendOutcome?.({
          sendCallId: submitted?.sendCallId ?? "",
          outcome: "uncertain",
          evidence: "Scheduled release.",
          pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
          receiptCheck: { checkAt: new Date(Date.now() + 250).toISOString() },
        });
        return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Scheduled");
      },
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");
    await vi.waitFor(() => {
      const rows = h.applications.forJobs(h.ids);
      expect(rows.every((r) => r.receiptCheckPending === true)).toBe(true);
    });

    const [stoppedRow, personRow, manualRow] = h.ids.map(
      (jobId) => h.applications.forJobs([jobId])[0]!,
    ) as [
      ReturnType<typeof h.applications.forJobs>[number],
      ReturnType<typeof h.applications.forJobs>[number],
      ReturnType<typeof h.applications.forJobs>[number],
    ];

    // 1. User clicks Stop check during wait -> cancelled permanently.
    expect(await h.service.stopApplication(stoppedRow.id)).toBe(true);
    expect(h.applications.getApplication(stoppedRow.id)).toMatchObject({
      state: "uncertain",
      receiptCheckInterruption: "stopped",
    });

    // 2. User marks "It didn't go through" during wait -> settles immediately.
    expect(await h.service.resolveUncertainByPerson(personRow.id, false)).toBe(
      true,
    );
    expect(h.applications.getApplication(personRow.id)?.state).toBe("stopped");

    // 3. User triggers manual Check with AI early -> runs immediately as automatic: false.
    const manualResult = await h.service.checkUncertainSend(manualRow.id);
    expect(manualResult).toMatchObject({
      checked: true,
      state: "submitted",
      outcome: "submitted",
    });
    expect(
      h.applications.getSubmissionReceipt(manualRow.id)?.evidence[0]?.receiptCheck,
    ).toMatchObject({ automatic: false });

    // Wait past the original 250ms checkAt window: zero additional automatic checks should run.
    await delay(350);
    expect(h.execute).toHaveBeenCalledTimes(4); // 3 sends + 1 manual early check
    expect(h.applications.hasPendingReceiptCheck()).toBe(false);
  });

  it("never infers scheduling from keywords or evidence text when the model omits receiptCheck", async () => {
    const h = await createHarness({
      handler: async (input, prep) => {
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        if (!submitted?.sendCallId) {
          throw new Error(`submitApplication did not return sendCallId: ${JSON.stringify(submitted)}`);
        }
        await prep.recordSendOutcome?.({
          sendCallId: submitted?.sendCallId ?? "",
          outcome: "uncertain",
          evidence:
            "Wellfound says Application scheduled for 5 minutes with Undo button.",
          pageUrl: input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
        });
        return readyResult(input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1", "Uncertain without schedule");
      },
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");
    await vi.waitFor(() =>
      expect(h.applications.forJobs(h.ids)[0]?.state).toBe("uncertain"),
    );
    await delay(150);
    expect(h.applications.hasPendingReceiptCheck()).toBe(false);
    expect(h.applications.forJobs(h.ids)[0]?.receiptCheckPending).toBeUndefined();
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it("with mailbox checks on, plans one late verification-only check for an uncertain send", async () => {
    const pageUrl = "https://replica-1.example.test/jobs/1";
    const h = await createHarness({
      handler: async (_input, prep) => {
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        await prep.recordSendOutcome?.({
          sendCallId: submitted?.sendCallId ?? "",
          outcome: "uncertain",
          evidence: "An optional upsell covered the page after Send; no confirmation shown.",
          pageUrl,
        });
        return readyResult(pageUrl, "Uncertain behind an upsell");
      },
    });
    createReplyScheduleStore(h.jobs, "mailbox").setEnabled(true, Date.now());

    const before = Date.now();
    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");
    await vi.waitFor(() =>
      expect(h.applications.forJobs(h.ids)[0]?.receiptCheckPending).toBe(true),
    );
    const row = h.applications.forJobs(h.ids)[0]!;
    expect(row.state).toBe("uncertain");
    const checkAt = Date.parse(row.receiptCheckAt!);
    expect(checkAt).toBeGreaterThanOrEqual(before + LATE_RECEIPT_CHECK_DELAY_MS);
    expect(checkAt).toBeLessThanOrEqual(Date.now() + LATE_RECEIPT_CHECK_DELAY_MS);
    await delay(150);
    // Not due yet, and the send is never replayed.
    expect(h.execute).toHaveBeenCalledTimes(1);
    expect(h.executeExactlyOneFinalAction).toHaveBeenCalledTimes(1);
  });

  it("with mailbox checks on, keeps the check time the model chose", async () => {
    const pageUrl = "https://replica-1.example.test/jobs/1";
    const chosen = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
    const h = await createHarness({
      handler: async (_input, prep) => {
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        await prep.recordSendOutcome?.({
          sendCallId: submitted?.sendCallId ?? "",
          outcome: "uncertain",
          evidence: "Application scheduled to send in 3 hours.",
          pageUrl,
          receiptCheck: { checkAt: chosen, reason: "Scheduled release" },
        });
        return readyResult(pageUrl, "Scheduled");
      },
    });
    createReplyScheduleStore(h.jobs, "mailbox").setEnabled(true, Date.now());

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");
    await vi.waitFor(() =>
      expect(h.applications.forJobs(h.ids)[0]?.state).toBe("uncertain"),
    );
    await delay(150);
    expect(h.applications.forJobs(h.ids)[0]?.receiptCheckAt).toBe(chosen);
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it.each(["net::ERR_CONNECTION_RESET during post-send read", "worker exited after press"])(
    "checks an interrupted send once while the OS stays online (%s)",
    async (message) => {
    let sendCallId = "";
    let checkCalls = 0;
    const h = await createHarness({
      handler: async (input, prep) => {
        if (prep.receiptOnly) {
          checkCalls += 1;
          prep.saveAttemptProgress?.({
            step: { label: "Checking receipt", index: null, total: null },
            pageUrl: "https://replica-1.example.test/status/1",
            filledFields: [],
            uploadedFiles: [],
            investigations: [
              { channel: "employer_site", result: "receipt_observed" },
            ],
          });
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "confirmed",
            evidence: "Portal confirms receipt after online transport drop.",
            pageUrl: "https://replica-1.example.test/status/1",
          });
          return readyResult("https://replica-1.example.test/status/1", "Confirmed");
        }
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        sendCallId = submitted?.sendCallId ?? "";
        // Simulate an online per-request socket/browser error right after arming/issuing Send.
        throw new Error(message);
      },
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");

    await vi.waitFor(
      () => {
        const row = h.applications.forJobs(h.ids)[0];
        expect(row?.state).toBe("submitted");
      },
      { timeout: 5_000 },
    );
    expect(checkCalls).toBe(1);
    expect(h.executeExactlyOneFinalAction).toHaveBeenCalledTimes(1);
    expect(
      h.applications.getSubmissionReceipt(h.applications.forJobs(h.ids)[0]!.id)
        ?.evidence[0]?.receiptCheck?.automatic,
    ).toBe(true);
  });

  it("supports staggered delayed acknowledgement checks without an explicit countdown and surfaces prior check history", async () => {
    let sendCallId = "";
    const seenInstructions: string[][] = [];
    let checkPass = 0;
    const h = await createHarness({
      handler: async (input, prep) => {
        if (prep.receiptOnly) {
          checkPass += 1;
          seenInstructions.push([...(input.instructions ?? [])]);
          if (checkPass === 1) {
            prep.saveAttemptProgress?.({
              step: { label: "Checking delayed acknowledgement", index: null, total: null },
              pageUrl: "https://replica-1.example.test/status/1",
              filledFields: [],
              uploadedFiles: [],
              investigations: [
                { channel: "employer_site", result: "inconclusive" },
              ],
            });
            await prep.recordSendOutcome?.({
              sendCallId,
              outcome: "uncertain",
              evidence: "Site still shows processing without a countdown.",
              pageUrl: "https://replica-1.example.test/status/1",
              receiptCheck: {
                checkAt: new Date(Date.now() + 120).toISOString(),
                reason: "Delayed acknowledgement still processing",
              },
            });
            return readyResult("https://replica-1.example.test/status/1", "Still processing");
          }
          prep.saveAttemptProgress?.({
            step: { label: "Checking delayed acknowledgement", index: null, total: null },
            pageUrl: "https://replica-1.example.test/status/1",
            filledFields: [],
            uploadedFiles: [],
            investigations: [
              { channel: "employer_site", result: "receipt_observed" },
            ],
          });
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "confirmed",
            evidence: "Staggered receipt confirmed on second automatic check.",
            pageUrl: "https://replica-1.example.test/status/1",
          });
          return readyResult("https://replica-1.example.test/status/1", "Confirmed");
        }
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        sendCallId = submitted?.sendCallId ?? "";
        await prep.recordSendOutcome?.({
          sendCallId,
          outcome: "uncertain",
          evidence: "Site shows delayed acknowledgement with Undo and no countdown.",
          pageUrl: "https://replica-1.example.test/jobs/1",
          receiptCheck: {
            checkAt: new Date(Date.now() + 120).toISOString(),
            reason: "Delayed acknowledgement without explicit countdown",
          },
        });
        return readyResult("https://replica-1.example.test/jobs/1", "Delayed");
      },
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");

    await vi.waitFor(
      () => {
        expect(h.applications.forJobs(h.ids)[0]?.state).toBe("submitted");
      },
      { timeout: 5_000 },
    );
    expect(checkPass).toBe(2);
    expect(h.executeExactlyOneFinalAction).toHaveBeenCalledTimes(1);
    const secondCheckText = (seenInstructions[1] ?? []).join("\n");
    expect(secondCheckText).toContain(
      "Prior automatic receipt checks already run for this send: 1",
    );
    expect(secondCheckText).toContain("automatic check (employer_site=inconclusive)");
  });

  it("preserves Attempt 1 form and allows receipt scheduling when re-Apply after a mistaken denial finds no visible evidence", async () => {
    let sendCallId = "";
    let attemptCount = 0;
    const h = await createHarness({
      handler: async (input, prep) => {
        attemptCount += 1;
        if (attemptCount === 1) {
          const submitted = await prep.submitApplication?.({
            actionRef: "a0",
            actionLabel: "Send application",
          });
          sendCallId = submitted?.sendCallId ?? "";
          prep.onPrepared?.({
            result: {
              outcome: "uncertain",
              reason: "Response lost after submit",
              steps: 1,
              finalUrl: "https://replica-1.example.test/jobs/1",
              filled: [],
              attachments: [],
              pauses: [],
              notes: [],
              timeline: [],
              modelTurns: 1,
              readyToSend: null,
              stepReceipts: [],
            },
            handoff: {
              status: "not_ready",
              reason: "Response lost",
            },
            reviewCard: {
              siteLabel: "Replica Co 1",
              pageUrl: "https://replica-1.example.test/jobs/1",
              preparedAt: new Date().toISOString(),
              intermediateSaved: false,
              answers: [
                {
                  question: "Cover letter",
                  answer: "ATTEMPT-1-TOKEN",
                  source: "profile",
                  written: false,
                  groundedIn: [],
                },
              ],
              attachments: [],
              letter: null,
              waitingOnYou: [],
            },
          });
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "uncertain",
            evidence: "Response lost after Send.",
            pageUrl: "https://replica-1.example.test/jobs/1",
          });
          return readyResult("https://replica-1.example.test/jobs/1", "Uncertain");
        }
        // Attempt 2 (re-Apply after mistaken denial): employer shows blank form + empty inbox -> no visible evidence.
        expect(prep.reportedNonDeliveries).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ sendCallId }),
          ]),
        );
        prep.saveAttemptProgress?.({
          step: { label: "Investigating earlier send", index: null, total: null },
          pageUrl: "https://replica-1.example.test/jobs/1",
          filledFields: [],
          uploadedFiles: [],
          investigations: [
            { channel: "employer_site", result: "no_receipt_observed" },
            { channel: "mailbox", result: "no_receipt_observed" },
          ],
        });
        await prep.recordSendOutcome?.({
          sendCallId,
          outcome: "uncertain",
          evidence:
            "Checked employer portal and mailbox; blank form and empty inbox cannot prove non-delivery.",
          pageUrl: "https://replica-1.example.test/jobs/1",
        });
        return readyResult("https://replica-1.example.test/jobs/1", "Still unclear");
      },
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");
    await vi.waitFor(() =>
      expect(h.applications.forJobs(h.ids)[0]?.state).toBe("uncertain"),
    );
    const appId = h.applications.forJobs(h.ids)[0]!.id;

    // Operator mistakenly marks "It didn't go through" -> stopped.
    expect(await h.service.resolveUncertainByPerson(appId, false)).toBe(true);
    expect(h.applications.getApplication(appId)?.state).toBe("stopped");

    // Operator clicks "Apply again" -> Attempt 2 investigates and finds no visible evidence.
    expect(h.applications.retryPreparation(appId, 1)).toBe(true);
    await vi.waitFor(() => {
      const row = h.applications.getApplication(appId);
      expect(row?.attempt).toBe(2);
      expect(row?.state).toBe("uncertain");
    });

    // Zero duplicate sends: still exactly 1 send key / press.
    expect(h.executeExactlyOneFinalAction).toHaveBeenCalledTimes(1);
    // Attempt 1's review card and attempt lineage stay preserved on application_details.
    const work = h.applications.getWork(appId);
    expect(work?.attempt).toBe(1);
    expect(work?.reviewCard?.answers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ answer: "ATTEMPT-1-TOKEN" }),
      ]),
    );
    // Prior-attempt uncertain send on attempt 2 is eligible for scheduleReceiptCheck.
    expect(
      h.applications.scheduleReceiptCheck(appId, 2, {
        checkAt: Date.now() + 60_000,
      }),
    ).toBe(true);
  });

  it("includes redirected ATS origin and form URL in receipt checks after restart/tab close", async () => {
    let sendCallId = "";
    const checkInputs: ExecuteApplicationFlowInput[] = [];
    const h = await createHarness({
      handler: async (input, prep) => {
        if (prep.receiptOnly) {
          checkInputs.push(input);
          await prep.recordSendOutcome?.({
            sendCallId,
            outcome: "confirmed",
            evidence: "Confirmed on redirected ATS.",
            pageUrl: "https://ats-redirect.example.test/apply/job-1",
          });
          return readyResult("https://ats-redirect.example.test/apply/job-1", "Confirmed");
        }
        const submitted = await prep.submitApplication?.({
          actionRef: "a0",
          actionLabel: "Send application",
        });
        sendCallId = submitted?.sendCallId ?? "";
        prep.onPrepared?.({
          result: {
            outcome: "uncertain",
            reason: "Delayed on redirected ATS",
            steps: 1,
            finalUrl: "https://ats-redirect.example.test/apply/job-1",
            filled: [],
            attachments: [],
            pauses: [],
            notes: [],
            timeline: [],
            modelTurns: 1,
            readyToSend: null,
            stepReceipts: [],
          },
          handoff: {
            status: "not_ready",
            reason: "Delayed on redirected ATS",
          },
          reviewCard: {
            siteLabel: "Replica Co 1",
            pageUrl: "https://ats-redirect.example.test/apply/job-1",
            preparedAt: new Date().toISOString(),
            intermediateSaved: false,
            answers: [],
            attachments: [],
            letter: null,
            waitingOnYou: [],
          },
        });
        await prep.recordSendOutcome?.({
          sendCallId,
          outcome: "uncertain",
          evidence: "Delayed acknowledgement on redirected ATS.",
          pageUrl: "https://ats-redirect.example.test/apply/job-1",
          receiptCheck: {
            checkAt: new Date(Date.now() + 100).toISOString(),
          },
        });
        return readyResult("https://ats-redirect.example.test/apply/job-1", "Delayed");
      },
    });

    await h.service.start();
    h.applications.applyJobs({ selection: { ids: h.ids } }, "autonomous_submit");
    await vi.waitFor(
      () => expect(h.applications.forJobs(h.ids)[0]?.state).toBe("submitted"),
      { timeout: 5_000 },
    );
    const checkInput = checkInputs.at(-1);
    expect(checkInput?.applyAllowedOrigins).toContain(
      "https://ats-redirect.example.test",
    );
    expect((checkInput?.instructions ?? []).join("\n")).toContain(
      "https://ats-redirect.example.test/apply/job-1",
    );
  });

  it("falls through to fresh preparation instead of falsely claiming a send press when a reopenable snapshot fails to restore", async () => {
    let attempts = 0;
    const h = await createHarness({
      handler: (input) => {
        attempts += 1;
        return Promise.resolve(
          readyResult(
            input.job.applicationUrl ?? "https://replica-1.example.test/jobs/1",
            `Prepared attempt ${attempts}`,
          ),
        );
      },
    });

    await h.service.start();
    h.applications.applyJobs(
      { selection: { ids: h.ids } },
      "confirm_before_submit",
    );
    await vi.waitFor(() =>
      expect(h.applications.forJobs(h.ids)[0]?.state).toBe("ready"),
    );
    const appId = h.applications.forJobs(h.ids)[0]!.id;

    // Simulate a cold-loaded/hibernated snapshot whose restore fails transiently
    // during transferApplicationPageBinding (no live open tab exists).
    let released = false;
    h.browser.hasApplicationPageBinding = vi.fn(() => Promise.resolve(!released));
    h.browser.transferApplicationPageBinding = vi.fn().mockResolvedValue(false);
    h.browser.getApplicationPageState = vi.fn().mockResolvedValue({
      resultId: `application_${appId}_attempt_1`,
      state: "reopenable",
      reason: null,
    });
    h.browser.releaseApplicationPageBinding = vi.fn(() => {
      released = true;
      return Promise.resolve();
    });

    expect(h.applications.retryPreparation(appId, 1)).toBe(true);
    await vi.waitFor(() => {
      const row = h.applications.getApplication(appId);
      expect(row?.attempt).toBe(2);
      expect(row?.state).toBe("ready");
    });
    expect(released).toBe(true);
    expect(attempts).toBe(2);
  });
});
