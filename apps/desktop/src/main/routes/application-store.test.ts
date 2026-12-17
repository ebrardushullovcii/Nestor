import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  ApplicationRowSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  type SubmissionOutcomeRecord,
  type SubmissionOutcomeResolutionInput,
} from "@nestor/contracts";

const mocks = vi.hoisted(() => ({
  listApplications: vi.fn(),
  answer: vi.fn(),
  answerGroup: vi.fn(),
  stopApplication: vi.fn(),
  openApplication: vi.fn(),
  refillForReview: vi.fn(),
  sendPrepared: vi.fn(),
  reportSendByPerson: vi.fn(),
  browserCommand: vi.fn(),
  getApplication: vi.fn(),
  getWork: vi.fn(),
  hasFailedQuestionReview: vi.fn(() => false),
  getResumeArtifact: vi.fn(),
  findResumeArtifact: vi.fn(),
  getSendResumeHash: vi.fn(),
  resumePathsByHash: vi.fn(),
  resumePdfAssetsThrough: vi.fn(),
  openPath: vi.fn(),
  showItemInFolder: vi.fn(),
  getSubmissionReceipt: vi.fn(),
  canResolveUncertainSend: vi.fn(),
  resolveUncertainSend: vi.fn(),
  storeReportSendByPerson: vi.fn(),
  getAttemptProgress: vi.fn(),
  earlierAttemptProgress: vi.fn(),
  needDetails: vi.fn(),
  answeredFields: vi.fn().mockReturnValue([]),
  openExternal: vi.fn(),
  openPersonalHandoff: vi.fn().mockResolvedValue(false),
  getJob: vi.fn(),
  getSubmissionOutcomeRecord: vi.fn(),
  listSubmissionOutcomeRecords: vi.fn(),
  getSubmissionIdempotencyRecord: vi.fn(),
  resolveSubmissionOutcome:
    vi.fn<(input: SubmissionOutcomeResolutionInput) => Promise<unknown>>(),
  reviseKeylessSubmissionOutcome: vi.fn(),
  releaseOwnedTabs: vi.fn(),
}));
vi.mock("../services/browser/companion/load-companion-relay", () => ({
  openPersonalHandoff: mocks.openPersonalHandoff,
}));
vi.mock("electron", () => ({
  shell: {
    openExternal: mocks.openExternal,
    openPath: mocks.openPath,
    showItemInFolder: mocks.showItemInFolder,
  },
}));
vi.mock("../services/job-finder/application-store", () => ({
  getApplicationStore: () => ({
    listApplications: mocks.listApplications,
    getApplication: mocks.getApplication,
    getWork: mocks.getWork,
    hasFailedQuestionReview: mocks.hasFailedQuestionReview,
    waitsOnFile: () => false,
    getResumeArtifact: mocks.getResumeArtifact,
    findResumeArtifact: mocks.findResumeArtifact,
    getSendResumeHash: mocks.getSendResumeHash,
    resumePathsByHash: mocks.resumePathsByHash,
    resumePdfAssetsThrough: mocks.resumePdfAssetsThrough,
    getSubmissionReceipt: mocks.getSubmissionReceipt,
    canResolveUncertainSend: mocks.canResolveUncertainSend,
    resolveUncertainSend: mocks.resolveUncertainSend,
    reportSendByPerson: mocks.storeReportSendByPerson,
    getAttemptProgress: mocks.getAttemptProgress,
    earlierAttemptProgress: mocks.earlierAttemptProgress,
    needsYou: {
      accessForApplication: () => [],
      details: mocks.needDetails,
      answeredFields: mocks.answeredFields,
      answer: mocks.answer,
      answerGroup: mocks.answerGroup,
      changeAnswers: (update: () => unknown) => ({
        value: update(), undoCount: 0, undoId: null, answerChanges: [],
      }),
    },
  }),
}));
vi.mock("../services/job-store", () => ({
  getJobStore: () => ({ getJob: mocks.getJob }),
}));
vi.mock("../services/send-guards", () => ({
  getSendGuards: () => ({
    getSubmissionOutcomeRecord: mocks.getSubmissionOutcomeRecord,
    listSubmissionOutcomeRecords: mocks.listSubmissionOutcomeRecords,
    getSubmissionIdempotencyRecord: mocks.getSubmissionIdempotencyRecord,
    resolveSubmissionOutcome: mocks.resolveSubmissionOutcome,
    reviseKeylessSubmissionOutcome: mocks.reviseKeylessSubmissionOutcome,
  }),
}));
vi.mock("../services/job-finder/test-api", () => ({
  isDesktopTestApiEnabled: () => false,
}));
vi.mock("../services/applications", () => ({
  getApplicationService: () =>
    Promise.resolve({
      stopApplication: mocks.stopApplication,
      open: mocks.openApplication,
      refillForReview: mocks.refillForReview,
      sendPrepared: mocks.sendPrepared,
      reportSendByPerson: mocks.reportSendByPerson,
    }),
}));
vi.mock("../services/browser/load-embedded-browser", () => ({
  loadEmbeddedBrowser: () => Promise.resolve({ command: mocks.browserCommand }),
}));
vi.mock("../services/browser/embedded-browser", () => ({
  getEmbeddedBrowser: () => ({ releaseOwnedTabs: mocks.releaseOwnedTabs }),
}));
const runtime = vi.hoisted(() => ({ noteExplicitUserStart: vi.fn() }));
vi.mock("../services/job-finder/runtime", () => ({
  startJobFinderRuntime: () => Promise.resolve({}),
  noteExplicitUserStart: runtime.noteExplicitUserStart,
}));

import { getApplicationStore } from "../services/job-finder/application-store";
import { readApplicationRecord } from "./application-record";
import { executeApplicationStoreCommand } from "./application-store";
import { runNeedsYouCommand } from "./needs-you";
import { createNeedsYouTriageRunner } from "./needs-you-triage";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listSubmissionOutcomeRecords.mockResolvedValue([]);
});

it("clears the browser stop only for a person's answer that actually resumes work", async () => {
  mocks.needDetails.mockReturnValue(null);
  mocks.listApplications.mockReturnValue({ rows: [] });
  const input = { id: 1, answer: "Yes", remember: false };
  mocks.answer.mockReturnValueOnce({ resolved: true, queued: 0 })
    .mockReturnValue({ resolved: true, queued: 1 });
  await runNeedsYouCommand("answer_need", input, "screen");
  await runNeedsYouCommand("answer_need", input);
  expect(runtime.noteExplicitUserStart).not.toHaveBeenCalled();
  await runNeedsYouCommand("answer_need", input, "screen");
  expect(runtime.noteExplicitUserStart).toHaveBeenCalledTimes(1);
});

it("distinguishes Workbench answer-and-resume from just saving a profile fact", async () => {
  const startApplying = vi.fn().mockResolvedValue(undefined);
  const triage = createNeedsYouTriageRunner({ store: getApplicationStore, startApplying });
  const result = { queued: 0, resolved: 1, savedToProfile: true, rechecking: 0, leftOpen: [], undoId: 1 };
  const input = { taskIds: [1], answer: "Yes", answerScope: "global" };
  mocks.answerGroup.mockReturnValueOnce(result)
    .mockReturnValueOnce({ ...result, queued: 1 })
    .mockReturnValueOnce({ ...result, rechecking: 1 });
  await triage("answer_needs_you_group", input);
  await triage("answer_needs_you_group", input);
  await triage("answer_needs_you_group", input);
  expect(startApplying.mock.calls).toEqual([[false], [true], [true]]);
});

it("routes a blocked posting to the system browser or to its retained application on request", async () => {
  const blockedUrl = "https://apply.example.test/posting/apply";
  mocks.needDetails.mockReturnValue({
    task: { blockedUrl: `${blockedUrl}?token=expired#challenge` },
    applications: [{ id: 9 }],
  });
  mocks.openApplication.mockResolvedValue({ opened: true, retained: true });
  await expect(runNeedsYouCommand("open_need", { id: 3 })).resolves.toBe(true);
  expect(mocks.openExternal).toHaveBeenCalledExactlyOnceWith(blockedUrl);
  expect(mocks.openApplication).not.toHaveBeenCalled();
  await expect(
    runNeedsYouCommand("open_need", { id: 3, browser: "nestor" }),
  ).resolves.toBe(true);
  expect(mocks.openApplication).toHaveBeenCalledExactlyOnceWith(9, 3);
  expect(mocks.openExternal).toHaveBeenCalledOnce();
});

it("opens a personal handoff in the selected profile and never falls through to another profile on error", async () => {
  const blockedUrl = "https://apply.example.test/job";
  mocks.needDetails.mockReturnValue({ task: { blockedUrl }, applications: [] });
  mocks.openPersonalHandoff.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("Offline"));
  await expect(runNeedsYouCommand("open_need", { id: 7 })).resolves.toBe(true);
  expect(mocks.openPersonalHandoff).toHaveBeenCalledWith(7, blockedUrl);
  await expect(runNeedsYouCommand("open_need", { id: 7 })).rejects.toThrow("Offline");
  expect(mocks.openExternal).not.toHaveBeenCalled();
  expect(mocks.openApplication).not.toHaveBeenCalled();
});

