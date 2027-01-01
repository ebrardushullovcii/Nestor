import {
  ApplicationBlockerCodeSchema,
  ApplicationDetailsSchema,
  PreparedFormStepSchema,
  ELIGIBILITY_CONFLICT_ALWAYS_APPLY_ANSWER,
  ELIGIBILITY_CONFLICT_APPLY_ONCE_ANSWER,
  eligibilityConflictConfirmKey,
  preferredUploadOrder,
  isOwnSendReportKey,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { applicationIdentity } from "@nestor/job-finder/application-identity";
import {
  RESUME_DOCUMENT_PREFIX,
  readArtifactDocx,
  isPdfResumeAttachment,
  isDocxResumeAttachment,
  verifiedPdf,
  verifiedDocx,
  resolveSentResume,
  findEarlierPdfUpload,
} from "./application-record-resume";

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
    ? ((attempt === application.attempt ? progress : null)?.step ??
      store.getAttemptProgress(id, application.attempt)?.step)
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
    (entry) =>
      typeof entry.pageText === "string" && entry.pageText.trim().length > 0,
  );
  // An earlier application may have a dated confirmation but no saved
  // instruction. A later choice must never explain an earlier send.
  const eligibilityChoice = (() => {
    if (!receipt) return;
    if (sendSnapshot?.eligibilityInstruction === "always_apply")
      return "saved_setting";
    const key = eligibilityConflictConfirmKey(id);
    const choice = store.needsYou
      .answeredFields(id)
      .findLast(
        (field) =>
          field.fieldKey === key &&
          field.savedAt <= Date.parse(receipt.attemptedAt),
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
            : !rejectedHandoff &&
              !file.retained &&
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
              isDocxResumeAttachment(file, (id) => id === resume.id)
            : !rejectedHandoff &&
              !file.retained &&
              file.documentId === `document_asset_${resume.id}_docx` &&
              file.fileName === resumeDocx.fileName;
          return matches ? [index] : [];
        })
      : [];
  const preparedFiles = reviewCard?.attachments ?? [];
  const matched = preferredUploadOrder(
    preparedFiles.filter(
      (_, index) =>
        pdfAttachmentIndexes.includes(index) ||
        docxAttachmentIndexes.includes(index),
    ),
  )[0];
  const useDocxForPreparedForm =
    matched && docxAttachmentIndexes.includes(preparedFiles.indexOf(matched));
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
    const upload =
      matched?.savedSha256 && preparedResumeFilePath
        ? await verify(
            [preparedResumeFilePath],
            matched.savedSha256.toLowerCase(),
          )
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
      ...(application.state === "failed" &&
      !receipt &&
      reviewCard &&
      store.hasFailedQuestionReview(id, application.attempt) &&
      !store.waitsOnFile(id) &&
      !store.needsYou.accessForApplication(id).length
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
      summary: workMatchesCurrentAttempt
        ? (work.execution.summary ?? null)
        : null,
      detail: workMatchesCurrentAttempt
        ? (work.execution.detail ?? null)
        : null,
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
