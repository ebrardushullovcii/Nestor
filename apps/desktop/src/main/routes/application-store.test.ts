import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listApplications: vi.fn(),
  stopApplication: vi.fn(),
  openApplication: vi.fn(),
  sendPrepared: vi.fn(),
  reportSendByPerson: vi.fn(),
  browserCommand: vi.fn(),
  getApplication: vi.fn(),
  getWork: vi.fn(),
  getResumeArtifact: vi.fn(),
  getSubmissionReceipt: vi.fn(),
  getAttemptProgress: vi.fn(),
  earlierAttemptProgress: vi.fn(),
  needDetails: vi.fn(),
  openExternal: vi.fn(),
}));
vi.mock("electron", () => ({ shell: { openExternal: mocks.openExternal } }));
vi.mock("../services/job-finder/application-store", () => ({
  getApplicationStore: () => ({
    listApplications: mocks.listApplications,
    getApplication: mocks.getApplication,
    getWork: mocks.getWork,
    getResumeArtifact: mocks.getResumeArtifact,
    getSubmissionReceipt: mocks.getSubmissionReceipt,
    getAttemptProgress: mocks.getAttemptProgress,
    earlierAttemptProgress: mocks.earlierAttemptProgress,
    needsYou: { details: mocks.needDetails },
  }),
}));
vi.mock("../services/job-store", () => ({ getJobStore: vi.fn() }));
vi.mock("../services/job-finder/test-api", () => ({
  isDesktopTestApiEnabled: () => false,
}));
vi.mock("../services/applications", () => ({
  getApplicationService: () =>
    Promise.resolve({
      stopApplication: mocks.stopApplication,
      open: mocks.openApplication,
      sendPrepared: mocks.sendPrepared,
      reportSendByPerson: mocks.reportSendByPerson,
    }),
}));
vi.mock("../services/browser/load-embedded-browser", () => ({
  loadEmbeddedBrowser: () => Promise.resolve({ command: mocks.browserCommand }),
}));
vi.mock("../services/browser/embedded-browser", () => ({
  getEmbeddedBrowser: vi.fn(),
}));
const runtime = vi.hoisted(() => ({ noteExplicitUserStart: vi.fn() }));
vi.mock("../services/job-finder/runtime", () => ({
  startJobFinderRuntime: () => Promise.resolve({}),
  noteExplicitUserStart: runtime.noteExplicitUserStart,
}));

import { executeApplicationStoreCommand } from "./application-store";
import { runNeedsYouCommand } from "./needs-you";

beforeEach(() => vi.clearAllMocks());

it("routes a blocked posting to the system browser or to its retained application on request", async () => {
  const blockedUrl = "https://apply.example.test/posting/apply";
  mocks.needDetails.mockReturnValue({
    task: { blockedUrl },
    applications: [{ id: 9 }],
  });
  mocks.openApplication.mockResolvedValue({ opened: true, retained: true });
  await expect(runNeedsYouCommand("open_need", { id: 3 })).resolves.toBe(true);
  expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(blockedUrl);
  expect(mocks.openApplication).not.toHaveBeenCalled();
  await expect(
    runNeedsYouCommand("open_need", { id: 3, browser: "nestor" }),
  ).resolves.toBe(true);
  expect(mocks.openApplication).toHaveBeenCalledExactlyOnceWith(9);
  expect(mocks.openExternal).toHaveBeenCalledOnce();
});