// The preload passes these calls through, so main is where they are checked.
describe("application commands in main", () => {
  describe("sent resume", () => {
    const at = "2026-11-28T17:58:29.000Z";
    const target = { id: 5 };
    const attachment = {
      label: "Your CV",
      field: "Upload",
      fileName: "resume.pdf",
    };

    function recordFiles(attachments: object[]) {
      mocks.earlierAttemptProgress.mockReturnValue([
        {
          attempt: 1,
          sends: [
            {
              sendCallId: "press",
              review: { siteLabel: "Replica", preparedAt: at, attachments },
            },
          ],
        },
      ]);
    }

    async function writePdf(name: string, content: string) {
      const directory = await mkdtemp(
        path.join(tmpdir(), "nestor-sent-record-"),
      );
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      const filePath = path.join(directory, name);
      const bytes = Buffer.from("%PDF-1.4\n" + content);
      await writeFile(filePath, bytes);
      return {
        filePath,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }

    async function writeDocx(name: string, content: string) {
      const directory = await mkdtemp(
        path.join(tmpdir(), "nestor-sent-docx-"),
      );
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      const filePath = path.join(directory, name);
      const bytes = Buffer.concat([
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        Buffer.from(content, "utf8"),
      ]);
      await writeFile(filePath, bytes);
      return {
        filePath,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }

    beforeEach(() => {
      mocks.getApplication.mockReturnValue({
        id: 5,
        jobId: 11,
        mode: "autonomous_submit",
        title: "Designer",
        company: "Replica",
        location: "Remote",
        state: "submitted",
        attempt: 2,
        updatedAt: at,
        queuedAt: at,
        submittedAt: at,
        error: null,
      });
      mocks.getWork.mockReturnValue(null);
      mocks.getSubmissionReceipt.mockReturnValue({
        id: "receipt",
        preflightId: "preflight",
        idempotencyKey: "press",
        authorityEnvelopeId: "authority",
        authorityRevision: 1,
        runId: "application_run_5",
        resultId: "application_5_attempt_1",
        jobId: "11",
        applicationRecordId: "application_5",
        outcome: "submitted",
        attemptedAt: at,
        verifiedAt: at,
        evidence: [
          {
            id: "confirmation",
            kind: "employer_site_state",
            observedAt: at,
            destination: {
              origin: "https://replica.test",
              safePath: "/thanks",
            },
            artifactRefId: null,
            summary: "Application received.",
          },
        ],
        retry: { eligible: false, blockReason: "submission_confirmed" },
      });
      mocks.earlierAttemptProgress.mockReturnValue([]);
      mocks.getResumeArtifact.mockReturnValue(null);
      mocks.findResumeArtifact.mockReturnValue(null);
      mocks.getSendResumeHash.mockReturnValue(null);
      mocks.resumePathsByHash.mockReturnValue([]);
      mocks.resumePdfAssetsThrough.mockReturnValue([]);
      mocks.openPath.mockResolvedValue("");
    });

    it("keeps review recovery available for a failed start with an unanswered earlier draft", async () => {
      mocks.getApplication.mockReturnValue({
        ...ApplicationRowSchema.parse(mocks.getApplication()),
        state: "failed",
        submittedAt: null,
      });
      mocks.getSubmissionReceipt.mockReturnValue(null);
      mocks.getWork.mockReturnValue({
        attempt: 1,
        execution: { state: "paused" },
        reviewCard: { siteLabel: "Replica", preparedAt: at, attachments: [attachment] },
      });
      mocks.hasFailedQuestionReview.mockReturnValueOnce(true);
      const read = async () => (await readApplicationRecord(getApplicationStore(), target.id))?.details;
      expect((await read())?.failedQuestionReview).toBe(true);
      expect(mocks.hasFailedQuestionReview).toHaveBeenCalledWith(target.id, 2);
      expect((await read())?.failedQuestionReview).toBeUndefined();
    });

    it("shows only the numeric position of the current handoff before any send", async () => {
      mocks.getApplication.mockReturnValue({
        ...ApplicationRowSchema.parse(mocks.getApplication()),
        state: "needs_you",
        submittedAt: null,
      });
      mocks.getSubmissionReceipt.mockReturnValue(null);
      mocks.getAttemptProgress.mockReturnValueOnce({
        step: { index: 3, total: 4, label: "Private page text" },
      });
      const details = (await readApplicationRecord(getApplicationStore(), target.id))?.details;
      expect(details?.handoffStep).toEqual({ index: 3, total: 4 });
      expect(mocks.getAttemptProgress).toHaveBeenCalledWith(target.id, 2);
      mocks.getAttemptProgress.mockReturnValueOnce({
        step: { index: null, total: null, label: "Review" },
      });
      expect((await readApplicationRecord(getApplicationStore(), target.id))?.details.handoffStep)
        .toBeUndefined();
    });

    it("reports the saved instruction of the exact send, never a later choice", async () => {
      const review = { siteLabel: "Replica", preparedAt: at };
      const first = { sendCallId: "press", review };
      const saved = { ...first, eligibilityInstruction: "always_apply" };
      const details = async () =>
        (await readApplicationRecord(getApplicationStore(), target.id))?.details;
      mocks.earlierAttemptProgress.mockReturnValue([
        { attempt: 1, sends: [first, { ...saved, sendCallId: "other" }] },
      ]);
      const decision = {
        fieldKey: "eligibility_conflict_confirm:5",
        answer: "Always apply to jobs I pick",
        savedAt: Date.parse(at),
      };
      mocks.answeredFields.mockReturnValueOnce([{ ...decision, savedAt: decision.savedAt + 1 }]);
      expect((await details())?.eligibilityChoice).toBeUndefined();
      mocks.answeredFields.mockReturnValueOnce([decision]);
      expect((await details())?.eligibilityChoice).toBe("always_for_picks");
      mocks.answeredFields.mockReturnValueOnce([
        { ...decision, answer: "Apply anyway (this job)" },
      ]);
      expect((await details())?.eligibilityChoice).toBe("this_job");
      mocks.earlierAttemptProgress.mockReturnValue([{ attempt: 1, sends: [saved] }]);
      expect((await details())?.eligibilityChoice).toBe("saved_setting");
    });

    it.each([
      { state: "stopped", attempt: 2, snapshot: true },
      { state: "failed", attempt: 2, snapshot: true },
      { state: "stopped", attempt: 1, snapshot: true },
      { state: "stopped", attempt: 1, snapshot: false },
    ])(
      "keeps the exact filled form for a not-sent receipt ($state, attempt $attempt, snapshot $snapshot)",
      async ({ state, attempt, snapshot }) => {
        mocks.getApplication.mockReturnValue({
          ...ApplicationRowSchema.parse(mocks.getApplication()),
          state,
          submittedAt: null,
        });
        const receipt = SubmissionOutcomeRecordSchema.parse(
          mocks.getSubmissionReceipt(),
        );
        mocks.getSubmissionReceipt.mockReturnValue({
          ...receipt,
          resultId: `application_5_attempt_${attempt}`,
          outcome: "not_submitted",
          evidence: [
            {
              ...receipt.evidence[0]!,
              kind: state === "stopped" ? "operator_confirmation" : "employer_site_state",
              summary: "Not sent.",
            },
          ],
          retry: { eligible: false, blockReason: "policy_decision" },
        });
        const review = {
          siteLabel: "Replica",
          preparedAt: at,
          attachments: [attachment],
          answers: [
            { question: "City", answer: "Berlin", source: "Profile", written: true },
          ],
        };
        const otherReview = {
          ...review,
          attachments: [{ ...attachment, fileName: "other.pdf" }],
          answers: [],
        };
        const progress = {
          sends: [
            { sendCallId: "other-press", review: otherReview },
            ...(snapshot ? [{ sendCallId: receipt.idempotencyKey, review }] : []),
          ],
        };
        mocks.getAttemptProgress.mockReturnValue(attempt === 2 ? progress : null);
        mocks.earlierAttemptProgress.mockReturnValue(
          attempt === 1 ? [{ attempt, ...progress }] : [],
        );
        // A crash can leave only the saved send. A later run can have its own draft.
        mocks.getWork.mockReturnValue(
          attempt === 2 ? null : { attempt: 2, execution: {}, reviewCard: otherReview },
        );
        mocks.getResumeArtifact.mockReturnValue({
          fileName: "other.pdf",
          filePath: "/tmp/replica/other.pdf",
        });
        await expect(
          executeApplicationStoreCommand("get-application-details", target),
        ).resolves.toMatchObject({
          reviewCard: snapshot ? review : null,
          receipt: { outcome: "not_submitted" },
          resumeFileName: null,
          resumeFilePath: null,
          sentResume: null,
        });
      },
    );

    it.each(["pdf", "docx"])(
      "offers the exact %s file in a rejected-send handoff only while its bytes match",
      async (format) => {
        const pdf = await writePdf("resume.pdf", "selected for this application");
        const docx = await writeDocx("resume.docx", "Word copy of the same resume");
        const uploaded = format === "pdf" ? pdf : docx;
        const fileName = `resume.${format}`;
        const application = ApplicationRowSchema.parse(mocks.getApplication());
        mocks.getApplication.mockReturnValue({
          ...application,
          state: "needs_you",
          submittedAt: null,
        });
        const receipt = SubmissionOutcomeRecordSchema.parse(mocks.getSubmissionReceipt());
        mocks.getSubmissionReceipt.mockReturnValue({
          ...receipt,
          outcome: "not_submitted",
          resultId: "application_5_attempt_2",
          retry: { eligible: false, blockReason: "policy_decision" },
        });
        mocks.getResumeArtifact.mockReturnValue({
          ...pdf,
          id: "current",
          fileName: "resume.pdf",
          docx: { ...docx, fileName: "resume.docx" },
        });
        const review = {
          siteLabel: "Replica",
          preparedAt: at,
          attachments: [{ ...attachment, fileName, savedSha256: uploaded.sha256 }],
        };
        mocks.getAttemptProgress.mockReturnValue({
          sends: [{ sendCallId: receipt.idempotencyKey, review }],
        });
        const details = () => executeApplicationStoreCommand("get-application-details", target);
        await expect(details()).resolves.toMatchObject({
          resumeFileName: fileName,
          resumeFilePath: await realpath(uploaded.filePath),
          resumeAttachmentIndexes: [0],
          sentResume: null,
        });
        expect(mocks.getResumeArtifact).toHaveBeenCalledWith(5, 2);
        await writeFile(uploaded.filePath, "different draft");
        await expect(details()).resolves.toMatchObject({
          resumeFileName: null,
          resumeFilePath: null,
          reviewCard: { attachments: review.attachments },
        });
      },
    );

    it("links a prepared resume by uploaded bytes or its live catalog entry, never the name alone", async () => {
      mocks.getApplication.mockReturnValue({
        id: 5,
        jobId: 11,
        mode: "autonomous_submit",
        title: "Designer",
        company: "Replica",
        location: "Remote",
        state: "needs_you",
        attempt: 2,
        updatedAt: at,
        queuedAt: at,
        submittedAt: null,
        error: null,
      });
      const sha256 = "a".repeat(64);
      const documentId = "document_resume_current";
      const attachments = [
        attachment,
        { ...attachment, documentId, savedSha256: "b".repeat(64) },
        { ...attachment, documentId, retained: true },
        { ...attachment, documentId },
        { ...attachment, savedSha256: sha256, retained: true },
        { ...attachment, documentId: "document_portfolio" },
      ];
      mocks.getSubmissionReceipt.mockReturnValue(null);
      mocks.getWork.mockReturnValue({
        attempt: 2,
        execution: {},
        reviewCard: { siteLabel: "Replica", preparedAt: at, attachments },
      });
      mocks.getResumeArtifact.mockReturnValue({
        id: "current",
        fileName: attachment.fileName,
        filePath: "/replica/resume.pdf",
        sha256,
      });
      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        resumeAttachmentIndexes: [3, 4],
      });
    });

    it("verifies the retained upload against its own digest after the preparation resume was rewritten", async () => {
      const uploaded = await writePdf(attachment.fileName, "original upload");
      const prepared = await writePdf(
        attachment.fileName,
        "rewritten preparation",
      );
      const sent = {
        id: "earlier",
        fileName: attachment.fileName,
        level: "tailored",
        textContent: "Original resume text",
        ...uploaded,
      };
      mocks.getResumeArtifact.mockReturnValue({
        id: "later",
        fileName: attachment.fileName,
        level: "aggressive",
        ...prepared,
      });
      mocks.getSendResumeHash.mockReturnValue(prepared.sha256);
      mocks.findResumeArtifact.mockReturnValue(sent);
      recordFiles([
        { ...attachment, fileName: "unconfirmed.pdf", retained: true },
        {
          ...attachment,
          documentId: "document_resume_earlier",
          retained: true,
          savedSha256: uploaded.sha256,
        },
      ]);

      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        sentResume: {
          provenance: "verified_sent_pdf",
          fileName: attachment.fileName,
          available: true,
          level: "tailored",
          textContent: "Original resume text",
        },
        resumeFilePath: null,
      });
      await expect(
        executeApplicationStoreCommand("preview-application-resume", target),
      ).resolves.toEqual(Buffer.from("%PDF-1.4\noriginal upload"));
      expect(mocks.getResumeArtifact).toHaveBeenCalledWith(5, 1);
      expect(mocks.findResumeArtifact).toHaveBeenCalledWith(
        5,
        "earlier",
        1,
        uploaded.sha256,
      );
      await expect(
        executeApplicationStoreCommand("open-application-resume", target),
      ).resolves.toBe("opened");
      expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
        await realpath(uploaded.filePath),
      );
      await expect(
        executeApplicationStoreCommand("reveal-application-resume", target),
      ).resolves.toBe("revealed");
      expect(mocks.showItemInFolder).toHaveBeenCalledExactlyOnceWith(
        await realpath(uploaded.filePath),
      );
      await expect(
        executeApplicationStoreCommand("open-application-resume", {
          ...target,
          path: prepared.filePath,
        }),
      ).rejects.toMatchObject({ name: "ZodError" });

      await rm(uploaded.filePath);
      await expect(
        executeApplicationStoreCommand("open-application-resume", target),
      ).resolves.toBe("unavailable");
      expect(mocks.openPath).toHaveBeenCalledOnce();
      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        sentResume: {
          provenance: "unavailable",
          fileName: attachment.fileName,
          available: false,
          textContent: "Original resume text",
        },
      });
    });

    it.each([
      {
        name: "no review card",
        files: null,
        provenance: "archived_no_pdf_upload_recorded",
      },
      {
        name: "an empty attachment list",
        files: [],
        provenance: "archived_no_pdf_upload_recorded",
      },
      {
        name: "only a non-PDF attachment",
        files: [{ ...attachment, fileName: "form.txt" }],
        provenance: "archived_no_pdf_upload_recorded",
      },
      {
        name: "a filename-only PDF attachment",
        files: [attachment],
        provenance: "archived_attachment_unconfirmed",
      },
      {
        name: "only a cover-letter PDF attachment",
        files: [
          {
            ...attachment,
            documentId: "document_cover_letter_1",
            fileName: "letter.pdf",
          },
        ],
        provenance: "archived_attachment_unconfirmed",
      },
    ])(
      "finds a preflight-matched archive with $name",
      async ({ files, provenance }) => {
        const archive = await writePdf(
          attachment.fileName,
          "preflight archive",
        );
        if (files) recordFiles(files);
        mocks.getSendResumeHash.mockReturnValue(archive.sha256);
        mocks.resumePathsByHash.mockReturnValue([archive.filePath]);

        await expect(
          executeApplicationStoreCommand("get-application-details", target),
        ).resolves.toMatchObject({
          receipt: { outcome: "submitted" },
          reviewCard: files ? { attachments: files } : null,
          sentResume: {
            provenance,
            fileName: attachment.fileName,
            available: true,
            matchesPreflightHash: true,
          },
        });
        await expect(
          executeApplicationStoreCommand("preview-application-resume", target),
        ).resolves.toEqual(Buffer.from("%PDF-1.4\npreflight archive"));
        expect(mocks.resumePathsByHash).toHaveBeenCalledWith(
          11,
          archive.sha256,
        );
        await expect(
          executeApplicationStoreCommand("open-application-resume", target),
        ).resolves.toBe("opened");
        expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
          await realpath(archive.filePath),
        );
        await expect(
          executeApplicationStoreCommand("reveal-application-resume", target),
        ).resolves.toBe("revealed");
        expect(mocks.showItemInFolder).toHaveBeenCalledExactlyOnceWith(
          await realpath(archive.filePath),
        );

        // Check again when the action runs, since the file can change after rendering.
        await writeFile(archive.filePath, "%PDF-1.4\nreplacement");
        await expect(
          executeApplicationStoreCommand("preview-application-resume", target),
        ).resolves.toBeNull();
        await expect(
          executeApplicationStoreCommand("open-application-resume", target),
        ).resolves.toBe("unavailable");
        await expect(
          executeApplicationStoreCommand("reveal-application-resume", target),
        ).resolves.toBe("unavailable");
        expect(mocks.openPath).toHaveBeenCalledOnce();
        expect(mocks.showItemInFolder).toHaveBeenCalledOnce();
      },
    );

    it.each(["earlier send", "earlier attempt", "attempt zero"] as const)(
      "keeps the submitted receipt's provenance with PDF evidence from %s",
      async (when) => {
        const archive = await writePdf("current.pdf", "current archive");
        const uploaded = await writePdf("prior.pdf", "prior upload");
        mocks.getSendResumeHash.mockReturnValue(archive.sha256);
        mocks.resumePathsByHash.mockReturnValue([archive.filePath]);
        const review = (attachments: object[]) => ({
          siteLabel: "Replica",
          preparedAt: at,
          attachments,
        });
        const earlier = {
          sendCallId: "previous",
          review: review([
            {
              ...attachment,
              fileName: "prior.pdf",
              savedSha256: uploaded.sha256,
            },
          ]),
        };
        const current = { sendCallId: "press", review: review([]) };
        const later = {
          sendCallId: "after-receipt",
          review: review([
            {
              ...attachment,
              fileName: "later.pdf",
              savedSha256: uploaded.sha256,
            },
          ]),
        };
        const savedReceipt = SubmissionOutcomeRecordSchema.parse(
          mocks.getSubmissionReceipt(),
        );
        mocks.getSubmissionReceipt.mockReturnValue({
          ...savedReceipt,
          resultId: "application_5_attempt_2",
        });
        mocks.getAttemptProgress.mockReturnValue({
          sends:
            when === "earlier send"
              ? [earlier, current, later]
              : [current, later],
        });
        mocks.earlierAttemptProgress.mockReturnValue(
          when === "earlier send"
            ? []
            : [{ attempt: when === "attempt zero" ? 0 : 1, sends: [earlier] }],
        );

        const result = await readApplicationRecord(getApplicationStore(), 5);
        expect(result?.details).toMatchObject({
          receipt: { idempotencyKey: "press" },
          sentResume: {
            provenance: "archived_no_pdf_upload_recorded",
            fileName: "current.pdf",
            matchesPreflightHash: true,
          },
        });
        expect(result?.details.earlierPdfUpload).toEqual(
          when === "attempt zero"
            ? undefined
            : {
                attempt: when === "earlier attempt" ? 1 : 2,
                recordedAt: at,
                fileName: "prior.pdf",
              },
        );
        expect(result?.pdfBytes).toEqual(
          Buffer.from("%PDF-1.4\ncurrent archive"),
        );
      },
    );

    it("finds the receipt attempt's archived artifact without form progress or a preflight digest", async () => {
      const archive = await writePdf(attachment.fileName, "attempt archive");
      mocks.getResumeArtifact.mockImplementation(
        (_: number, attempt: number) =>
          attempt === 1
            ? {
                ...archive,
                fileName: attachment.fileName,
                level: "tailored",
                textContent: "Saved text",
              }
            : null,
      );

      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        reviewCard: null,
        sentResume: {
          provenance: "archived_no_pdf_upload_recorded",
          fileName: attachment.fileName,
          available: true,
          matchesPreflightHash: false,
          level: "tailored",
          textContent: "Saved text",
        },
      });
      expect(mocks.getResumeArtifact).toHaveBeenCalledExactlyOnceWith(5, 1);
      await expect(
        executeApplicationStoreCommand("open-application-resume", target),
      ).resolves.toBe("opened");
      expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
        await realpath(archive.filePath),
      );
    });

    it("uses a matching historical job asset without a review card, attempt artifact or preflight digest", async () => {
      const wrong = await writePdf("wrong.pdf", "wrong bytes");
      const archive = await writePdf(attachment.fileName, "job archive");
      mocks.resumePdfAssetsThrough.mockReturnValue([
        { ...wrong, sha256: archive.sha256 },
        archive,
      ]);

      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        receipt: { outcome: "submitted" },
        reviewCard: null,
        sentResume: {
          provenance: "archived_no_pdf_upload_recorded",
          fileName: attachment.fileName,
          available: true,
          matchesPreflightHash: false,
        },
      });
      expect(mocks.resumePdfAssetsThrough).toHaveBeenCalledExactlyOnceWith(
        11,
        Date.parse(at),
      );
      await expect(
        executeApplicationStoreCommand("reveal-application-resume", target),
      ).resolves.toBe("revealed");
      expect(mocks.showItemInFolder).toHaveBeenCalledExactlyOnceWith(
        await realpath(archive.filePath),
      );
    });

    it.each([false, true])(
      "uses only a matching send snapshot after an operator confirmation (snapshot=%s)",
      async (hasSnapshot) => {
        const pdf = await writePdf(attachment.fileName, "prepared PDF");
        const receipt = SubmissionOutcomeRecordSchema.parse(
          mocks.getSubmissionReceipt(),
        );
        mocks.getSubmissionReceipt.mockReturnValue({
          ...receipt,
          resultId: "application_5_attempt_2",
          evidence: [
            { ...receipt.evidence[0]!, kind: "operator_confirmation" },
          ],
        });
        const review = {
          siteLabel: "Replica",
          preparedAt: at,
          answers: [
            {
              question: "Location",
              answer: "Berlin",
              source: "Profile",
              written: false,
            },
          ],
          attachments: [{ ...attachment, savedSha256: pdf.sha256 }],
        };
        mocks.resumePathsByHash.mockReturnValue([pdf.filePath]);
        mocks.getWork.mockReturnValue({
          attempt: 2,
          execution: {},
          reviewCard: review,
        });
        mocks.getResumeArtifact.mockReturnValue({
          ...pdf,
          fileName: attachment.fileName,
        });
        mocks.getAttemptProgress.mockReturnValue({
          sends: [
            {
              sendCallId: hasSnapshot
                ? receipt.idempotencyKey
                : "different-press",
              review,
            },
          ],
        });

        await expect(
          executeApplicationStoreCommand("get-application-details", target),
        ).resolves.toMatchObject({
          reviewCard: hasSnapshot ? { answers: review.answers } : null,
          sentResume: {
            provenance: hasSnapshot
              ? "verified_sent_pdf"
              : "archived_no_pdf_upload_recorded",
            available: true,
          },
        });
      },
    );

    it("returns unavailable with filename and text when no digest was recorded", async () => {
      const archive = await writePdf(attachment.fileName, "legacy bytes");
      mocks.getResumeArtifact.mockReturnValue({
        filePath: archive.filePath,
        fileName: attachment.fileName,
        textContent: "Recorded legacy text",
      });

      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        receipt: { outcome: "submitted" },
        reviewCard: null,
        sentResume: {
          provenance: "unavailable",
          fileName: attachment.fileName,
          available: false,
          textContent: "Recorded legacy text",
        },
      });
      await expect(
        executeApplicationStoreCommand("open-application-resume", target),
      ).resolves.toBe("unavailable");
      expect(mocks.openPath).not.toHaveBeenCalled();
    });

    it("keeps mismatched preparation metadata out when no PDF matches the preflight digest", async () => {
      const artifact = await writePdf("preparation.pdf", "wrong digest");
      const preflightHash = createHash("sha256")
        .update("sent PDF")
        .digest("hex");
      mocks.getResumeArtifact.mockReturnValue({
        ...artifact,
        fileName: "preparation.pdf",
        level: "aggressive",
        textContent: "Mismatched preparation text",
      });
      mocks.getSendResumeHash.mockReturnValue(preflightHash);
      mocks.resumePathsByHash.mockReturnValue([artifact.filePath]);

      await expect(
        readApplicationRecord(getApplicationStore(), target.id),
      ).resolves.toMatchObject({
        filePath: null,
        details: {
          sentResume: {
            provenance: "unavailable",
            available: false,
            fileName: null,
            level: null,
            textContent: null,
          },
        },
      });
      expect(mocks.resumePathsByHash).toHaveBeenCalledExactlyOnceWith(
        11,
        preflightHash,
      );
    });

    it.each([undefined, "document_resume_earlier"])(
      "keeps a later attempt's PDF out of a retained upload without a digest (%s)",
      async (documentId) => {
        const replacement = await writePdf(
          attachment.fileName,
          "later attempt",
        );
        mocks.getResumeArtifact.mockReturnValue({
          ...replacement,
          id: "earlier",
          fileName: attachment.fileName,
          level: "aggressive",
          textContent: "Later preparation text",
        });
        mocks.getSendResumeHash.mockReturnValue(replacement.sha256);
        mocks.resumePathsByHash.mockReturnValue([replacement.filePath]);
        mocks.resumePdfAssetsThrough.mockReturnValue([replacement]);
        recordFiles([{ ...attachment, documentId, retained: true }]);

        await expect(
          readApplicationRecord(getApplicationStore(), target.id),
        ).resolves.toMatchObject({
          filePath: null,
          details: {
            sentResume: {
              provenance: "unavailable",
              available: false,
              fileName: attachment.fileName,
              level: null,
              textContent: null,
            },
          },
        });
        expect(mocks.getResumeArtifact).toHaveBeenCalledExactlyOnceWith(5, 1);
        expect(mocks.findResumeArtifact).not.toHaveBeenCalled();
        expect(mocks.resumePathsByHash).not.toHaveBeenCalled();
        expect(mocks.resumePdfAssetsThrough).not.toHaveBeenCalled();
        await expect(
          executeApplicationStoreCommand("open-application-resume", target),
        ).resolves.toBe("unavailable");
        expect(mocks.openPath).not.toHaveBeenCalled();
      },
    );

    it("verifies a sent Word resume alongside an unrelated cover letter PDF without feeding Word bytes to PDF preview", async () => {
      const pdf = await writePdf("jamie-resume.pdf", "approved pdf");
      const docx = await writeDocx("jamie-resume.docx", "approved word");
      mocks.getResumeArtifact.mockReturnValue({
        id: "resume_1",
        fileName: "jamie-resume.pdf",
        filePath: pdf.filePath,
        sha256: pdf.sha256,
        level: "aggressive",
        textContent: "Approved resume text",
        docx: {
          fileName: "jamie-resume.docx",
          filePath: docx.filePath,
          sha256: docx.sha256,
        },
      });
      mocks.getSendResumeHash.mockReturnValue(pdf.sha256);
      mocks.resumePathsByHash.mockReturnValue([pdf.filePath]);
      recordFiles([
        {
          label: "Your CV",
          field: "Resume (DOCX only)",
          documentId: "document_asset_resume_1_docx",
          fileName: "jamie-resume.docx",
          savedSha256: docx.sha256,
          uploadedAt: at,
        },
        {
          label: "Cover Letter",
          field: "Cover Letter",
          documentId: "document_cover_letter_1",
          fileName: "jamie-cover-letter.pdf",
          savedSha256: "f".repeat(64),
          uploadedAt: at,
        },
      ]);

      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        sentResume: {
          provenance: "verified_sent_docx",
          fileName: "jamie-resume.docx",
          available: true,
          level: "aggressive",
          textContent: "Approved resume text",
        },
        resumeFilePath: null,
      });
      await expect(
        executeApplicationStoreCommand("preview-application-resume", target),
      ).resolves.toBeNull();
      await expect(
        executeApplicationStoreCommand("open-application-resume", target),
      ).resolves.toBe("opened");
      expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
        await realpath(docx.filePath),
      );
      await expect(
        executeApplicationStoreCommand("reveal-application-resume", target),
      ).resolves.toBe("revealed");
      expect(mocks.showItemInFolder).toHaveBeenCalledExactlyOnceWith(
        await realpath(docx.filePath),
      );

      // Replacing the Word file with PDF bytes renamed to .docx fails byte & header checks
      // and never falls back to the sibling PDF artifact.
      await writeFile(docx.filePath, Buffer.from("%PDF-1.4\nnot a docx"));
      await expect(
        executeApplicationStoreCommand("open-application-resume", target),
      ).resolves.toBe("unavailable");
      await expect(
        executeApplicationStoreCommand("reveal-application-resume", target),
      ).resolves.toBe("unavailable");
      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        sentResume: {
          provenance: "unavailable",
          fileName: "jamie-resume.docx",
          available: false,
          level: "aggressive",
          textContent: "Approved resume text",
        },
      });
      expect(mocks.openPath).toHaveBeenCalledOnce();
      expect(mocks.showItemInFolder).toHaveBeenCalledOnce();
    });

    it("refuses to point a historical Word upload without archived docx metadata at the sibling PDF", async () => {
      const pdf = await writePdf("jamie-resume.pdf", "approved pdf");
      mocks.getResumeArtifact.mockReturnValue({
        id: "resume_legacy",
        fileName: "jamie-resume.pdf",
        filePath: pdf.filePath,
        sha256: pdf.sha256,
        level: "aggressive",
        textContent: "PDF text should not be claimed for missing Word upload",
      });
      mocks.getSendResumeHash.mockReturnValue(pdf.sha256);
      mocks.resumePathsByHash.mockReturnValue([pdf.filePath]);
      recordFiles([
        {
          label: "Your CV",
          field: "Resume (DOCX only)",
          documentId: "document_asset_resume_legacy_docx",
          fileName: "jamie-resume.docx",
          savedSha256: "e".repeat(64),
          uploadedAt: at,
        },
        {
          label: "Cover Letter",
          field: "Cover Letter",
          documentId: "document_cover_letter_1",
          fileName: "jamie-cover-letter.pdf",
          savedSha256: "f".repeat(64),
          uploadedAt: at,
        },
      ]);

      await expect(
        readApplicationRecord(getApplicationStore(), target.id),
      ).resolves.toMatchObject({
        filePath: null,
        pdfBytes: null,
        details: {
          sentResume: {
            provenance: "unavailable",
            available: false,
            fileName: "jamie-resume.docx",
            level: null,
            textContent: null,
          },
        },
      });
      await expect(
        executeApplicationStoreCommand("open-application-resume", target),
      ).resolves.toBe("unavailable");
      expect(mocks.openPath).not.toHaveBeenCalled();
    });

    it("verifies a retained earlier-attempt Word upload by archived identity and digest", async () => {
      const earlierPdf = await writePdf("resume.pdf", "earlier pdf");
      const earlierDocx = await writeDocx("resume.docx", "earlier word");
      const laterPdf = await writePdf("resume.pdf", "later pdf");
      const laterDocx = await writeDocx("resume.docx", "later word");
      const earlierArtifact = {
        id: "earlier",
        fileName: "resume.pdf",
        filePath: earlierPdf.filePath,
        sha256: earlierPdf.sha256,
        level: "tailored",
        textContent: "Earlier Word resume text",
        docx: {
          fileName: "resume.docx",
          filePath: earlierDocx.filePath,
          sha256: earlierDocx.sha256,
        },
      };
      mocks.getResumeArtifact.mockReturnValue({
        id: "later",
        fileName: "resume.pdf",
        filePath: laterPdf.filePath,
        sha256: laterPdf.sha256,
        level: "aggressive",
        textContent: "Later preparation text",
        docx: {
          fileName: "resume.docx",
          filePath: laterDocx.filePath,
          sha256: laterDocx.sha256,
        },
      });
      // The archive accepts either child or parent digest for this version.
      mocks.findResumeArtifact.mockImplementation(
        (_id: number, artifactId: string, _attempt: number, digest?: string) => {
          if (artifactId !== "earlier") return null;
          if (digest !== undefined && digest !== earlierPdf.sha256 && digest !== earlierDocx.sha256) return null;
          return earlierArtifact;
        },
      );
      mocks.getSendResumeHash.mockReturnValue(laterPdf.sha256);
      recordFiles([
        {
          label: "Your CV",
          field: "Resume",
          fileName: "unconfirmed.docx",
          retained: true,
        },
        {
          label: "Your CV",
          field: "Resume",
          documentId: "document_asset_earlier_docx",
          fileName: "resume.docx",
          retained: true,
          savedSha256: earlierDocx.sha256,
        },
      ]);

      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        sentResume: {
          provenance: "verified_sent_docx",
          fileName: "resume.docx",
          available: true,
          level: "tailored",
          textContent: "Earlier Word resume text",
        },
      });
      await expect(
        executeApplicationStoreCommand("preview-application-resume", target),
      ).resolves.toBeNull();
      await expect(
        executeApplicationStoreCommand("open-application-resume", target),
      ).resolves.toBe("opened");
      expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
        await realpath(earlierDocx.filePath),
      );
    });

    it.each([undefined, "document_asset_earlier_docx"])(
      "keeps a preparation PDF and Word copy out of a retained Word upload without a digest (%s)",
      async (documentId) => {
        const pdf = await writePdf("resume.pdf", "prepared pdf");
        const docx = await writeDocx("resume.docx", "prepared word");
        mocks.getResumeArtifact.mockReturnValue({
          id: "earlier",
          fileName: "resume.pdf",
          filePath: pdf.filePath,
          sha256: pdf.sha256,
          level: "aggressive",
          textContent: "Prepared text",
          docx: {
            fileName: "resume.docx",
            filePath: docx.filePath,
            sha256: docx.sha256,
          },
        });
        mocks.getSendResumeHash.mockReturnValue(docx.sha256);
        mocks.resumePathsByHash.mockReturnValue([docx.filePath, pdf.filePath]);
        mocks.resumePdfAssetsThrough.mockReturnValue([pdf]);
        recordFiles([
          {
            label: "Your CV",
            field: "Resume",
            fileName: "employer-stored-old-cv.docx",
            documentId,
            retained: true,
          },
        ]);

        await expect(
          readApplicationRecord(getApplicationStore(), target.id),
        ).resolves.toMatchObject({
          filePath: null,
          pdfBytes: null,
          details: {
            sentResume: {
              provenance: "unavailable",
              available: false,
              fileName: "employer-stored-old-cv.docx",
              level: null,
              textContent: null,
            },
          },
        });
        expect(mocks.findResumeArtifact).not.toHaveBeenCalled();
        expect(mocks.resumePathsByHash).not.toHaveBeenCalled();
        expect(mocks.resumePdfAssetsThrough).not.toHaveBeenCalled();
      },
    );

    it("does not attribute stale artifact words or files when a Word upload digest differs from artifact.docx", async () => {
      const pdf = await writePdf("resume.pdf", "v1 pdf");
      const v1Docx = await writeDocx("resume.docx", "v1 word");
      mocks.getResumeArtifact.mockReturnValue({
        id: "resume_1",
        fileName: "resume.pdf",
        filePath: pdf.filePath,
        sha256: pdf.sha256,
        level: "tailored",
        textContent: "V1 approved words",
        docx: {
          fileName: "resume.docx",
          filePath: v1Docx.filePath,
          sha256: v1Docx.sha256,
        },
      });
      mocks.getSendResumeHash.mockReturnValue(pdf.sha256);
      recordFiles([
        {
          label: "Your CV",
          field: "Resume",
          documentId: "document_asset_resume_1_docx",
          fileName: "resume.docx",
          savedSha256: "9".repeat(64),
          uploadedAt: at,
        },
      ]);

      await expect(
        readApplicationRecord(getApplicationStore(), target.id),
      ).resolves.toMatchObject({
        filePath: null,
        pdfBytes: null,
        details: {
          sentResume: {
            provenance: "unavailable",
            available: false,
            fileName: "resume.docx",
            level: null,
            textContent: null,
          },
        },
      });
    });

    it("never verifies a filename-only Word attachment and marks the archive unconfirmed", async () => {
      const pdf = await writePdf("resume.pdf", "preflight pdf");
      const docx = await writeDocx("resume.docx", "preflight word");
      mocks.getResumeArtifact.mockReturnValue({
        id: "resume_1",
        fileName: "resume.pdf",
        filePath: pdf.filePath,
        sha256: pdf.sha256,
        level: "light",
        textContent: "Light words",
        docx: {
          fileName: "resume.docx",
          filePath: docx.filePath,
          sha256: docx.sha256,
        },
      });
      mocks.getSendResumeHash.mockReturnValue(pdf.sha256);
      mocks.resumePathsByHash.mockReturnValue([pdf.filePath]);
      recordFiles([
        {
          label: "Your CV",
          field: "Upload",
          fileName: "resume.docx",
        },
      ]);

      await expect(
        readApplicationRecord(getApplicationStore(), target.id),
      ).resolves.toMatchObject({
        details: {
          sentResume: {
            provenance: "archived_attachment_unconfirmed",
            fileName: "resume.pdf",
            available: true,
            matchesPreflightHash: true,
          },
        },
      });
    });

    it("prefers a newer Word resume upload over an earlier PDF when both appear on a card", async () => {
      const pdf = await writePdf("resume.pdf", "step 1 pdf");
      const docx = await writeDocx("resume.docx", "step 2 word");
      mocks.getResumeArtifact.mockReturnValue({
        id: "resume_402",
        fileName: "resume.pdf",
        filePath: pdf.filePath,
        sha256: pdf.sha256,
        level: "aggressive",
        textContent: "Approved words",
        docx: {
          fileName: "resume.docx",
          filePath: docx.filePath,
          sha256: docx.sha256,
        },
      });
      recordFiles([
        {
          label: "Your CV",
          field: "Step 1 Resume",
          documentId: "document_resume_resume_402",
          fileName: "resume.pdf",
          savedSha256: pdf.sha256,
          uploadedAt: "2026-11-28T17:50:00.000Z",
        },
        {
          label: "Your CV",
          field: "Step 2 Word Resume",
          documentId: "document_asset_resume_402_docx",
          fileName: "resume.docx",
          savedSha256: docx.sha256,
          uploadedAt: "2026-11-28T17:55:00.000Z",
        },
      ]);

      await expect(
        readApplicationRecord(getApplicationStore(), target.id),
      ).resolves.toMatchObject({
        filePath: await realpath(docx.filePath),
        pdfBytes: null,
        details: {
          sentResume: {
            provenance: "verified_sent_docx",
            fileName: "resume.docx",
            available: true,
            level: "aggressive",
          },
        },
      });
    });

    it("resolves a preflight-matched archived Word file without a review card and returns null for PDF preview", async () => {
      const pdf = await writePdf("resume.pdf", "pdf copy");
      const docx = await writeDocx("resume.docx", "preflight word archive");
      mocks.getResumeArtifact.mockReturnValue({
        id: "resume_1",
        fileName: "resume.pdf",
        filePath: pdf.filePath,
        sha256: pdf.sha256,
        level: "tailored",
        textContent: "Tailored words",
        docx: {
          fileName: "resume.docx",
          filePath: docx.filePath,
          sha256: docx.sha256,
        },
      });
      mocks.getSendResumeHash.mockReturnValue(docx.sha256);
      mocks.resumePathsByHash.mockReturnValue([docx.filePath]);

      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        reviewCard: null,
        sentResume: {
          provenance: "archived_no_pdf_upload_recorded",
          fileName: "resume.docx",
          available: true,
          matchesPreflightHash: true,
          level: "tailored",
          textContent: "Tailored words",
        },
      });
      await expect(
        executeApplicationStoreCommand("preview-application-resume", target),
      ).resolves.toBeNull();
      await expect(
        executeApplicationStoreCommand("open-application-resume", target),
      ).resolves.toBe("opened");
      expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith(
        await realpath(docx.filePath),
      );
    });

    it("links a prepared form's Word resume by uploaded bytes or catalog id, never filename alone or cross-format", async () => {
      mocks.getApplication.mockReturnValue({
        id: 5,
        jobId: 11,
        mode: "autonomous_submit",
        title: "Designer",
        company: "Replica",
        location: "Remote",
        state: "needs_you",
        attempt: 2,
        updatedAt: at,
        queuedAt: at,
        submittedAt: null,
        error: null,
      });
      const pdfSha = "a".repeat(64);
      const docxSha = "c".repeat(64);
      const docxId = "document_asset_current_docx";
      const docxAttachment = {
        label: "Your CV",
        field: "Upload Word CV",
        fileName: "resume.docx",
      };
      const attachments = [
        docxAttachment,
        { ...docxAttachment, documentId: docxId, savedSha256: "b".repeat(64) },
        { ...docxAttachment, documentId: docxId, retained: true },
        { ...docxAttachment, documentId: docxId },
        { ...docxAttachment, savedSha256: docxSha, retained: true },
        {
          ...docxAttachment,
          documentId: "document_cover_letter_1",
          fileName: "cover-letter.docx",
        },
      ];
      mocks.getSubmissionReceipt.mockReturnValue(null);
      mocks.getWork.mockReturnValue({
        attempt: 2,
        execution: {},
        reviewCard: { siteLabel: "Replica", preparedAt: at, attachments },
      });
      mocks.getResumeArtifact.mockReturnValue({
        id: "current",
        fileName: "resume.pdf",
        filePath: "/replica/resume.pdf",
        sha256: pdfSha,
        docx: {
          fileName: "resume.docx",
          filePath: "/replica/resume.docx",
          sha256: docxSha,
        },
      });
      await expect(
        executeApplicationStoreCommand("get-application-details", target),
      ).resolves.toMatchObject({
        resumeFileName: "resume.docx",
        resumeFilePath: "/replica/resume.docx",
        resumeAttachmentIndexes: [3, 4],
      });
    });

    it("records an earlier Word resume upload beneath archived_no_pdf_upload_recorded", async () => {
      const archive = await writePdf("current.pdf", "current archive");
      mocks.getSendResumeHash.mockReturnValue(archive.sha256);
      mocks.resumePathsByHash.mockReturnValue([archive.filePath]);
      const savedReceipt = SubmissionOutcomeRecordSchema.parse(
        mocks.getSubmissionReceipt(),
      );
      mocks.getSubmissionReceipt.mockReturnValue({
        ...savedReceipt,
        resultId: "application_5_attempt_2",
      });
      mocks.getAttemptProgress.mockReturnValue({
        sends: [
          {
            sendCallId: "press",
            review: { siteLabel: "Replica", preparedAt: at, attachments: [] },
          },
        ],
      });
      mocks.earlierAttemptProgress.mockReturnValue([
        {
          attempt: 1,
          sends: [
            {
              sendCallId: "previous",
              review: {
                siteLabel: "Replica",
                preparedAt: at,
                attachments: [
                  {
                    label: "Your CV",
                    field: "Upload",
                    documentId: "document_asset_resume_1_docx",
                    fileName: "earlier.docx",
                    savedSha256: "d".repeat(64),
                  },
                ],
              },
            },
          ],
        },
      ]);

      const result = await readApplicationRecord(getApplicationStore(), 5);
      expect(result?.details.earlierPdfUpload).toEqual({
        attempt: 1,
        recordedAt: at,
        fileName: "earlier.docx",
      });
    });
  });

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

  it.each([
    {
      sendReviewUrl: null,
      applyUrl: "/posting/apply",
      safePath: "/posting/apply",
    },
    {
      sendReviewUrl: "/process/form?step=2",
      applyUrl: "/posting/apply",
      safePath: "/process/form",
    },
    { sendReviewUrl: null, applyUrl: null, safePath: "/posting" },
  ])(
    "settles a legacy uncertain send using $safePath without a work review card",
    async ({ sendReviewUrl, applyUrl, safePath }) => {
      const origin = "https://apply.example.test";
      const at = "2026-11-01T00:00:00.000Z";
      const lineage = {
        preflightId: "preflight_1",
        idempotencyKey: "send_1",
        authorityEnvelopeId: "authority_1",
        authorityRevision: 1,
        runId: "application_run_3",
        jobId: "12",
        resultId: "application_3_attempt_1",
        applicationRecordId: "application_3",
      };
      const receipt = SubmissionOutcomeRecordSchema.parse({
        ...lineage,
        id: "uncertain_1",
        outcome: "outcome_uncertain",
        attemptedAt: at,
        verifiedAt: null,
        evidence: [],
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      });
      const key = SubmissionIdempotencyRecordSchema.parse({
        ...lineage,
        id: "idempotency_1",
        status: "outcome_uncertain",
        revision: 4,
        createdAt: at,
        updatedAt: at,
        armedAt: at,
        outcomeId: receipt.id,
        outcome: receipt.outcome,
        revokedAt: null,
      });
      mocks.getApplication.mockReturnValue({
        id: 3,
        attempt: 1,
        jobId: 12,
        state: "uncertain",
      });
      mocks.getSubmissionReceipt.mockReturnValue(receipt);
      mocks.getWork.mockReturnValue(null);
      mocks.getAttemptProgress.mockReturnValue({
        sends: [
          {
            sendCallId: "unrelated_send",
            review: { pageUrl: origin + "/unrelated" },
          },
          ...(sendReviewUrl
            ? [
                {
                  sendCallId: receipt.idempotencyKey,
                  review: { pageUrl: origin + sendReviewUrl },
                },
              ]
            : []),
        ],
      });
      mocks.getJob.mockReturnValue({
        url: origin + "/posting",
        applyUrl: applyUrl && origin + applyUrl,
      });
      mocks.getSubmissionOutcomeRecord.mockResolvedValue(receipt);
      mocks.getSubmissionIdempotencyRecord.mockResolvedValue(key);
      mocks.canResolveUncertainSend.mockReturnValue(true);
      mocks.resolveSubmissionOutcome.mockImplementation(
        async (input: SubmissionOutcomeResolutionInput) => {
          await Promise.resolve();
          return {
            status: "recorded",
            outcome: input.outcome,
            idempotency: {
              ...key,
              status: "resolved",
              revision: 5,
              outcome: input.outcome.outcome,
              outcomeId: input.outcome.id,
            },
          };
        },
      );

      await expect(
        executeApplicationStoreCommand("resolve-uncertain-send", {
          id: 3,
          sent: false,
        }),
      ).resolves.toBe(true);
      expect(mocks.resolveSubmissionOutcome).toHaveBeenCalledOnce();
      const resolution = mocks.resolveSubmissionOutcome.mock.calls[0]?.[0];
      if (!resolution) throw new Error("Expected the ledger resolution call.");
      expect(resolution).toMatchObject({
        expectedOutcomeId: receipt.id,
        expectedIdempotencyRevision: 4,
        outcome: {
          ...lineage,
          outcome: "not_submitted",
          evidence: [
            {
              kind: "operator_confirmation",
              destination: { origin, safePath },
            },
          ],
          retry: { eligible: false, blockReason: "policy_decision" },
        },
      });
      expect(mocks.resolveUncertainSend).toHaveBeenCalledExactlyOnceWith(
        3,
        resolution.outcome,
      );
      expect(mocks.releaseOwnedTabs).toHaveBeenCalledExactlyOnceWith(
        receipt.resultId,
        { finished: true },
      );
      expect(mocks.reportSendByPerson).not.toHaveBeenCalled();
      expect(mocks.sendPrepared).not.toHaveBeenCalled();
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

  it("says who stopped: the screen's Stop is the person's, a tool call is the assistant's", async () => {
    mocks.stopApplication.mockResolvedValue(true);
    await executeApplicationStoreCommand("stop-application", { id: 3 });
    await executeApplicationStoreCommand(
      "stop-application",
      { id: 4 },
      { conversationId: "conversation", mode: "autonomous_submit" },
    );
    expect(mocks.stopApplication.mock.calls).toEqual([
      [3, "person"],
      [4, "assistant"],
    ]);
  });

  it.each([false, true])(
    "report-application-send settles EVERY unsettled outcome_uncertain key on a two-key application (sent=%s)",
    async (sent) => {
      const origin = "https://apply.example.test";
      const at1 = "2026-12-01T10:00:00.000Z";
      const at2 = "2026-12-01T10:05:00.000Z";
      const makeEntry = (index: 1 | 2, at: string) => {
        const lineage = {
          preflightId: `preflight_${index}`,
          idempotencyKey: `send_${index}`,
          authorityEnvelopeId: `authority_${index}`,
          authorityRevision: 1,
          runId: "application_run_3",
          jobId: "12",
          resultId: "application_3_attempt_1",
          applicationRecordId: "application_3",
        };
        const outcome = SubmissionOutcomeRecordSchema.parse({
          ...lineage,
          id: `uncertain_${index}`,
          outcome: "outcome_uncertain",
          attemptedAt: at,
          verifiedAt: null,
          evidence: [
            {
              id: `ev_${index}`,
              kind: "employer_site_state",
              observedAt: at,
              destination: { origin, safePath: "/posting/apply" },
              artifactRefId: null,
              summary: `Uncertain press #${index}`,
            },
          ],
          retry: { eligible: false, blockReason: "outcome_uncertain" },
        });
        const key = SubmissionIdempotencyRecordSchema.parse({
          ...lineage,
          id: `idempotency_${index}`,
          status: "outcome_uncertain",
          revision: 4,
          createdAt: at,
          updatedAt: at,
          armedAt: at,
          outcomeId: outcome.id,
          outcome: outcome.outcome,
          revokedAt: null,
        });
        return { outcome, key };
      };
      const first = makeEntry(1, at1);
      const second = makeEntry(2, at2);
      const outcomesById = new Map([
        [first.outcome.id, first.outcome],
        [second.outcome.id, second.outcome],
      ]);
      const keysById = new Map([
        [first.key.idempotencyKey, first.key],
        [second.key.idempotencyKey, second.key],
      ]);

      mocks.getApplication.mockReturnValue({
        id: 3,
        attempt: 1,
        jobId: 12,
        state: "uncertain",
      });
      mocks.getSubmissionReceipt.mockReturnValue(second.outcome);
      mocks.getWork.mockReturnValue(null);
      mocks.getJob.mockReturnValue({
        url: origin + "/posting",
        applyUrl: origin + "/posting/apply",
      });
      mocks.getSubmissionOutcomeRecord.mockImplementation((id: string) =>
        Promise.resolve(outcomesById.get(id) ?? null),
      );
      mocks.listSubmissionOutcomeRecords.mockImplementation(() =>
        Promise.resolve([...outcomesById.values()]),
      );
      mocks.getSubmissionIdempotencyRecord.mockImplementation((key: string) =>
        Promise.resolve(keysById.get(key) ?? null),
      );
      mocks.canResolveUncertainSend.mockReturnValue(true);
      mocks.resolveSubmissionOutcome.mockImplementation(
        async (input: SubmissionOutcomeResolutionInput) => {
          await Promise.resolve();
          const currentKey = keysById.get(input.outcome.idempotencyKey)!;
          const updatedKey = {
            ...currentKey,
            status: "resolved" as const,
            revision: currentKey.revision + 1,
            outcome: input.outcome.outcome,
            outcomeId: input.outcome.id,
          };
          keysById.set(updatedKey.idempotencyKey, updatedKey);
          outcomesById.set(input.outcome.id, input.outcome);
          return {
            status: "recorded",
            outcome: input.outcome,
            idempotency: updatedKey,
          };
        },
      );

      await expect(
        executeApplicationStoreCommand("report-application-send", {
          id: 3,
          sent,
        }),
      ).resolves.toBe(true);

      expect(mocks.resolveSubmissionOutcome).toHaveBeenCalledTimes(2);
      // Verify ZERO unsettled outcome_uncertain keys remain across both keys.
      const finalStates = [...keysById.values()].map((entry) => [
        entry.idempotencyKey,
        entry.outcome,
      ]);
      expect(finalStates).toEqual([
        ["send_1", "not_submitted"],
        ["send_2", sent ? "submitted" : "not_submitted"],
      ]);
      // The records say only what the person chose, never where they
      // checked (they were not asked whether it was the site or email).
      const summaries = mocks.resolveSubmissionOutcome.mock.calls.map(
        ([input]: [SubmissionOutcomeResolutionInput]) =>
          input.outcome.evidence.map((entry) => entry.summary).join(" "),
      );
      expect(summaries).toEqual(
        expect.arrayContaining([
          sent
            ? "You reported that this application was sent."
            : "You reported that this application was not sent.",
        ]),
      );
      for (const summary of summaries)
        expect(summary).not.toMatch(/employer site|email|verified/iu);
    },
  );

  it("resolve-uncertain-send allows and settles a legacy needs_you row holding an unsettled ledger key even when its latest receipt is not_submitted", async () => {
    const origin = "https://apply.example.test";
    const at = "2026-12-01T10:00:00.000Z";
    const uncertainOutcome = SubmissionOutcomeRecordSchema.parse({
      id: "uncertain_legacy_68",
      preflightId: "pf_1",
      idempotencyKey: "send_1",
      authorityEnvelopeId: "env_1",
      authorityRevision: 1,
      runId: "application_run_68",
      jobId: "6691",
      resultId: "application_68_attempt_1",
      applicationRecordId: "application_68",
      outcome: "outcome_uncertain",
      attemptedAt: at,
      verifiedAt: null,
      evidence: [],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    const failedLatestReceipt = SubmissionOutcomeRecordSchema.parse({
      ...uncertainOutcome,
      id: "failed_latest_68",
      preflightId: "pf_2",
      idempotencyKey: "send_2",
      outcome: "not_submitted",
      verifiedAt: "2026-12-01T10:02:00.000Z",
      retry: { eligible: false, blockReason: "policy_decision" },
    });
    mocks.getApplication.mockReturnValue({
      id: 68,
      attempt: 1,
      jobId: 6691,
      state: "needs_you",
    });
    mocks.getSubmissionReceipt.mockReturnValue(failedLatestReceipt);
    mocks.listSubmissionOutcomeRecords.mockResolvedValue([
      uncertainOutcome,
      failedLatestReceipt,
    ]);
    mocks.getSubmissionIdempotencyRecord.mockImplementation((key: string) =>
      Promise.resolve({
        outcomeId:
          key === "send_1" ? uncertainOutcome.id : failedLatestReceipt.id,
      }),
    );
    mocks.reportSendByPerson.mockResolvedValue(true);

    await expect(
      executeApplicationStoreCommand("resolve-uncertain-send", {
        id: 68,
        sent: false,
      }),
    ).resolves.toBe(true);
    expect(mocks.reportSendByPerson).toHaveBeenCalledExactlyOnceWith(68, false);
    expect(origin).toBeTruthy();
  });

  it("report-application-send fails closed when sibling settlement writes fail or are skipped", async () => {
    const origin = "https://apply.example.test";
    const at1 = "2026-12-01T10:00:00.000Z";
    const at2 = "2026-12-01T10:05:00.000Z";
    const makeEntry = (index: 1 | 2, at: string) => {
      const lineage = {
        preflightId: `preflight_${index}`,
        idempotencyKey: `send_${index}`,
        authorityEnvelopeId: `authority_${index}`,
        authorityRevision: 1,
        runId: "application_run_3",
        jobId: "12",
        resultId: "application_3_attempt_1",
        applicationRecordId: "application_3",
      };
      const outcome = SubmissionOutcomeRecordSchema.parse({
        ...lineage,
        id: `uncertain_${index}`,
        outcome: "outcome_uncertain",
        attemptedAt: at,
        verifiedAt: null,
        evidence: [
          {
            id: `ev_${index}`,
            kind: "employer_site_state",
            observedAt: at,
            destination: { origin, safePath: `/posting/step-${index}` },
            artifactRefId: null,
            summary: `Uncertain press #${index}`,
          },
        ],
        retry: { eligible: false, blockReason: "outcome_uncertain" },
      });
      const key = SubmissionIdempotencyRecordSchema.parse({
        ...lineage,
        id: `idempotency_${index}`,
        status: "outcome_uncertain",
        revision: 4,
        createdAt: at,
        updatedAt: at,
        armedAt: at,
        outcomeId: outcome.id,
        outcome: outcome.outcome,
        revokedAt: null,
      });
      return { outcome, key };
    };
    const first = makeEntry(1, at1);
    const second = makeEntry(2, at2);
    const outcomesById = new Map([
      [first.outcome.id, first.outcome],
      [second.outcome.id, second.outcome],
    ]);
    const keysById = new Map([
      [first.key.idempotencyKey, first.key],
      [second.key.idempotencyKey, second.key],
    ]);
    mocks.getApplication.mockReturnValue({
      id: 3,
      attempt: 1,
      jobId: 12,
      state: "uncertain",
    });
    mocks.getSubmissionReceipt.mockReturnValue(second.outcome);
    mocks.getWork.mockReturnValue(null);
    mocks.getJob.mockReturnValue({
      url: origin + "/posting",
      applyUrl: origin + "/posting/apply",
    });
    mocks.getSubmissionOutcomeRecord.mockImplementation((id: string) =>
      Promise.resolve(outcomesById.get(id) ?? null),
    );
    mocks.listSubmissionOutcomeRecords.mockImplementation(() =>
      Promise.resolve([...outcomesById.values()]),
    );
    mocks.getSubmissionIdempotencyRecord.mockImplementation((key: string) =>
      Promise.resolve(keysById.get(key) ?? null),
    );
    mocks.canResolveUncertainSend.mockReturnValue(true);
    mocks.resolveSubmissionOutcome.mockImplementation(
      async (input: SubmissionOutcomeResolutionInput) => {
        await Promise.resolve();
        // Primary succeeds, but sibling write fails with stale revision.
        if (input.outcome.idempotencyKey === "send_1") {
          return {
            status: "stale",
            outcome: null,
            idempotency: keysById.get("send_1")!,
          };
        }
        const currentKey = keysById.get(input.outcome.idempotencyKey)!;
        const updatedKey = {
          ...currentKey,
          status: "resolved" as const,
          revision: currentKey.revision + 1,
          outcome: input.outcome.outcome,
          outcomeId: input.outcome.id,
        };
        keysById.set(updatedKey.idempotencyKey, updatedKey);
        outcomesById.set(input.outcome.id, input.outcome);
        return {
          status: "recorded",
          outcome: input.outcome,
          idempotency: updatedKey,
        };
      },
    );

    await expect(
      executeApplicationStoreCommand("report-application-send", {
        id: 3,
        sent: false,
      }),
    ).resolves.toBe(false);
  });

  it("report-application-send preserves active waiting OTP keys and each sibling's own destination URL, and projects already-submitted siblings without downgrading", async () => {
    const originA = "https://board-a.example.test";
    const originB = "https://board-b.example.test";
    const at1 = "2026-12-01T10:00:00.000Z";
    const at2 = "2026-12-01T10:03:00.000Z";
    const at3 = "2026-12-01T10:05:00.000Z";
    const lineageFor = (index: number) => ({
      preflightId: `pf_${index}`,
      idempotencyKey: `send_${index}`,
      authorityEnvelopeId: `env_${index}`,
      authorityRevision: 1,
      runId: "application_run_3",
      jobId: "12",
      resultId: "application_3_attempt_1",
      applicationRecordId: "application_3",
    });

    // Key 1: active waiting OTP key (MUST NOT be overwritten).
    const waitingOutcome = SubmissionOutcomeRecordSchema.parse({
      ...lineageFor(1),
      id: "waiting_1",
      outcome: "outcome_uncertain",
      attemptedAt: at1,
      verifiedAt: null,
      evidence: [
        {
          id: "ev_1",
          kind: "employer_site_state",
          observedAt: at1,
          destination: { origin: originA, safePath: "/otp-verify" },
          artifactRefId: null,
          summary: "Waiting for emailed verification code.",
        },
      ],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
      browserAction: { reason: "awaiting_email_verification" },
    });
    // Key 2: non-waiting sibling with its own destination originA /form-old.
    const siblingOutcome = SubmissionOutcomeRecordSchema.parse({
      ...lineageFor(2),
      id: "uncertain_2",
      outcome: "outcome_uncertain",
      attemptedAt: at2,
      verifiedAt: null,
      evidence: [
        {
          id: "ev_2",
          kind: "employer_site_state",
          observedAt: at2,
          destination: { origin: originA, safePath: "/form-old" },
          artifactRefId: null,
          summary: "Earlier uncertain press.",
        },
      ],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    // Key 3: primary receipt with destination originB /form-new.
    const primaryOutcome = SubmissionOutcomeRecordSchema.parse({
      ...lineageFor(3),
      id: "uncertain_3",
      outcome: "outcome_uncertain",
      attemptedAt: at3,
      verifiedAt: null,
      evidence: [
        {
          id: "ev_3",
          kind: "employer_site_state",
          observedAt: at3,
          destination: { origin: originB, safePath: "/form-new" },
          artifactRefId: null,
          summary: "Latest uncertain press.",
        },
      ],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });

    const makeKey = (outcome: typeof waitingOutcome) =>
      SubmissionIdempotencyRecordSchema.parse({
        preflightId: outcome.preflightId,
        idempotencyKey: outcome.idempotencyKey,
        authorityEnvelopeId: outcome.authorityEnvelopeId,
        authorityRevision: outcome.authorityRevision,
        runId: outcome.runId,
        jobId: outcome.jobId,
        resultId: outcome.resultId,
        applicationRecordId: outcome.applicationRecordId,
        id: `key_${outcome.idempotencyKey}`,
        status:
          outcome.outcome === "outcome_uncertain"
            ? "outcome_uncertain"
            : "resolved",
        revision: 4,
        createdAt: outcome.attemptedAt,
        updatedAt: outcome.attemptedAt,
        armedAt: outcome.attemptedAt,
        outcomeId: outcome.id,
        outcome: outcome.outcome,
        revokedAt: null,
      });

    const outcomesById = new Map([
      [waitingOutcome.id, waitingOutcome],
      [siblingOutcome.id, siblingOutcome],
      [primaryOutcome.id, primaryOutcome],
    ]);
    const keysById = new Map([
      [waitingOutcome.idempotencyKey, makeKey(waitingOutcome)],
      [siblingOutcome.idempotencyKey, makeKey(siblingOutcome)],
      [primaryOutcome.idempotencyKey, makeKey(primaryOutcome)],
    ]);

    mocks.getApplication.mockReturnValue({
      id: 3,
      attempt: 1,
      jobId: 12,
      state: "uncertain",
    });
    mocks.getSubmissionReceipt.mockReturnValue(primaryOutcome);
    mocks.getWork.mockReturnValue(null);
    mocks.getJob.mockReturnValue({
      url: originB + "/posting",
      applyUrl: originB + "/form-new",
    });
    mocks.getSubmissionOutcomeRecord.mockImplementation((id: string) =>
      Promise.resolve(outcomesById.get(id) ?? null),
    );
    mocks.listSubmissionOutcomeRecords.mockImplementation(() =>
      Promise.resolve([...outcomesById.values()]),
    );
    mocks.getSubmissionIdempotencyRecord.mockImplementation((key: string) =>
      Promise.resolve(keysById.get(key) ?? null),
    );
    mocks.canResolveUncertainSend.mockReturnValue(true);
    const recordedResolutions: SubmissionOutcomeResolutionInput[] = [];
    mocks.resolveSubmissionOutcome.mockImplementation(
      async (input: SubmissionOutcomeResolutionInput) => {
        await Promise.resolve();
        recordedResolutions.push(input);
        const currentKey = keysById.get(input.outcome.idempotencyKey)!;
        const updatedKey = {
          ...currentKey,
          status: "resolved" as const,
          revision: currentKey.revision + 1,
          outcome: input.outcome.outcome,
          outcomeId: input.outcome.id,
        };
        keysById.set(updatedKey.idempotencyKey, updatedKey);
        outcomesById.set(input.outcome.id, input.outcome);
        return {
          status: "recorded",
          outcome: input.outcome,
          idempotency: updatedKey,
        };
      },
    );

    await expect(
      executeApplicationStoreCommand("report-application-send", {
        id: 3,
        sent: false,
      }),
    ).resolves.toBe(true);

    // Waiting OTP key (send_1) MUST stay untouched!
    expect(keysById.get("send_1")?.outcome).toBe("outcome_uncertain");
    expect(keysById.get("send_2")?.outcome).toBe("not_submitted");
    expect(keysById.get("send_3")?.outcome).toBe("not_submitted");
    // Sibling send_2 MUST keep its own original destination (originA /form-old).
    const siblingWrite = recordedResolutions.find(
      (item) => item.outcome.idempotencyKey === "send_2",
    );
    expect(siblingWrite?.outcome.evidence[0]?.destination).toEqual({
      origin: originA,
      safePath: "/form-old",
    });

    // Now test already-submitted sibling: send_4 is already submitted, send_5 is uncertain,
    // user reports sent=false -> send_5 settles to not_submitted, row projects to send_4 (submitted)!
    const alreadySubmitted = SubmissionOutcomeRecordSchema.parse({
      ...lineageFor(4),
      id: "submitted_4",
      outcome: "submitted",
      attemptedAt: at1,
      verifiedAt: at2,
      evidence: [
        {
          id: "ev_4",
          kind: "employer_site_state",
          observedAt: at2,
          destination: { origin: originA, safePath: "/confirmed" },
          artifactRefId: null,
          summary: "Confirmed submitted.",
        },
      ],
      retry: { eligible: false, blockReason: "submission_confirmed" },
    });
    const danglingUncertain = SubmissionOutcomeRecordSchema.parse({
      ...lineageFor(5),
      id: "uncertain_5",
      outcome: "outcome_uncertain",
      attemptedAt: at3,
      verifiedAt: null,
      evidence: [
        {
          id: "ev_5",
          kind: "employer_site_state",
          observedAt: at3,
          destination: { origin: originB, safePath: "/dangling" },
          artifactRefId: null,
          summary: "Dangling uncertain key.",
        },
      ],
      retry: { eligible: false, blockReason: "outcome_uncertain" },
    });
    outcomesById.clear();
    keysById.clear();
    outcomesById.set(alreadySubmitted.id, alreadySubmitted);
    outcomesById.set(danglingUncertain.id, danglingUncertain);
    keysById.set("send_4", {
      ...makeKey(alreadySubmitted),
      status: "resolved",
      outcome: "submitted",
      outcomeId: alreadySubmitted.id,
    });
    keysById.set("send_5", makeKey(danglingUncertain));
    mocks.getSubmissionReceipt.mockReturnValue(danglingUncertain);
    mocks.storeReportSendByPerson.mockReturnValue(true);

    await expect(
      executeApplicationStoreCommand("report-application-send", {
        id: 3,
        sent: false,
      }),
    ).resolves.toBe(true);
    expect(keysById.get("send_5")?.outcome).toBe("not_submitted");
    expect(mocks.storeReportSendByPerson).toHaveBeenCalledExactlyOnceWith(
      3,
      alreadySubmitted,
    );
  });
});

it("reopen-confirmed-send appends an uncertain revision of the confirmed call and never sends", async () => {
  const at = "2026-12-05T10:00:00.000Z";
  const confirmed = SubmissionOutcomeRecordSchema.parse({
    id: "confirmed_7",
    preflightId: "pre_7",
    idempotencyKey: "send_7",
    authorityEnvelopeId: "application_7",
    authorityRevision: 1,
    runId: "application_run_7",
    jobId: "70",
    resultId: "application_7_attempt_1",
    applicationRecordId: "application_7",
    outcome: "submitted",
    attemptedAt: at,
    verifiedAt: at,
    evidence: [
      {
        id: "ev_7",
        kind: "employer_site_state",
        observedAt: at,
        destination: { origin: "https://replica.test", safePath: "/jobs/7" },
        artifactRefId: null,
        summary: "Application scheduled. Undo · 5:00",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  mocks.getApplication.mockReturnValue({
    id: 7,
    jobId: 70,
    state: "submitted",
    attempt: 1,
  });
  mocks.getSubmissionReceipt.mockReturnValue(confirmed);
  mocks.getSubmissionIdempotencyRecord.mockResolvedValue({
    idempotencyKey: "send_7",
    outcomeId: "confirmed_7",
    revision: 1,
  });
  mocks.resolveSubmissionOutcome.mockImplementation((input) =>
    Promise.resolve({ status: "recorded", outcome: input.outcome }),
  );
  const result = (await executeApplicationStoreCommand(
    "reopen-confirmed-send",
    { id: 7, note: "Only said scheduled" },
  )) as { reopened: boolean; outcome?: { outcome: string } };
  expect(result).toMatchObject({
    reopened: true,
    outcome: { outcome: "outcome_uncertain" },
  });
  const [call] = mocks.resolveSubmissionOutcome.mock.calls[0]!;
  expect(call).toMatchObject({
    expectedOutcomeId: "confirmed_7",
    expectedIdempotencyRevision: 1,
    outcome: {
      idempotencyKey: "send_7",
      outcome: "outcome_uncertain",
      verifiedAt: null,
      browserAction: { reason: "reopened_for_check" },
    },
  });
  expect(call.outcome.evidence[0]!.summary).toContain("Only said scheduled");
  expect(mocks.sendPrepared).not.toHaveBeenCalled();
  expect(mocks.reportSendByPerson).not.toHaveBeenCalled();

  // An unconfirmed row is not reopened.
  mocks.getApplication.mockReturnValue({
    id: 7,
    jobId: 70,
    state: "uncertain",
    attempt: 1,
  });
  expect(
    await executeApplicationStoreCommand("reopen-confirmed-send", { id: 7 }),
  ).toEqual({ reopened: false, reason: "not_confirmed" });
  expect(mocks.resolveSubmissionOutcome).toHaveBeenCalledTimes(1);
});

it("reopen-confirmed-send and resolve-uncertain-send handle a legacy row-only confirmation with zero send_keys", async () => {
  const at = "2026-12-05T10:01:00.000Z";
  const legacyConfirmed = SubmissionOutcomeRecordSchema.parse({
    id: "legacy_manual_15",
    preflightId: "person_application_15_attempt_1",
    idempotencyKey: "person_application_15_attempt_1",
    authorityEnvelopeId: "application_15",
    authorityRevision: 1,
    runId: "application_run_15",
    jobId: "150",
    resultId: "application_15_attempt_1",
    applicationRecordId: "application_15",
    outcome: "submitted",
    attemptedAt: "2026-12-05T10:00:00.000Z",
    verifiedAt: at,
    evidence: [
      {
        id: "ev_legacy_15",
        kind: "operator_confirmation",
        observedAt: at,
        destination: { origin: "https://replica.test", safePath: "/jobs/15" },
        artifactRefId: null,
        summary: "The applicant confirmed this application on the employer site.",
      },
    ],
    retry: { eligible: false, blockReason: "submission_confirmed" },
  });
  mocks.getApplication.mockReturnValue({
    id: 15,
    jobId: 150,
    state: "submitted",
    attempt: 1,
  });
  mocks.getSubmissionReceipt.mockReturnValue(legacyConfirmed);
  mocks.getSubmissionIdempotencyRecord.mockResolvedValue(null);
  mocks.reviseKeylessSubmissionOutcome.mockImplementation(
    (input: { previousOutcome: unknown; outcome: unknown }) =>
      Promise.resolve({
        status: "recorded",
        previousOutcome: input.previousOutcome,
        outcome: input.outcome,
      }),
  );

  const reopened = (await executeApplicationStoreCommand(
    "reopen-confirmed-send",
    { id: 15 },
  )) as { reopened: boolean; outcome?: SubmissionOutcomeRecord };
  expect(reopened).toMatchObject({
    reopened: true,
    outcome: {
      outcome: "outcome_uncertain",
      browserAction: { reason: "reopened_for_check" },
    },
  });
  expect(reopened.outcome?.evidence[0]?.summary).toBe(
    "The person reopened this send for checking.",
  );
  expect(reopened.outcome?.evidence[0]?.summary).not.toMatch(
    /\d{4}-\d{2}-\d{2}T/u,
  );
  expect(mocks.reviseKeylessSubmissionOutcome).toHaveBeenCalledTimes(1);
  expect(mocks.resolveSubmissionOutcome).not.toHaveBeenCalled();

  // Settling the reopened legacy row routes through reviseKeylessSubmissionOutcome without touching ApplicationService.
  const reopenedOutcome = reopened.outcome!;
  mocks.getApplication.mockReturnValue({
    id: 15,
    jobId: 150,
    state: "uncertain",
    attempt: 1,
  });
  mocks.getSubmissionReceipt.mockReturnValue(reopenedOutcome);
  mocks.getSubmissionOutcomeRecord.mockResolvedValue(reopenedOutcome);
  mocks.listSubmissionOutcomeRecords.mockResolvedValue([
    legacyConfirmed,
    reopenedOutcome,
  ]);
  mocks.canResolveUncertainSend.mockReturnValue(true);
  mocks.resolveUncertainSend.mockReturnValue(true);

  await expect(
    executeApplicationStoreCommand("resolve-uncertain-send", {
      id: 15,
      sent: false,
    }),
  ).resolves.toBe(true);
  expect(mocks.reviseKeylessSubmissionOutcome).toHaveBeenCalledTimes(2);
  expect(mocks.reportSendByPerson).not.toHaveBeenCalled();
  expect(mocks.sendPrepared).not.toHaveBeenCalled();
});

it("exposes structured refusal and blocker fields on ApplicationDetails without inventing from text", async () => {
  mocks.getApplication.mockReturnValue({
    id: 22,
    jobId: 220,
    mode: "autonomous_submit",
    title: "Staff Engineer",
    company: "Refusal Co",
    location: "Remote",
    state: "failed",
    attempt: 1,
    queuedAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:01:00.000Z",
    submittedAt: null,
    error: "HTTP 403",
  });
  mocks.getWork.mockReturnValue({
    attempt: 1,
    reviewCard: null,
    execution: {
      summary: "Site refused submission.",
      detail: "HTTP 403",
      requestRejected: true,
      blocker: { code: "browser_blocked", detail: "Blocked" },
      siteQuotaReached: {
        origin: "https://refusal.test",
        quote: "Weekly application limit reached",
        scope: "employer",
        employer: "Refusal Co",
      },
    },
  });
  mocks.getSubmissionReceipt.mockReturnValue(null);
  const details = await executeApplicationStoreCommand(
    "get-application-details",
    { id: 22 },
  );
  expect(details).toMatchObject({
    blockerCode: "browser_blocked",
    requestRejected: true,
    siteQuotaReached: {
      origin: "https://refusal.test",
      quote: "Weekly application limit reached",
      scope: "employer",
    },
  });
});

it("only an explicit refill request can restore the specified attempt for review", async () => {
  mocks.refillForReview.mockReturnValue(true);
  await expect(executeApplicationStoreCommand("refill-application", { id: 9 }))
    .rejects.toThrow();
  await expect(executeApplicationStoreCommand("refill-application", { id: 9, attempt: 2 }))
    .resolves.toBe(true);
  expect(mocks.refillForReview).toHaveBeenCalledExactlyOnceWith(9, 2);
  expect(mocks.sendPrepared).not.toHaveBeenCalled();
});
