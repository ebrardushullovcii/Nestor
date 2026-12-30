import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  ApplicationBlockerCodeSchema,
  ApplicationDetailsSchema,
  PreparedFormStepSchema,
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER,
  eligibilityConflictConfirmKey,
  preferredUploadOrder,
  resumeDocumentReference,
  type ApplicationAttemptProgress,
  type ApplicationResumeArtifact,
  type ApplicationRow,
  type ApplicationReviewCard,
  type SentResume,
  type SubmissionOutcomeRecord,
  isOwnSendReportKey,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { applicationIdentity } from "@nestor/job-finder/application-identity";

const RESUME_DOCUMENT_PREFIX = "document_resume_";
type VerifiedResumeFile =
  | { kind: "pdf"; path: string; bytes: Buffer }
  | { kind: "docx"; path: string };

function readArtifactDocx(
  artifact: ApplicationResumeArtifact | null | undefined,
){
  const copy = artifact?.docx;
  return copy ? { ...copy, sha256: copy.sha256.toLowerCase() } : null;
}

function isPdfFile(file: { fileName: string }) {
  return /\.pdf$/iu.test(file.fileName);
}

function isDocxFile(file: { fileName: string }) {
  return /\.docx$/iu.test(file.fileName);
}

function isPdfResumeAttachment(file: {
  fileName: string;
  documentId?: string | undefined;
}) {
  return (
    isPdfFile(file) &&
    (!file.documentId || resumeDocumentReference(file.documentId)?.format === "pdf")
  );
}