// The preload passes these calls through, so main is where they are checked.
describe("application commands in main", () => {
  it("the Ready Send command calls only the existing ledgered send path", async () => {
    mocks.sendPrepared.mockResolvedValue(true);
    await expect(
      executeApplicationStoreCommand("send-application", { id: 3 }),
    ).resolves.toBe(true);
    expect(mocks.sendPrepared).toHaveBeenCalledExactlyOnceWith(3, undefined);
    expect(mocks.openApplication).not.toHaveBeenCalled();
    expect(mocks.browserCommand).not.toHaveBeenCalled();
  });

  it("exposes structured employer evidence for a prior submission", async () => {
    const at = "2026-11-28T17:58:29.000Z";
    const alreadyApplied = {
      evidence: "You applied on Nov 28",
      appliedDate: "Nov 28",
    };
    mocks.getApplication.mockReturnValue({
      id: 3,
      jobId: 3,
      mode: "confirm_before_submit",
      title: "Synthetic role",
      company: "Synthetic employer",
      location: "Remote",
      state: "skipped",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: alreadyApplied.evidence,
    });
    mocks.getWork.mockReturnValue({
      execution: {
        summary: "Already applied",
        detail: alreadyApplied.evidence,
        alreadyApplied,
      },
      reviewCard: null,
    });
    mocks.getResumeArtifact.mockReturnValue(null);
    mocks.getSubmissionReceipt.mockReturnValue(null);
    await expect(
      executeApplicationStoreCommand("get-application-details", { id: 3 }),
    ).resolves.toMatchObject({ alreadyApplied });
  });

  it.each(["ready", "stopped", "failed", "skipped"])(
    "the record-only route settles %s without sending or opening it",
    async (state) => {
      mocks.getApplication.mockReturnValue({ state });
      mocks.getSubmissionReceipt.mockReturnValue(null);
      mocks.reportSendByPerson.mockResolvedValue(true);
      await expect(
        executeApplicationStoreCommand("report-application-send", {
          id: 3,
          sent: true,
        }),
      ).resolves.toBe(true);
      expect(mocks.reportSendByPerson).toHaveBeenCalledExactlyOnceWith(3, true);
      expect(mocks.sendPrepared).not.toHaveBeenCalled();
      expect(mocks.openApplication).not.toHaveBeenCalled();
    },
  );
  it.each(["site_login_required", "security_challenge"])(
    "exposes the recorded access reason only for a sign-in handoff: %s",
    async (code) => {
      const at = "2026-11-03T21:00:00.000Z";
      const accessDetail =
        "Nestor cannot prove this request is limited to basic identity. Review the listed access yourself. ".repeat(
          24,
        );
      mocks.getApplication.mockReturnValue({
        id: 3,
        jobId: 3,
        mode: "confirm_before_submit",
        title: "Synthetic role",
        company: "Synthetic employer",
        location: "Berlin, Germany",
        state: "needs_you",
        attempt: 1,
        queuedAt: at,
        updatedAt: at,
        submittedAt: null,
        error: null,
      });
      mocks.getWork.mockReturnValue({
        execution: {
          summary: "Google needs you to finish this step.",
          detail: "Google needs you to finish this step.",
          blocker: { code, detail: accessDetail },
        },
        reviewCard: null,
      });
      mocks.getResumeArtifact.mockReturnValue(null);
      mocks.getSubmissionReceipt.mockReturnValue(null);
      await expect(
        executeApplicationStoreCommand("get-application-details", { id: 3 }),
      ).resolves.toMatchObject({
        accessDetail: code === "site_login_required" ? accessDetail : null,
      });
    },
  );

  it("reads form progress from the attempt that pressed an unconfirmed Send", async () => {
    const at = "2026-11-28T17:58:29.000Z";
    mocks.getApplication.mockReturnValue({
      id: 3,
      jobId: 3,
      mode: "autonomous_submit",
      title: "Synthetic role",
      company: "Synthetic employer",
      location: "Remote",
      state: "uncertain",
      attempt: 3,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: null,
    });
    mocks.getWork.mockReturnValue(null);
    mocks.getResumeArtifact.mockReturnValue(null);
    mocks.getSubmissionReceipt.mockReturnValue({
      id: "outcome",
      preflightId: "preflight",
      idempotencyKey: "send",
      authorityEnvelopeId: "authority",
      authorityRevision: 1,
      runId: "application_run_3",
      jobId: "3",
      resultId: "application_3_attempt_1",
      applicationRecordId: "application_3",
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    mocks.earlierAttemptProgress.mockReturnValue([
      {
        attempt: 1,
        filledFields: ["Name", "Email", "Phone", "Certification"],
        uploadedFiles: [{ fileName: "synthetic-resume.pdf" }],
      },
      { attempt: 2, filledFields: [], uploadedFiles: [] },
    ]);

    await expect(
      executeApplicationStoreCommand("get-application-details", { id: 3 }),
    ).resolves.toMatchObject({
      earlierSendForm: {
        filledFieldCount: 4,
        attachedFileNames: ["synthetic-resume.pdf"],
      },
    });
    expect(mocks.earlierAttemptProgress).toHaveBeenCalledExactlyOnceWith(3, 3);
  });

  it("shows the consumed send's review even before the run saved application details", async () => {
    const at = "2026-11-28T17:58:29.000Z";
    mocks.getApplication.mockReturnValue({
      id: 3,
      jobId: 3,
      mode: "autonomous_submit",
      title: "Synthetic role",
      company: "Synthetic employer",
      location: "Remote",
      state: "uncertain",
      attempt: 1,
      queuedAt: at,
      updatedAt: at,
      submittedAt: null,
      error: null,
    });
    mocks.getWork.mockReturnValue(null);
    mocks.getResumeArtifact.mockReturnValue({
      fileName: "recovery-draft.pdf",
      filePath: "/tmp/replica/recovery-draft.pdf",
    });
    mocks.getSubmissionReceipt.mockReturnValue({
      id: "outcome",
      preflightId: "preflight",
      idempotencyKey: "consumed-send",
      authorityEnvelopeId: "authority",
      authorityRevision: 1,
      runId: "application_run_3",
      jobId: "3",
      resultId: "application_3_attempt_1",
      applicationRecordId: "application_3",
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    const recordedReview = {
      siteLabel: "Replica",
      pageUrl: "https://replica.test/apply",
      preparedAt: at,
      answers: [
        {
          question: "Country",
          answer: "Canada",
          source: "your profile",
          written: true,
        },
      ],
      attachments: [
        { label: "Resume", field: "Resume", fileName: "sent-resume.pdf" },
      ],
    };
    mocks.getAttemptProgress.mockReturnValue({
      filledFields: ["Country", "Calling code", "Site default"],
      uploadedFiles: [],
      sends: [{ sendCallId: "consumed-send", review: recordedReview }],
    });
    await expect(
      executeApplicationStoreCommand("get-application-details", { id: 3 }),
    ).resolves.toMatchObject({
      reviewCard: recordedReview,
      resumeFileName: null,
      resumeFilePath: null,
      earlierSendForm: {
        filledFieldCount: 1,
        attachedFileNames: ["sent-resume.pdf"],
      },
    });
    expect(mocks.getAttemptProgress).toHaveBeenCalledExactlyOnceWith(3, 1);
  });

  it.each([true, false])(
    "Open delegates the retained page or URL to the service and never opens an unrelated active tab: %s",
    async (opened) => {
      mocks.openApplication.mockResolvedValue({ opened, retained: opened });
      expect(
        await executeApplicationStoreCommand("open-application", { id: 3 }),
      ).toEqual({ opened, retained: opened });
      expect(mocks.openApplication).toHaveBeenCalledWith(3);
      expect(mocks.browserCommand).not.toHaveBeenCalled();
      // Opening is the person's own start: a browser they closed may reopen.
      expect(runtime.noteExplicitUserStart).toHaveBeenCalledTimes(1);
    },
  );
  it("rejects a malformed selection before anything is queued", async () => {
    await expect(
      executeApplicationStoreCommand("apply-jobs", {
        selection: { ids: [-1] },
      }),
    ).rejects.toMatchObject({ name: "ZodError" });
  });

  it("reads a list with the query's defaults filled in", async () => {
    mocks.listApplications.mockReturnValue({ rows: [], nextCursor: null });
    await expect(
      executeApplicationStoreCommand("list-applications", {
        state: "queued",
        limit: 20,
      }),
    ).resolves.toEqual({ rows: [], nextCursor: null });
    expect(mocks.listApplications).toHaveBeenCalledWith({
      state: "queued",
      cursor: null,
      limit: 20,
    });
  });

  it("does not send the renderer a malformed stop result", async () => {
    mocks.stopApplication.mockResolvedValue({ stopped: "yes" });
    await expect(
      executeApplicationStoreCommand("stop-application", { id: 3 }),
    ).rejects.toMatchObject({ name: "ZodError" });
  });
});
