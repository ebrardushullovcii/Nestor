import {
  ApplicationResumeArtifactSchema,
  ApplicationReviewCardSchema,
  type ApplicationAttemptProgress,
  type ApplicationResumeArtifact,
} from "@nestor/contracts";
import { describe, expect, it } from "vitest";
import {
  buildAttemptUploadReceiptsFromProgress,
  buildAttemptUploadReceiptsFromReview,
  filterInvalidatedReviewAttachments,
  filterInvalidatedUploadReceipts,
  resolveSendResume,
  reviewWithVerifiedUploads,
  selectReviewWithSendSnapshot,
} from "./documents/verified-upload-receipts";
import { collectVerifiedUploadReceipts } from "./documents/collect-verified-upload-receipts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);

function makeArtifact(
  id: string,
  fileName: string,
  sha256: string,
): ApplicationResumeArtifact {
  return ApplicationResumeArtifactSchema.parse({
    id,
    jobId: "319",
    source: "tailored_export",
    sourceDocumentId: null,
    exportArtifactId: `export_${id}`,
    fileName,
    filePath: `/tmp/${id}/${fileName}`,
    sha256,
    approvedAt: "2026-12-05T10:00:00.000Z",
    level: "tailored",
  });
}

describe("verified-upload-receipts", () => {
  it("keeps only verified uploads for this posting and never substitutes another version", () => {
    const origin = "https://careers.replica.test";
    const pageUrl = origin + "/jobs/319/apply";
    const card = ApplicationReviewCardSchema.parse({
      siteLabel: "Replica",
      pageUrl,
      answers: [],
      attachments: [],
      preparedAt: "2026-12-05T10:00:00.000Z",
    });
    const file = {
      origin,
      pageUrl,
      label: "Resume",
      field: "Resume",
      fileName: "resume.pdf",
      documentId: "document_resume_selected",
      savedSha256: SHA_A,
    };
    expect(
      reviewWithVerifiedUploads(card, [
        { ...file, pageUrl: origin + "/jobs/320/apply" },
        { ...file, origin: "https://other.replica.test" },
        { ...file, savedSha256: undefined },
      ]),
    ).toBe(card);
    const settled = reviewWithVerifiedUploads(card, [file, file])!;
    expect(settled.attachments).toHaveLength(1);
    expect(
      reviewWithVerifiedUploads(settled, [
        { ...file, documentId: "document_resume_older", savedSha256: SHA_B },
      ]),
    ).toBe(settled);
    expect(
      filterInvalidatedReviewAttachments(settled, [
        {
          origin,
          pageUrl,
          field: file.field,
          fileName: file.fileName,
          reason: "removed",
        },
      ])?.attachments,
    ).toEqual([]);
  });

  it("binds the preflight to the uploaded format and the approval to its version", () => {
    const earlier = makeArtifact("resume_319_1", "resume.pdf", SHA_A);
    const selected = {
      ...makeArtifact("resume_319_2", "resume.pdf", SHA_B),
      docx: {
        fileName: "resume.docx",
        filePath: "/tmp/319/resume.docx",
        sha256: SHA_C,
      },
    };
    const findEarlier = (id: string) => (id === earlier.id ? earlier : null);
    const word = {
      documentId: "document_asset_resume_319_2_docx",
      savedSha256: SHA_C,
    };
    const letter = {
      documentId: "document_asset_cover_letter_docx",
      savedSha256: "d".repeat(64),
    };
    expect(resolveSendResume(selected, [letter, word], findEarlier)).toEqual({
      version: selected,
      file: selected.docx,
    });
    expect(
      resolveSendResume(
        selected,
        [
          {
            documentId: "document_resume_resume_319_1",
            savedSha256: SHA_A,
            retained: true,
          },
        ],
        findEarlier,
      ),
    ).toEqual({ version: earlier, file: earlier });
    // Old, unverified uploads are not evidence that the Word copy went.
    expect(
      resolveSendResume(
        selected,
        [{ documentId: word.documentId, retained: true }],
        findEarlier,
      ).file,
    ).toBe(selected);
    expect(resolveSendResume(selected, [letter], findEarlier).file).toBe(
      selected,
    );
    expect(
      resolveSendResume(
        selected,
        [{ ...letter, savedSha256: SHA_C }],
        findEarlier,
      ).file,
    ).toBe(selected);
    const retained = {
      documentId: "document_resume_resume_319_1",
      savedSha256: SHA_A,
      retained: true as const,
    };
    expect(
      resolveSendResume(selected, [retained, word], findEarlier).file,
    ).toBe(selected.docx);
    expect(
      resolveSendResume(selected, [word, retained], findEarlier).file,
    ).toBe(selected.docx);
    const pdf = {
      documentId: "document_resume_resume_319_2",
      savedSha256: SHA_B,
    };
    expect(resolveSendResume(selected, [pdf, word], findEarlier).file).toBe(
      selected.docx,
    );
    expect(resolveSendResume(selected, [word, pdf], findEarlier).file).toBe(
      selected,
    );
    expect(
      resolveSendResume(
        selected,
        [
          { ...word, uploadedAt: "2026-12-05T10:00:02.000Z" },
          { ...pdf, uploadedAt: "2026-12-05T10:00:01.000Z" },
        ],
        findEarlier,
      ).file,
    ).toBe(selected.docx);
    const prior = { ...selected, docx: { ...selected.docx, sha256: SHA_A } };
    expect(
      resolveSendResume(
        selected,
        [{ ...word, savedSha256: SHA_A, retained: true }],
        (id, digest) => (id === selected.id && digest === SHA_A ? prior : null),
      ),
    ).toEqual({ version: prior, file: prior.docx });
  });

  it.each([true, false])(
    "replaces a prior resume while preserving an unrelated Word asset (PDF first %s)",
    (pdfFirst) => {
      const artifact = {
        ...makeArtifact("resume_319_test", "resume.pdf", SHA_A),
        docx: {
          fileName: "resume.docx",
          filePath: "/tmp/319/resume.docx",
          sha256: SHA_B,
        },
      };
      const pageUrl = "https://synthetic.test/jobs/319/apply";
      const pdf = {
        field: "Resume",
        fileName: "resume.pdf",
        documentId: "document_resume_resume_319_test",
      };
      const word = {
        field: "Word CV",
        fileName: "resume.docx",
        documentId: "document_asset_resume_319_test_docx",
      };
      const letter = {
        field: "Cover letter",
        fileName: "letter.docx",
        documentId: "document_asset_letter_docx",
      };
      const receipts = collectVerifiedUploadReceipts({
        currentAttempt: 3,
        earlierAttemptProgress: [
          [pdfFirst ? pdf : word, letter],
          [pdfFirst ? word : pdf],
        ].map((uploadedFiles, index) => ({
          attempt: index + 1,
          pageUrl,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles,
        })),
        previousReview: null,
        previousAttempt: undefined,
        currentArtifact: artifact,
        attachmentArtifacts: [
          {
            assetId: "letter_docx",
            fileName: letter.fileName,
            sha256: SHA_C,
            prompt: letter.field,
          },
        ],
        findResumeArtifact: () => artifact,
      });
      expect(
        receipts.map(({ fileName, savedSha256 }) => [fileName, savedSha256]),
      ).toEqual([
        [letter.fileName, SHA_C],
        [pdfFirst ? word.fileName : pdf.fileName, pdfFirst ? SHA_B : SHA_A],
      ]);
    },
  );

  it("resolves explicit documentId authoritatively before priorReceipts so a regenerated same-filename resume keeps shaB instead of shaA", () => {
    const art1 = makeArtifact("art1", "Candidate_Resume.pdf", SHA_A);
    const art2 = makeArtifact("art2", "Candidate_Resume.pdf", SHA_B);
    const findResumeArtifact = (artifactId: string) =>
      artifactId === art1.id ? art1 : artifactId === art2.id ? art2 : null;

    const priorReceipts = buildAttemptUploadReceiptsFromProgress({
      progress: {
        pageUrl: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
        uploadedFiles: [
          {
            field: "Resume",
            fileName: "Candidate_Resume.pdf",
            documentId: `document_resume_${art1.id}`,
          },
        ],
      },
      attempt: 1,
      currentArtifact: art1,
      attachmentArtifacts: [],
      findResumeArtifact,
    });
    expect(priorReceipts).toEqual([
      expect.objectContaining({
        documentId: `document_resume_${art1.id}`,
        savedSha256: SHA_A,
      }),
    ]);

    // Attempt 2 uploads regenerated art2 with the exact same filename.
    // Explicit documentId must resolve shaB from art2, NEVER inherit shaA from priorReceipts.
    const attempt2Receipts = buildAttemptUploadReceiptsFromProgress({
      progress: {
        pageUrl: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
        uploadedFiles: [
          {
            field: "Resume",
            fileName: "Candidate_Resume.pdf",
            documentId: `document_resume_${art2.id}`,
          },
        ],
      },
      attempt: 2,
      currentArtifact: art2,
      attachmentArtifacts: [],
      findResumeArtifact,
      priorReceipts,
    });
    expect(attempt2Receipts).toEqual([
      expect.objectContaining({
        documentId: `document_resume_${art2.id}`,
        savedSha256: SHA_B,
        origin: "https://careers.jobscore.com",
        pageUrl: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
      }),
    ]);

    // Even if findResumeArtifact misses art2, a conflicting priorReceipt documentId
    // must NEVER donate its savedSha256 via filename fallback.
    const unknownArt = makeArtifact("art3", "Candidate_Resume.pdf", SHA_C);
    const conflictingReceipts = buildAttemptUploadReceiptsFromProgress({
      progress: {
        pageUrl: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
        uploadedFiles: [
          {
            field: "Resume",
            fileName: "Candidate_Resume.pdf",
            documentId: "document_resume_unarchived_id",
          },
        ],
      },
      attempt: 3,
      currentArtifact: unknownArt,
      attachmentArtifacts: [],
      findResumeArtifact: () => null,
      priorReceipts,
    });
    expect(conflictingReceipts).toEqual([
      expect.objectContaining({
        documentId: "document_resume_unarchived_id",
      }),
    ]);
    expect(conflictingReceipts[0]?.savedSha256).toBeUndefined();
  });

  it("does not stamp currentArtifact onto an earlier legacy attempt lacking documentId", () => {
    const currentArtifact = makeArtifact("art2", "Resume.pdf", SHA_B);
    const earlierAttemptProgress: (ApplicationAttemptProgress & {
      attempt: number;
    })[] = [
      {
        attempt: 1,
        pageUrl: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
        step: { label: null, index: null, total: null },
        filledFields: [],
        uploadedFiles: [
          {
            field: "Resume",
            fileName: "Resume.pdf",
          },
        ],
      },
    ];

    const collected = collectVerifiedUploadReceipts({
      currentAttempt: 2,
      earlierAttemptProgress,
      previousReview: null,
      previousAttempt: undefined,
      currentArtifact,
      attachmentArtifacts: [],
      findResumeArtifact: () => null,
    });

    expect(collected).toHaveLength(1);
    expect(collected[0]).toMatchObject({
      origin: "https://careers.jobscore.com",
      pageUrl: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
      field: "Resume",
      fileName: "Resume.pdf",
      retained: true,
    });
    expect(collected[0]?.documentId).toBeUndefined();
    expect(collected[0]?.savedSha256).toBeUndefined();
  });

  it("fails closed when previousReview.pageUrl is null and no attempt origin is known", () => {
    const currentArtifact = makeArtifact("art1", "Resume.pdf", SHA_A);
    const previousReview = ApplicationReviewCardSchema.parse({
      siteLabel: "JobScore",
      pageUrl: null,
      answers: [],
      attachments: [
        {
          label: "Your CV",
          fileName: "Resume.pdf",
          field: "Resume",
          documentId: `document_resume_${currentArtifact.id}`,
          savedSha256: SHA_A,
        },
      ],
      preparedAt: "2026-12-05T10:00:00.000Z",
    });

    const collected = collectVerifiedUploadReceipts({
      currentAttempt: 2,
      earlierAttemptProgress: [],
      previousReview,
      previousAttempt: 1,
      currentArtifact,
      attachmentArtifacts: [],
      findResumeArtifact: () => currentArtifact,
    });

    expect(collected).toEqual([]);
  });

  it("preserves Origin A after cross-origin navigation instead of stamping Origin B", () => {
    const art1 = makeArtifact("art1", "Tailored.pdf", SHA_A);
    const findResumeArtifact = () => art1;

    // Upload happened on Origin A, then primaryObservation navigated to Origin B.
    const progressReceipts = buildAttemptUploadReceiptsFromProgress({
      progress: {
        pageUrl: "https://origin-b.example/confirmation",
        uploadedFiles: [
          {
            field: "Resume",
            fileName: "Tailored.pdf",
            documentId: `document_resume_${art1.id}`,
            origin: "https://origin-a.example",
            pageUrl: "https://origin-a.example/jobs/319/apply",
          },
        ],
      },
      attempt: 1,
      currentArtifact: art1,
      attachmentArtifacts: [],
      findResumeArtifact,
    });
    expect(progressReceipts).toEqual([
      expect.objectContaining({
        origin: "https://origin-a.example",
        pageUrl: "https://origin-a.example/jobs/319/apply",
        savedSha256: SHA_A,
      }),
    ]);

    // Same for review card attachments carrying Origin A in fieldKey while review.pageUrl is Origin B.
    const reviewReceipts = buildAttemptUploadReceiptsFromReview({
      attachments: [
        {
          fieldKey:
            "https://origin-a.example/jobs/319/apply|1|field:file:resume|Resume",
          label: "Your CV",
          fileName: "Tailored.pdf",
          field: "Resume",
          documentId: `document_resume_${art1.id}`,
          savedSha256: SHA_A,
        },
      ],
      pageUrl: "https://origin-b.example/thanks",
      attempt: 1,
      currentArtifact: art1,
      attachmentArtifacts: [],
      findResumeArtifact,
    });
    expect(reviewReceipts).toEqual([
      expect.objectContaining({
        origin: "https://origin-a.example",
        pageUrl: "https://origin-a.example/jobs/319/apply",
      }),
    ]);
  });

  it("durably invalidates prior receipts after explicit deletion or replacement without losing uploads across stopped attempts", () => {
    const art1 = makeArtifact("art1", "old-resume.pdf", SHA_A);
    const art2 = makeArtifact("art2", "new-resume.pdf", SHA_B);
    const findResumeArtifact = (artifactId: string) =>
      artifactId === art1.id ? art1 : artifactId === art2.id ? art2 : null;
    const jobUrl = "https://careers.jobscore.com/careers/acme/jobs/319/apply";

    // 1. Explicit deletion in Attempt 2 invalidates Attempt 1's upload (including previousReview from Attempt 1).
    const attempt1Review = ApplicationReviewCardSchema.parse({
      siteLabel: "JobScore",
      pageUrl: jobUrl,
      answers: [],
      attachments: [
        {
          label: "Your CV",
          fileName: "old-resume.pdf",
          field: "Resume",
          documentId: `document_resume_${art1.id}`,
          savedSha256: SHA_A,
        },
      ],
      preparedAt: "2026-12-05T10:00:00.000Z",
    });
    const afterDeletion = collectVerifiedUploadReceipts({
      currentAttempt: 3,
      earlierAttemptProgress: [
        {
          attempt: 1,
          pageUrl: jobUrl,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [
            {
              field: "Resume",
              fileName: "old-resume.pdf",
              documentId: `document_resume_${art1.id}`,
            },
          ],
          uploadReceipts: [
            {
              field: "Resume",
              label: "Your CV",
              fileName: "old-resume.pdf",
              documentId: `document_resume_${art1.id}`,
              savedSha256: SHA_A,
              origin: "https://careers.jobscore.com",
              pageUrl: jobUrl,
            },
          ],
        },
        {
          attempt: 2,
          pageUrl: jobUrl,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [],
          invalidatedUploadReceipts: [
            {
              origin: "https://careers.jobscore.com",
              pageUrl: jobUrl,
              field: "Resume",
              fileName: "old-resume.pdf",
              reason: "removed",
            },
          ],
        },
      ],
      previousReview: attempt1Review,
      previousAttempt: 1,
      currentArtifact: art2,
      attachmentArtifacts: [],
      findResumeArtifact,
    });
    expect(afterDeletion).toEqual([]);

    // 2. Replacement in Attempt 2 supersedes Attempt 1's old-resume.pdf so Attempt 3 sees only new-resume.pdf.
    const afterReplacement = collectVerifiedUploadReceipts({
      currentAttempt: 3,
      earlierAttemptProgress: [
        {
          attempt: 1,
          pageUrl: jobUrl,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [
            {
              field: "Resume",
              fileName: "old-resume.pdf",
              documentId: `document_resume_${art1.id}`,
            },
          ],
          uploadReceipts: [
            {
              field: "Resume",
              label: "Your CV",
              fileName: "old-resume.pdf",
              documentId: `document_resume_${art1.id}`,
              savedSha256: SHA_A,
              origin: "https://careers.jobscore.com",
              pageUrl: jobUrl,
            },
          ],
        },
        {
          attempt: 2,
          pageUrl: jobUrl,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [
            {
              field: "Resume",
              fileName: "new-resume.pdf",
              documentId: `document_resume_${art2.id}`,
            },
          ],
          uploadReceipts: [
            {
              field: "Resume",
              label: "Your CV",
              fileName: "new-resume.pdf",
              documentId: `document_resume_${art2.id}`,
              savedSha256: SHA_B,
              origin: "https://careers.jobscore.com",
              pageUrl: jobUrl,
            },
          ],
          invalidatedUploadReceipts: [
            {
              origin: "https://careers.jobscore.com",
              pageUrl: jobUrl,
              field: "Resume",
              fileName: "old-resume.pdf",
              reason: "replaced",
            },
          ],
        },
      ],
      previousReview: null,
      previousAttempt: undefined,
      currentArtifact: art2,
      attachmentArtifacts: [],
      findResumeArtifact,
    });
    expect(afterReplacement).toEqual([
      expect.objectContaining({
        fileName: "new-resume.pdf",
        documentId: `document_resume_${art2.id}`,
        savedSha256: SHA_B,
        origin: "https://careers.jobscore.com",
        pageUrl: jobUrl,
        retained: true,
      }),
    ]);
  });

  it("preserves snapshot attachments when the final submitted step had zero text answers", () => {
    const emptyReview = ApplicationReviewCardSchema.parse({
      siteLabel: "JobScore",
      pageUrl: "https://careers.jobscore.com/careers/acme/jobs/319/apply",
      answers: [],
      attachments: [],
      preparedAt: "2026-12-05T10:00:00.000Z",
    });
    const snapshotReview = ApplicationReviewCardSchema.parse({
      ...emptyReview,
      attachments: [
        {
          label: "Your CV",
          fileName: "Resume.pdf",
          field: "Resume",
          savedSha256: SHA_A,
          retained: true,
        },
      ],
    });
    const selected = selectReviewWithSendSnapshot(snapshotReview, emptyReview);
    expect(selected?.attachments).toEqual(snapshotReview.attachments);

    // An answerless send snapshot with explicit attachments: [] keeps
    // currentReview's answers without reviving attachments the snapshot excluded.
    const currentWithExcludedAttachment = ApplicationReviewCardSchema.parse({
      ...emptyReview,
      answers: [
        {
          question: "Full Name",
          answer: "Alex Synthetic",
          source: "your profile",
          written: false,
          groundedIn: [],
        },
      ],
      attachments: [
        {
          label: "Excluded CV",
          fileName: "stale.pdf",
          field: "Resume",
          savedSha256: SHA_B,
          retained: true,
        },
      ],
    });
    const selectedEmptyAttachments = selectReviewWithSendSnapshot(
      emptyReview,
      currentWithExcludedAttachment,
    );
    expect(selectedEmptyAttachments?.answers).toEqual(
      currentWithExcludedAttachment.answers,
    );
    expect(selectedEmptyAttachments?.attachments).toEqual([]);
  });

  it("keeps a legacy unlabeled upload unlabeled across chained Attempt 1 -> 2 -> 3 re-observations even when currentArtifact shares the filename", () => {
    const jobUrl = "https://careers.jobscore.com/careers/acme/jobs/319/apply";
    const regeneratedArt2 = makeArtifact("art2", "Resume.pdf", SHA_B);
    const attempt1Progress: ApplicationAttemptProgress & { attempt: number } = {
      attempt: 1,
      pageUrl: jobUrl,
      step: { label: null, index: null, total: null },
      filledFields: [],
      uploadedFiles: [{ field: "Resume", fileName: "Resume.pdf" }],
    };

    // Attempt 2 starts by collecting Attempt 1's unlabeled receipt.
    const priorForAttempt2 = collectVerifiedUploadReceipts({
      currentAttempt: 2,
      earlierAttemptProgress: [attempt1Progress],
      previousReview: null,
      previousAttempt: undefined,
      currentArtifact: regeneratedArt2,
      attachmentArtifacts: [],
      findResumeArtifact: () => null,
    });
    expect(priorForAttempt2).toHaveLength(1);
    expect(priorForAttempt2[0]?.documentId).toBeUndefined();
    expect(priorForAttempt2[0]?.savedSha256).toBeUndefined();

    // Attempt 2 re-observes the retained Resume.pdf without a documentId and saves progress + review.
    const attempt2ProgressReceipts = buildAttemptUploadReceiptsFromProgress({
      progress: {
        pageUrl: jobUrl,
        uploadedFiles: [{ field: "Resume", fileName: "Resume.pdf" }],
      },
      attempt: 2,
      allowCurrentArtifactFilenameFallback: false,
      currentArtifact: regeneratedArt2,
      attachmentArtifacts: [],
      findResumeArtifact: () => null,
      priorReceipts: priorForAttempt2,
    });
    expect(attempt2ProgressReceipts).toHaveLength(1);
    expect(attempt2ProgressReceipts[0]?.documentId).toBeUndefined();
    expect(attempt2ProgressReceipts[0]?.savedSha256).toBeUndefined();

    const attempt2ReviewReceipts = buildAttemptUploadReceiptsFromReview({
      attachments: [
        {
          label: "Resume",
          fileName: "Resume.pdf",
          field: "Resume",
          retained: true,
        },
      ],
      pageUrl: jobUrl,
      attempt: 2,
      allowCurrentArtifactFilenameFallback: false,
      currentArtifact: regeneratedArt2,
      attachmentArtifacts: [],
      findResumeArtifact: () => null,
      priorReceipts: priorForAttempt2,
    });
    expect(attempt2ReviewReceipts).toHaveLength(1);
    expect(attempt2ReviewReceipts[0]?.documentId).toBeUndefined();
    expect(attempt2ReviewReceipts[0]?.savedSha256).toBeUndefined();

    // Attempt 3 collects across Attempts 1 and 2; Resume.pdf must STILL remain unlabeled.
    const priorForAttempt3 = collectVerifiedUploadReceipts({
      currentAttempt: 3,
      earlierAttemptProgress: [
        attempt1Progress,
        {
          attempt: 2,
          pageUrl: jobUrl,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [{ field: "Resume", fileName: "Resume.pdf" }],
          uploadReceipts: attempt2ProgressReceipts,
        },
      ],
      previousReview: ApplicationReviewCardSchema.parse({
        siteLabel: "JobScore",
        pageUrl: jobUrl,
        answers: [],
        attachments: [
          {
            label: "Resume",
            fileName: "Resume.pdf",
            field: "Resume",
            retained: true,
          },
        ],
        preparedAt: "2026-12-05T10:15:00.000Z",
      }),
      previousAttempt: 2,
      currentArtifact: regeneratedArt2,
      attachmentArtifacts: [],
      findResumeArtifact: () => null,
    });
    expect(priorForAttempt3).toHaveLength(1);
    expect(priorForAttempt3[0]).toMatchObject({
      origin: "https://careers.jobscore.com",
      pageUrl: jobUrl,
      fileName: "Resume.pdf",
      retained: true,
    });
    expect(priorForAttempt3[0]?.documentId).toBeUndefined();
    expect(priorForAttempt3[0]?.savedSha256).toBeUndefined();
  });

  it("prevents a keptPage continuation review card from resurrecting an attachment invalidated in the same attempt", () => {
    const jobUrl = "https://careers.jobscore.com/careers/acme/jobs/319/apply";
    const art1 = makeArtifact("art1", "old-resume.pdf", SHA_A);
    const mergedKeptPageReview = ApplicationReviewCardSchema.parse({
      siteLabel: "JobScore",
      pageUrl: jobUrl,
      answers: [],
      attachments: [
        {
          label: "Your CV",
          fileName: "old-resume.pdf",
          field: "Resume",
          documentId: `document_resume_${art1.id}`,
          savedSha256: SHA_A,
          retained: true,
        },
      ],
      preparedAt: "2026-12-05T10:15:00.000Z",
    });
    const invalidations = [
      {
        origin: "https://careers.jobscore.com",
        pageUrl: jobUrl,
        field: "Resume",
        fileName: "old-resume.pdf",
        reason: "removed" as const,
      },
    ];

    // Persisting review receipts at the end of Attempt 2 filters out the removed attachment.
    const filteredReviewCard = filterInvalidatedReviewAttachments(
      mergedKeptPageReview,
      invalidations,
    );
    expect(filteredReviewCard?.attachments).toEqual([]);

    const filteredReviewReceipts = filterInvalidatedUploadReceipts(
      buildAttemptUploadReceiptsFromReview({
        attachments: mergedKeptPageReview.attachments,
        pageUrl: mergedKeptPageReview.pageUrl,
        attempt: 2,
        allowCurrentArtifactFilenameFallback: false,
        currentArtifact: art1,
        attachmentArtifacts: [],
        findResumeArtifact: () => art1,
      }),
      invalidations,
    );
    expect(filteredReviewReceipts).toEqual([]);

    // Collecting for Attempt 3 also ignores Attempt 2's merged keptPage review card for the invalidated file.
    const collectedForAttempt3 = collectVerifiedUploadReceipts({
      currentAttempt: 3,
      earlierAttemptProgress: [
        {
          attempt: 1,
          pageUrl: jobUrl,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [
            {
              field: "Resume",
              fileName: "old-resume.pdf",
              documentId: `document_resume_${art1.id}`,
            },
          ],
          uploadReceipts: [
            {
              field: "Resume",
              label: "Your CV",
              fileName: "old-resume.pdf",
              documentId: `document_resume_${art1.id}`,
              savedSha256: SHA_A,
              origin: "https://careers.jobscore.com",
              pageUrl: jobUrl,
            },
          ],
        },
        {
          attempt: 2,
          pageUrl: jobUrl,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [],
          invalidatedUploadReceipts: invalidations,
        },
      ],
      previousReview: mergedKeptPageReview,
      previousAttempt: 2,
      currentArtifact: art1,
      attachmentArtifacts: [],
      findResumeArtifact: () => art1,
    });
    expect(collectedForAttempt3).toEqual([]);
  });

  it("keeps two distinct files uploaded under the same generic label in one attempt while still superseding across earlier attempts", () => {
    const jobUrl = "https://apply.example.test/jobs/42/apply";
    const art1 = makeArtifact("art1", "resume.pdf", SHA_A);
    const portfolioAsset = {
      assetId: "asset_portfolio",
      fileName: "portfolio.pdf",
      prompt: "Portfolio",
      sha256: SHA_B,
    };

    const collected = collectVerifiedUploadReceipts({
      currentAttempt: 2,
      earlierAttemptProgress: [
        {
          attempt: 1,
          pageUrl: jobUrl,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [
            {
              field: "Attach",
              fileName: "resume.pdf",
              documentId: `document_resume_${art1.id}`,
            },
            {
              field: "Attach",
              fileName: "portfolio.pdf",
              documentId: "document_asset_asset_portfolio",
            },
          ],
          uploadReceipts: [
            {
              fieldKey: `${jobUrl}|1|file:0|Attach`,
              field: "Attach",
              label: "Your CV",
              fileName: "resume.pdf",
              documentId: `document_resume_${art1.id}`,
              savedSha256: SHA_A,
              origin: "https://apply.example.test",
              pageUrl: jobUrl,
            },
            {
              fieldKey: `${jobUrl}|1|file:1|Attach`,
              field: "Attach",
              label: "Portfolio",
              fileName: "portfolio.pdf",
              documentId: "document_asset_asset_portfolio",
              savedSha256: SHA_B,
              origin: "https://apply.example.test",
              pageUrl: jobUrl,
            },
          ],
        },
      ],
      previousReview: null,
      previousAttempt: undefined,
      currentArtifact: art1,
      attachmentArtifacts: [portfolioAsset],
      findResumeArtifact: () => art1,
    });

    expect(collected.map((receipt) => receipt.fileName).sort()).toEqual([
      "portfolio.pdf",
      "resume.pdf",
    ]);
  });

  it("selectReviewWithSendSnapshot never merges cross-origin paywall answers onto a zero-answer submitted auxiliary snapshot", () => {
    const snapshotReview = ApplicationReviewCardSchema.parse({
      siteLabel: "Employer",
      pageUrl: "https://ats.employer.test/acme/jobs/4092",
      answers: [],
      attachments: [
        {
          fieldKey: "https://ats.employer.test/acme/jobs/4092||field:file:0|CV",
          field: "CV",
          label: "Your CV",
          fileName: "resume.pdf",
          savedSha256: SHA_A,
        },
      ],
      letter: null,
      waitingOnYou: [],
      preparedAt: "2026-12-08T06:45:36.000Z",
    });
    const paywallPrimaryReview = ApplicationReviewCardSchema.parse({
      siteLabel: "Employer",
      pageUrl:
        "https://board.example.test/onboarding/step_3?context=paywall&plan=pro",
      answers: [
        {
          question: "Pro Plan - $29.95/month",
          answer: "Pro Plan - $29.95/month",
          source: "shown on the form",
          written: false,
          groundedIn: [],
        },
      ],
      attachments: [],
      letter: null,
      waitingOnYou: [],
      preparedAt: "2026-12-08T06:44:00.000Z",
    });

    const selected = selectReviewWithSendSnapshot(
      snapshotReview,
      paywallPrimaryReview,
    );
    expect(selected?.pageUrl).toBe("https://ats.employer.test/acme/jobs/4092");
    expect(selected?.answers).toEqual([]);
    expect(selected?.attachments).toEqual(snapshotReview.attachments);
  });

  it("preserves attachmentReceipt in selectReviewWithSendSnapshot and origin/uploadedAt in buildAttemptUploadReceiptsFromReview", () => {
    const uploadedAt = "2026-12-08T10:15:00.000Z";
    const art = makeArtifact("art1", "resume.pdf", SHA_A);
    const receipts = buildAttemptUploadReceiptsFromReview({
      attachments: [
        {
          field: "Resume",
          label: "Your CV",
          fileName: "resume.pdf",
          documentId: `document_resume_${art.id}`,
          savedSha256: SHA_A,
          origin: "https://ats.employer.test",
          uploadedAt,
        },
      ],
      pageUrl: "https://ats.employer.test/apply/review",
      attempt: 1,
      currentArtifact: art,
      attachmentArtifacts: [],
      findResumeArtifact: () => art,
    });
    expect(receipts).toEqual([
      expect.objectContaining({
        origin: "https://ats.employer.test",
        uploadedAt,
        savedSha256: SHA_A,
      }),
    ]);

    const snapshotReview = ApplicationReviewCardSchema.parse({
      siteLabel: "Platform",
      pageUrl: "https://jobs.platform.test/apply",
      answers: [],
      attachments: [],
      attachmentReceipt: {
        mode: "stored_profile",
        selectedResumeLabel: "Stored_Profile_CV.pdf",
        fileInputObserved: false,
        uploadsAttempted: 0,
      },
      letter: null,
      waitingOnYou: [],
      preparedAt: "2026-12-08T10:20:00.000Z",
    });
    const currentReview = ApplicationReviewCardSchema.parse({
      siteLabel: "Platform",
      pageUrl: "https://jobs.platform.test/apply",
      answers: [
        {
          question: "Note",
          answer: "Happy to chat.",
          source: "Written for this job",
          written: true,
          groundedIn: [],
        },
      ],
      attachments: [],
      letter: null,
      waitingOnYou: [],
      preparedAt: "2026-12-08T10:19:00.000Z",
    });
    const merged = selectReviewWithSendSnapshot(snapshotReview, currentReview);
    expect(merged?.attachmentReceipt).toEqual(snapshotReview.attachmentReceipt);
    expect(merged?.answers).toEqual(currentReview.answers);

    // Invalidating the last attachment honors explicit attachment.origin and
    // downgrades file_uploaded receipt mode to upload_unconfirmed.
    const uploadedCard = ApplicationReviewCardSchema.parse({
      siteLabel: "Employer",
      pageUrl: "https://board.example.test/listing/99",
      answers: [],
      attachments: [
        {
          field: "Resume",
          label: "Your CV",
          fileName: "resume.pdf",
          savedSha256: SHA_A,
          origin: "https://ats.employer.test",
        },
      ],
      attachmentReceipt: {
        mode: "file_uploaded",
        fileInputObserved: true,
        uploadsAttempted: 1,
      },
      letter: null,
      waitingOnYou: [],
      preparedAt: "2026-12-08T10:21:00.000Z",
    });
    const filtered = filterInvalidatedReviewAttachments(uploadedCard, [
      {
        origin: "https://ats.employer.test",
        fileName: "resume.pdf",
        reason: "removed",
      },
    ]);
    expect(filtered?.attachments).toEqual([]);
    expect(filtered?.attachmentReceipt?.mode).toBe("upload_unconfirmed");
  });

  it("scopes cross-attempt receipts and invalidations across multi-step ApplicationMethods <-> Register routes while isolating distinct postings", () => {
    const step1Url =
      "https://apply.employer-portal.test/en_US/careers/ApplicationMethods";
    const step2Url =
      "https://apply.employer-portal.test/en_US/careers/Register";
    const art1 = makeArtifact("art-ms-1", "candidate-resume.pdf", SHA_A);

    const step1Receipt = {
      field: "Upload CV",
      label: "Your CV",
      fileName: "candidate-resume.pdf",
      documentId: `document_resume_${art1.id}`,
      savedSha256: SHA_A,
      origin: "https://apply.employer-portal.test",
      pageUrl: step1Url,
    };

    // Invalidation recorded on Step 2 (/Register) invalidates Step 1 (/ApplicationMethods) receipt.
    const invalidated = filterInvalidatedUploadReceipts(
      [step1Receipt],
      [
        {
          origin: "https://apply.employer-portal.test",
          pageUrl: step2Url,
          fileName: "candidate-resume.pdf",
          reason: "removed",
        },
      ],
    );
    expect(invalidated).toEqual([]);

    // Re-uploading a newer resume on Step 2 supersedes Step 1's earlier-attempt receipt.
    const art2 = makeArtifact("art-ms-2", "candidate-resume-v2.pdf", SHA_B);
    const collected = collectVerifiedUploadReceipts({
      currentAttempt: 3,
      earlierAttemptProgress: [
        {
          attempt: 1,
          pageUrl: step1Url,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [
            {
              field: "Upload CV",
              fileName: "candidate-resume.pdf",
              documentId: `document_resume_${art1.id}`,
            },
          ],
          uploadReceipts: [step1Receipt],
        },
        {
          attempt: 2,
          pageUrl: step2Url,
          step: { label: null, index: null, total: null },
          filledFields: [],
          uploadedFiles: [
            {
              field: "Upload CV",
              fileName: "candidate-resume-v2.pdf",
              documentId: `document_resume_${art2.id}`,
            },
          ],
          uploadReceipts: [
            {
              field: "Upload CV",
              label: "Your CV",
              fileName: "candidate-resume-v2.pdf",
              documentId: `document_resume_${art2.id}`,
              savedSha256: SHA_B,
              origin: "https://apply.employer-portal.test",
              pageUrl: step2Url,
            },
          ],
        },
      ],
      previousReview: null,
      previousAttempt: undefined,
      currentArtifact: art2,
      attachmentArtifacts: [],
      findResumeArtifact: (id) =>
        id === art1.id ? art1 : id === art2.id ? art2 : null,
    });
    expect(collected).toEqual([
      expect.objectContaining({
        fileName: "candidate-resume-v2.pdf",
        savedSha256: SHA_B,
        pageUrl: step2Url,
      }),
    ]);

    // Distinct posting slugs on the same origin remain strictly isolated.
    const postingAReceipt = {
      field: "Resume",
      label: "Your CV",
      fileName: "candidate-resume.pdf",
      documentId: `document_resume_${art1.id}`,
      savedSha256: SHA_A,
      origin: "https://apply.employer-portal.test",
      pageUrl:
        "https://apply.employer-portal.test/jobs/role-a/ApplicationMethods",
    };
    const stillKept = filterInvalidatedUploadReceipts(
      [postingAReceipt],
      [
        {
          origin: "https://apply.employer-portal.test",
          pageUrl: "https://apply.employer-portal.test/jobs/role-b/Register",
          fileName: "candidate-resume.pdf",
          reason: "removed",
        },
      ],
    );
    expect(stillKept).toEqual([postingAReceipt]);
  });
});