function isDocxResumeAttachment(file: {
  fileName: string;
  documentId?: string | undefined;
}, isKnownArtifact?: (id: string) => boolean) {
  return (
    isDocxFile(file) &&
    (!file.documentId || resumeDocumentReference(file.documentId, isKnownArtifact)?.format === "docx")
  );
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

async function verifiedDocx(
  paths: string[],
  digest: string,
): Promise<{ path: string } | null> {
  for (const candidate of new Set(paths)) {
    try {
      if (!path.isAbsolute(candidate)) continue;
      const file = await realpath(candidate);
      if (
        path.extname(file).toLowerCase() !== ".docx" ||
        !(await stat(file)).isFile()
      )
        continue;
      const bytes = await readFile(file);
      if (
        bytes.length >= 4 &&
        bytes[0] === 0x50 &&
        bytes[1] === 0x4b &&
        bytes[2] === 0x03 &&
        bytes[3] === 0x04 &&
        createHash("sha256").update(bytes).digest("hex") === digest
      )
        return { path: file };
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
  file: VerifiedResumeFile | null;
}> {
  const allAttachments = card?.attachments ?? [];
  const documentAttachments = allAttachments.filter(
    (file) => isPdfFile(file) || isDocxFile(file),
  );
  const artifact =
    attempt === undefined
      ? null
      : store.getResumeArtifact(application.id, attempt);
  // A nonstandard legacy Word asset ID must name a real résumé from this
  // application. Other Word assets (for example a cover letter) stay separate.
  const knownArtifact = (id: string) =>
    id === artifact?.id ||
    (attempt !== undefined && Boolean(store.findResumeArtifact(application.id, id, attempt)?.docx));
  const resumeFiles = preferredUploadOrder(documentAttachments.filter(
    (file) => isPdfResumeAttachment(file) || isDocxResumeAttachment(file, knownArtifact),
  ));
  const artifactHash = artifact?.sha256?.toLowerCase();
  const artifactDocx = readArtifactDocx(artifact);
  const preflightHash = receipt ? store.getSendResumeHash(receipt) : null;

  let attachmentFallback:
    | Pick<SentResume, "fileName" | "level" | "textContent">
    | undefined;
  let fallbackFromFreshUpload = false;

  for (const file of resumeFiles) {
    if (file.retained && fallbackFromFreshUpload) break;
    const fileDigest = file.savedSha256?.toLowerCase();
    if (file.retained && !fileDigest) {
      attachmentFallback ??= {
        fileName: file.fileName,
        level: null,
        textContent: null,
      };
      continue;
    }

    if (isDocxFile(file)) {
      const docxArtifactId = resumeDocumentReference(file.documentId, knownArtifact)?.artifactId ?? null;
      const sameAttemptDocxId =
        artifact !== null &&
        artifactDocx !== null &&
        docxArtifactId !== null &&
        docxArtifactId === artifact.id;
      const upload =
        sameAttemptDocxId &&
        (fileDigest
          ? fileDigest === artifactDocx.sha256
          : file.fileName === artifactDocx.fileName)
          ? artifact
          : fileDigest && docxArtifactId && attempt !== undefined
            ? store.findResumeArtifact(
                application.id,
                docxArtifactId,
                attempt,
                fileDigest,
              )
            : null;
      const uploadDocx = readArtifactDocx(upload);
      const digest = fileDigest ?? uploadDocx?.sha256;
      if (!digest) {
        // An explicit Word resume upload (document_asset_<id>_docx) proves a
        // Word file went on the form, even on historical records without a
        // saved digest or persisted artifact.docx — never fall back to PDF.
        if (docxArtifactId !== null) {
          attachmentFallback ??= {
            fileName: file.fileName,
            level: null,
            textContent: null,
          };
          if (!file.retained) fallbackFromFreshUpload = true;
        }
        continue;
      }
      const archived = store.resumePathsByHash(application.jobId, digest);
      const candidates = [
        uploadDocx?.filePath,
        artifactDocx?.sha256 === digest ? artifactDocx.filePath : undefined,
      ].filter((filePath): filePath is string => Boolean(filePath));
      const docx = await verifiedDocx([...candidates, ...archived], digest);
      const source =
        upload ?? (artifactDocx?.sha256 === digest ? artifact : null);
      const metadata = {
        fileName: file.fileName,
        level: source?.level ?? null,
        textContent: source?.textContent ?? null,
      };
      if (docx) {
        return {
          file: { kind: "docx", path: docx.path },
          metadata: {
            ...metadata,
            provenance: "verified_sent_docx",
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
      if (!file.retained) fallbackFromFreshUpload = true;
      continue;
    }

    const sameAttemptDocument =
      artifact &&
      file.documentId === RESUME_DOCUMENT_PREFIX + artifact.id &&
      file.fileName === artifact.fileName;
    const upload =
      sameAttemptDocument && (!fileDigest || fileDigest === artifactHash)
        ? artifact
        : fileDigest && file.documentId && attempt !== undefined
          ? store.findResumeArtifact(
              application.id,
              file.documentId.slice(RESUME_DOCUMENT_PREFIX.length),
              attempt,
              fileDigest,
            )
          : null;
    // A filename alone does not identify an upload. Older cards can still
    // link a fresh upload to the exact attempt's catalog document.
    const digest = fileDigest ?? upload?.sha256?.toLowerCase();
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
        file: { kind: "pdf", path: pdf.path, bytes: pdf.bytes },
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
    if (!file.retained) fallbackFromFreshUpload = true;
  }

  // A retained upload without a digest and an upload whose bytes are missing
  // both take precedence over a different preparation.
  if (attachmentFallback) {
    return {
      file: null,
      metadata: {
        ...attachmentFallback,
        provenance: "unavailable",
        available: false,
      },
    };
  }

  const sentAt = receipt?.attemptedAt ?? application.submittedAt;
  const digest = preflightHash ?? artifactHash;
  const archivedProvenance = documentAttachments.length
    ? "archived_attachment_unconfirmed"
    : "archived_no_pdf_upload_recorded";
  if (digest) {
    const archived = store.resumePathsByHash(application.jobId, digest);
    const pdfCandidates = artifact ? [artifact.filePath, ...archived] : archived;
    const pdf = await verifiedPdf(pdfCandidates, digest);
    if (pdf) {
      const source = artifactHash === digest ? artifact : null;
      return {
        file: { kind: "pdf", path: pdf.path, bytes: pdf.bytes },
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
    const docxCandidates = [
      artifactDocx?.sha256 === digest ? artifactDocx.filePath : undefined,
      ...archived,
    ].filter((filePath): filePath is string => Boolean(filePath));
    const docx = await verifiedDocx(docxCandidates, digest);
    if (docx) {
      const source = artifactDocx?.sha256 === digest ? artifact : null;
      return {
        file: { kind: "docx", path: docx.path },
        metadata: {
          provenance: archivedProvenance,
          fileName:
            (source ? artifactDocx?.fileName : undefined) ??
            path.basename(docx.path),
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
          file: { kind: "pdf", path: pdf.path, bytes: pdf.bytes },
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

  const matchesPreflightPdf =
    !preflightHash || !artifactHash || artifactHash === preflightHash;
  const matchesPreflightDocx =
    Boolean(preflightHash) && artifactDocx?.sha256 === preflightHash;
  const source = matchesPreflightPdf || matchesPreflightDocx ? artifact : null;
  const fallbackFileName = matchesPreflightDocx
    ? (artifactDocx?.fileName ?? null)
    : (source?.fileName ?? resumeFiles[0]?.fileName ?? null);
  return {
    file: null,
    metadata: {
      provenance: "unavailable",
      available: false,
      fileName: fallbackFileName,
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
        (isPdfResumeAttachment(attachment) ||
          isDocxResumeAttachment(attachment)),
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
  const mailboxReceipt = store.getMailboxReceipt?.(id);
  const review = store.getSendReview?.(id);
  // Revised sends keep each earlier record (a reopened confirmation and its
  // settlement), so the detail can show the original evidence beside it.
  const history = store.getSendHistory?.(id) ?? [];
  const sendHistory =
    history.length >
    new Set(history.map(({ idempotencyKey }) => idempotencyKey)).size
      ? history
      : undefined;
  // Which of those records the ledger holds in effect now, one per send call,
  // so the detail can tell a replaced revision of one send from another send.
  // The shown receipts fill in only for a call the ledger pointer misses.
  let sendHistoryInEffect: string[] | undefined;
  if (sendHistory) {
    const byId = new Map(sendHistory.map((entry) => [entry.id, entry]));
    const inEffect = new Map<string, string>();
    for (const entryId of [
      ...(store.getSendHistoryInEffect?.(id) ?? []),
      ...[receipt, ...(review?.others ?? [])].flatMap((entry) =>
        entry ? [entry.id] : [],
      ),
    ]) {
      const entry = byId.get(entryId);
      if (entry && !inEffect.has(entry.idempotencyKey))
        inEffect.set(entry.idempotencyKey, entry.id);
    }
    sendHistoryInEffect = [...inEffect.values()];
  }
  const sent =
    receipt?.outcome === "submitted" ||
    (!receipt &&
      (application.state === "submitted" || application.submittedAt !== null));
  let attempt: number | undefined = application.attempt;
  let progress;
  // A delivery correction changes the outcome, not the form captured at the
  // press. After a crash that snapshot can be the only record of the fields.
  if (receipt) {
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
  const handoff =
    application.state === "needs_you" || application.state === "blocked";
  const step = handoff
    ? (attempt === application.attempt ? progress : null)?.step ??
      store.getAttemptProgress(id, application.attempt)?.step
    : null;
  const finalStep =
    handoff && work?.attempt === application.attempt
      ? work.execution.stepReceipts?.findLast((entry) => entry.kind === "final")
      : undefined;
  const handoffStep = PreparedFormStepSchema.safeParse(
    step?.index && step.total
      ? { index: step.index, total: step.total }
      : { index: finalStep?.stepIndex, total: finalStep?.stepTotal },
  );
  const sendSnapshot = progress?.sends?.find(
    (s) => s.sendCallId === receipt?.idempotencyKey,
  );
  const sendReview = sendSnapshot?.review;
  const postSendPages = (sendSnapshot?.afterPress ?? []).filter(
    (entry) => typeof entry.pageText === "string" && entry.pageText.trim().length > 0,
  );
  // An earlier application may have a dated confirmation but no saved
  // instruction. A later choice must never explain an earlier send.
  const eligibilityChoice = (() => {
    if (!receipt) return;
    if (sendSnapshot?.eligibilityInstruction === "always_apply")
      return "saved_setting";
    const key = eligibilityConflictConfirmKey(id);
    const choice = store.needsYou.answeredFields(id).findLast(
      (field) =>
        field.fieldKey === key && field.savedAt <= Date.parse(receipt.attemptedAt),
    );
    if (choice?.answer === ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER)
      return "always_for_picks";
    if (choice?.answer === ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER)
      return "this_job";
    return sendSnapshot?.eligibilityInstruction;
  })();
  // Reporting a send settles the outcome, but cannot establish what an
  // external browser submitted. Only a snapshot of this send can do that,
  // whoever has confirmed the report since.
  const reportedWithoutSnapshot =
    sent &&
    !sendReview &&
    (isOwnSendReportKey(receipt?.idempotencyKey) ||
      receipt?.evidence.some(({ kind }) => kind === "operator_confirmation"));
  const reviewCard =
    sendReview ??
    (reportedWithoutSnapshot || ((sent || receipt) && work?.attempt !== attempt)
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
  // The draft on disk can belong to a later attempt or a different upload.
  // A rejected press can also leave the person finishing in Chrome. In
  // that case offer the actual upload from this attempt, verified below.
  const rejectedHandoff =
    handoff && receipt?.outcome === "not_submitted" && Boolean(sendReview);
  const resume =
    sent || (sendReview && !rejectedHandoff) || attempt !== application.attempt
      ? null
      : store.getResumeArtifact(id, application.attempt);
  const resumeDocx = readArtifactDocx(resume);
  const resumePdfHash = resume?.sha256?.toLowerCase();
  // A filename can refer to several different versions. A file already on the
  // form may predate the current document, so only its bytes can identify it.
  // PDF and Word copies are distinct files: never match or merge across formats.
  const pdfAttachmentIndexes =
    resume && reviewCard
      ? reviewCard.attachments.flatMap((file, index) => {
          const matches = file.savedSha256
            ? Boolean(resumePdfHash) &&
              file.savedSha256.toLowerCase() === resumePdfHash &&
              isPdfResumeAttachment(file)
            : !rejectedHandoff && !file.retained &&
              file.documentId === RESUME_DOCUMENT_PREFIX + resume.id &&
              file.fileName === resume.fileName;
          return matches ? [index] : [];
        })
      : [];
  const docxAttachmentIndexes =
    resume && resumeDocx && reviewCard
      ? reviewCard.attachments.flatMap((file, index) => {
          const matches = file.savedSha256
            ? file.savedSha256.toLowerCase() === resumeDocx.sha256 &&
              isDocxResumeAttachment(file, id => id === resume.id)
            : !rejectedHandoff && !file.retained &&
              file.documentId === `document_asset_${resume.id}_docx` &&
              file.fileName === resumeDocx.fileName;
          return matches ? [index] : [];
        })
      : [];
  const preparedFiles = reviewCard?.attachments ?? [];
  const matched = preferredUploadOrder(preparedFiles.filter((_, index) =>
    pdfAttachmentIndexes.includes(index) || docxAttachmentIndexes.includes(index),
  ))[0];
  const useDocxForPreparedForm = matched && docxAttachmentIndexes.includes(preparedFiles.indexOf(matched));
  const matchedIndexes = useDocxForPreparedForm
    ? docxAttachmentIndexes
    : pdfAttachmentIndexes;
  const preparedName = useDocxForPreparedForm
    ? (resumeDocx?.fileName ?? null)
    : (resume?.fileName ?? null);
  let preparedResumeFilePath = useDocxForPreparedForm
    ? (resumeDocx?.filePath ?? null)
    : (resume?.filePath ?? null);
  if (rejectedHandoff) {
    const verify = useDocxForPreparedForm ? verifiedDocx : verifiedPdf;
    const upload = matched?.savedSha256 && preparedResumeFilePath
      ? await verify([preparedResumeFilePath], matched.savedSha256.toLowerCase())
      : null;
    preparedResumeFilePath = upload?.path ?? null;
  }
  const preparedResumeFileName =
    rejectedHandoff && !preparedResumeFilePath ? null : preparedName;
  const resumeAttachmentIndexes = preparedResumeFileName ? matchedIndexes : [];
  // Only attach execution-derived blocker/quota metadata when `work` belongs
  // to the current attempt; a later attempt paused before opening a browser
  // (e.g. by per-employer pacing) must never inherit an older `browser_blocked`
  // or `siteQuotaReached` verdict.
  const workMatchesCurrentAttempt =
    work !== null && work.attempt === application.attempt;
  return {
    filePath: sentResume?.file?.path ?? null,
    pdfBytes: sentResume?.file?.kind === "pdf" ? sentResume.file.bytes : null,
    details: ApplicationDetailsSchema.parse({
      application,
      reviewCard,
      ...(application.state === "failed" && !receipt && reviewCard &&
        store.hasFailedQuestionReview(id, application.attempt) &&
        !store.waitsOnFile(id) && !store.needsYou.accessForApplication(id).length
        ? { failedQuestionReview: true }
        : {}),
      ...(handoffStep.success ? { handoffStep: handoffStep.data } : {}),
      receipt,
      ...(postSendPages.length ? { postSendPages } : {}),
      ...(mailboxReceipt ? { mailboxReceipt } : {}),
      ...(eligibilityChoice ? { eligibilityChoice } : {}),
      ...(review?.others.length ? { otherSendReceipts: review.others } : {}),
      ...(sendHistory ? { sendHistory } : {}),
      ...(sendHistoryInEffect?.length ? { sendHistoryInEffect } : {}),
      summary: workMatchesCurrentAttempt ? (work.execution.summary ?? null) : null,
      detail: workMatchesCurrentAttempt ? (work.execution.detail ?? null) : null,
      resumeFileName: preparedResumeFileName,
      resumeFilePath: preparedResumeFilePath,
      ...(resumeAttachmentIndexes.length ? { resumeAttachmentIndexes } : {}),
      sentResume: sentResume?.metadata ?? null,
      earlierPdfUpload,
      ...(workMatchesCurrentAttempt && work.execution.alreadyApplied
        ? { alreadyApplied: work.execution.alreadyApplied }
        : {}),
      ...(workMatchesCurrentAttempt &&
      work.execution.blocker?.code &&
      work.execution.blocker.code !== "unknown" &&
      ApplicationBlockerCodeSchema.safeParse(work.execution.blocker.code)
        .success
        ? { blockerCode: work.execution.blocker.code }
        : {}),
      ...(workMatchesCurrentAttempt && work.execution.requestRejected
        ? { requestRejected: true }
        : {}),
      ...(workMatchesCurrentAttempt && work.execution.siteQuotaReached
        ? { siteQuotaReached: work.execution.siteQuotaReached }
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
        workMatchesCurrentAttempt &&
        work.execution.blocker?.code === "site_login_required"
          ? work.execution.blocker.detail
          : null,
    }),
  };
}
