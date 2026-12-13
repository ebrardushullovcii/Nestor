import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  type SubmissionOutcomeResolutionInput,
} from "@nestor/contracts";

const mocks = vi.hoisted(() => ({
  listApplications: vi.fn(),
  answer: vi.fn(),
  answerGroup: vi.fn(),
  stopApplication: vi.fn(),
  openApplication: vi.fn(),
  sendPrepared: vi.fn(),
  reportSendByPerson: vi.fn(),
  browserCommand: vi.fn(),
  getApplication: vi.fn(),
  getWork: vi.fn(),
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
  openExternal: vi.fn(),
  getJob: vi.fn(),
  getSubmissionOutcomeRecord: vi.fn(),
  listSubmissionOutcomeRecords: vi.fn(),
  getSubmissionIdempotencyRecord: vi.fn(),
  resolveSubmissionOutcome:
    vi.fn<(input: SubmissionOutcomeResolutionInput) => Promise<unknown>>(),
  releaseOwnedTabs: vi.fn(),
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
      details: mocks.needDetails,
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
