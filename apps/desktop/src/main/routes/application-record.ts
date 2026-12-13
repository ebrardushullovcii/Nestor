import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  ApplicationDetailsSchema,
  type ApplicationAttemptProgress,
  type ApplicationRow,
  type ApplicationReviewCard,
  type SentResume,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { applicationIdentity } from "@nestor/job-finder/application-identity";

const RESUME_DOCUMENT_PREFIX = "document_resume_";

function isResumeAttachment(file: { documentId?: string | undefined }) {
  return !file.documentId || file.documentId.startsWith(RESUME_DOCUMENT_PREFIX);
}

async function verifiedPdf(
  paths: string[],
  digest: string,
): Promise<{ path: string; bytes: Buffer } | null> {
  for (const candidate of new Set(paths)) {
    try {
      if (!path.isAbsolute(candidate)) continue;
      const file = await realpath(candidate);
      if (
        path.extname(file).toLowerCase() !== ".pdf" ||
        !(await stat(file)).isFile()
      )
        continue;
      const bytes = await readFile(file);
      if (
        bytes.subarray(0, 1024).includes("%PDF-") &&
        createHash("sha256").update(bytes).digest("hex") === digest
      )
        return { path: file, bytes };
    } catch {
      // A moved or deleted file can still have another archived copy.
    }
  }
  return null;
}

async function resolveSentResume(
  store: ApplicationStore,
  application: ApplicationRow,
  receipt: SubmissionOutcomeRecord | null,
  attempt: number | undefined,
  card: ApplicationReviewCard | null,
): Promise<{
  metadata: SentResume;
  pdf: Awaited<ReturnType<typeof verifiedPdf>>;
}> {
  const pdfAttachments = (card?.attachments ?? []).filter((file) =>
    /\.pdf$/iu.test(file.fileName),
  );
  const files = pdfAttachments.filter(isResumeAttachment);
  const artifact =
    attempt === undefined
      ? null
      : store.getResumeArtifact(application.id, attempt);
  const artifactHash = artifact?.sha256?.toLowerCase();
  const preflightHash = receipt ? store.getSendResumeHash(receipt) : null;

  let attachmentFallback:
    | Pick<SentResume, "fileName" | "level" | "textContent">
    | undefined;
  for (const file of files) {
    if (file.retained && !file.savedSha256) {
      attachmentFallback ??= {
        fileName: file.fileName,
        level: null,
        textContent: null,
      };
      continue;
    }
    const sameAttemptDocument =
      artifact &&
      file.documentId === RESUME_DOCUMENT_PREFIX + artifact.id &&
      file.fileName === artifact.fileName;
    const upload =
      sameAttemptDocument &&
      (!file.savedSha256 || file.savedSha256 === artifactHash)
        ? artifact
        : file.savedSha256 && file.documentId && attempt !== undefined
          ? store.findResumeArtifact(
              application.id,
              file.documentId.slice(RESUME_DOCUMENT_PREFIX.length),
              attempt,
              file.savedSha256,
            )
          : null;
    // A filename alone does not identify an upload. Older cards can still
    // link a fresh upload to the exact attempt's catalog document.
    const digest = file.savedSha256 ?? upload?.sha256?.toLowerCase();
    if (!digest) continue;
    const archived = store.resumePathsByHash(application.jobId, digest);
    const candidates = [upload?.filePath, artifact?.filePath].filter(
      (filePath): filePath is string => Boolean(filePath),
    );
    const pdf = await verifiedPdf([...candidates, ...archived], digest);
    const source = upload ?? (artifactHash === digest ? artifact : null);
    const metadata = {
      fileName: file.fileName,
      level: source?.level ?? null,
      textContent: source?.textContent ?? null,
    };
    if (pdf) {
      return {
        pdf,
        metadata: {
          ...metadata,
          provenance: "verified_sent_pdf",
          available: true,
        },
      };
    }
    if (
      !attachmentFallback ||
      (!attachmentFallback.textContent && metadata.textContent)
    ) {
      attachmentFallback = metadata;
    }
  }

  // A retained upload without a digest and an upload whose bytes are missing
  // both take precedence over a different preparation.
  if (attachmentFallback) {
    return {
      pdf: null,
      metadata: {
        ...attachmentFallback,
        provenance: "unavailable",
        available: false,
      },
    };
  }

  const sentAt = receipt?.attemptedAt ?? application.submittedAt;
  const digest = preflightHash ?? artifactHash;
  const archivedProvenance = pdfAttachments.length
    ? "archived_attachment_unconfirmed"
    : "archived_no_pdf_upload_recorded";
  if (digest) {
    const archived = store.resumePathsByHash(application.jobId, digest);
    const candidates = artifact ? [artifact.filePath, ...archived] : archived;
    const pdf = await verifiedPdf(candidates, digest);
    if (pdf) {
      const source = artifactHash === digest ? artifact : null;
      return {
        pdf,
        metadata: {
          provenance: archivedProvenance,
          fileName: source?.fileName ?? path.basename(pdf.path),
          level: source?.level ?? null,
          available: true,
          matchesPreflightHash: digest === preflightHash,
          textContent: source?.textContent ?? null,
        },
      };
    }
  }

  if (!preflightHash && sentAt) {
    for (const asset of store.resumePdfAssetsThrough(
      application.jobId,
      Date.parse(sentAt),
    )) {
      if (asset.sha256 === digest) continue;
      const pdf = await verifiedPdf([asset.filePath], asset.sha256);
      if (pdf) {
        return {
          pdf,
          metadata: {
            provenance: archivedProvenance,
            fileName: path.basename(pdf.path),
            level: null,
            available: true,
            matchesPreflightHash: false,
            textContent: null,
          },
        };
      }
    }
  }

  const source =
    !preflightHash || !artifactHash || artifactHash === preflightHash
      ? artifact
      : null;
  return {
    pdf: null,
    metadata: {
      provenance: "unavailable",
      available: false,
      fileName: source?.fileName ?? files[0]?.fileName ?? null,
      level: source?.level ?? null,
      textContent: source?.textContent ?? null,
    },
  };
}

function findEarlierPdfUpload(
  store: ApplicationStore,
  id: number,
  attempt: number,
  receipt: SubmissionOutcomeRecord,
  progress: ApplicationAttemptProgress | null | undefined,
) {
  const sends = progress?.sends ?? [];
  const current = sends.findIndex(
    (send) => send.sendCallId === receipt.idempotencyKey,
  );
  const earlierSends =
    current >= 0
      ? sends.slice(0, current)
      : sends.filter(
          ({ review }) =>
            Date.parse(review.preparedAt) < Date.parse(receipt.attemptedAt),
        );
  const candidates = [
    ...store
      .earlierAttemptProgress(id, attempt)
      .flatMap((previous) =>
        (previous.sends ?? []).map(({ review }) => ({
          attempt: previous.attempt,
          review,
        })),
      ),
    ...earlierSends.map(({ review }) => ({ attempt, review })),
  ];
  for (const candidate of candidates.toReversed()) {
    if (candidate.attempt <= 0) continue;
    const file = candidate.review.attachments.find(
      (attachment) =>
        attachment.savedSha256 &&
        !attachment.retained &&
        /\.pdf$/iu.test(attachment.fileName) &&
        isResumeAttachment(attachment),
    );
    if (file)
      return {
        attempt: candidate.attempt,
        recordedAt: candidate.review.preparedAt,
        fileName: file.fileName,
      };
  }
  return undefined;
}

/** The public review and its main-process-only file target come from one send. */
export async function readApplicationRecord(
  store: ApplicationStore,
  id: number,
) {
  const application = store.getApplication(id);
  if (!application) return null;
  const work = store.getWork(id);
  const receipt = store.getSubmissionReceipt(id);
  const review = store.getSendReview?.(id);
  const sent =
    receipt?.outcome === "submitted" ||
    (!receipt &&
      (application.state === "submitted" || application.submittedAt !== null));
  let attempt: number | undefined = application.attempt;
  let progress;
  if (receipt && receipt.outcome !== "not_submitted") {
    if (
      applicationIdentity(id, application.attempt).resultId === receipt.resultId
    ) {
      progress = store.getAttemptProgress(id, application.attempt);
    } else {
      progress = store
        .earlierAttemptProgress(id, application.attempt)
        .find(
          (p) =>
            applicationIdentity(id, p.attempt).resultId === receipt.resultId,
        );
      // The receipt can identify an archived attempt even when it has no
      // saved form progress or review card.
      const recordedAttempt = Number(
        receipt.resultId.slice(receipt.resultId.lastIndexOf("_") + 1),
      );
      attempt =
        Number.isSafeInteger(recordedAttempt) &&
        recordedAttempt >= 0 &&
        recordedAttempt < application.attempt &&
        applicationIdentity(id, recordedAttempt).resultId === receipt.resultId
          ? recordedAttempt
          : undefined;
    }
  }
  const sendReview = progress?.sends?.find(
    (s) => s.sendCallId === receipt?.idempotencyKey,
  )?.review;
  // Reporting a send settles the outcome, but cannot establish what an
  // external browser submitted. Only a snapshot of this send can do that.
  const reportedWithoutSnapshot =
    sent &&
    !sendReview &&
    receipt?.evidence.some(({ kind }) => kind === "operator_confirmation");
  const reviewCard =
    sendReview ??
    (reportedWithoutSnapshot ||
    ((sent || receipt?.outcome === "outcome_uncertain") &&
      work?.attempt !== attempt)
      ? null
      : (work?.reviewCard ?? null));
  const sentResume = sent
    ? await resolveSentResume(store, application, receipt, attempt, reviewCard)
    : null;
  const earlierPdfUpload =
    sentResume?.metadata.provenance === "archived_no_pdf_upload_recorded" &&
    receipt &&
    attempt !== undefined
      ? findEarlierPdfUpload(store, id, attempt, receipt, progress)
      : undefined;
  const resume =
    sent ||
    (receipt?.outcome === "outcome_uncertain" &&
      (sendReview || attempt !== application.attempt))
      ? null
      : store.getResumeArtifact(id);
  // A filename can refer to several different versions. A file already on the
  // form may predate the current document, so only its bytes can identify it.
  const resumeAttachmentIndexes = resume && reviewCard
    ? reviewCard.attachments.flatMap((file, index) => {
        const matches = file.savedSha256
          ? file.savedSha256 === resume.sha256?.toLowerCase()
          : !file.retained &&
            file.documentId === RESUME_DOCUMENT_PREFIX + resume.id &&
            file.fileName === resume.fileName;
        return matches ? [index] : [];
      })
    : [];
  return {
    filePath: sentResume?.pdf?.path ?? null,
    pdfBytes: sentResume?.pdf?.bytes ?? null,
    details: ApplicationDetailsSchema.parse({
      application,
      reviewCard,
      receipt,
      ...(review?.others.length ? { otherSendReceipts: review.others } : {}),
      summary: work?.execution.summary ?? null,
      detail: work?.execution.detail ?? null,
      resumeFileName: resume?.fileName ?? null,
      resumeFilePath: resume?.filePath ?? null,
      ...(resumeAttachmentIndexes.length ? { resumeAttachmentIndexes } : {}),
      sentResume: sentResume?.metadata ?? null,
      earlierPdfUpload,
      ...(work?.execution.alreadyApplied
        ? { alreadyApplied: work.execution.alreadyApplied }
        : {}),
      ...(receipt?.outcome === "outcome_uncertain" &&
        progress && {
          earlierSendForm: {
            filledFieldCount:
              sendReview?.answers.length ?? progress.filledFields.length,
            attachedFileNames: (
              sendReview?.attachments ?? progress.uploadedFiles
            ).map((file) => file.fileName),
          },
        }),
      accessDetail:
        work?.execution.blocker?.code === "site_login_required"
          ? work.execution.blocker.detail
          : null,
    }),
  };
}
