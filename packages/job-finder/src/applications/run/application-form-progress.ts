import type { createModelUsageRecorder } from "@nestor/ai-providers";
import {
  buildAttemptUploadReceiptsFromProgress,
  buildAttemptUploadReceiptsFromReview,
  filterInvalidatedUploadReceipts,
} from "../../applying/documents/verified-upload-receipts";
import type {
  ApplicationAttemptProgress,
  ApplicationReviewCard,
  ApplicationRow,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { sanitizeReopenUrl } from "@nestor/core/run-trace";
import type { loadApplicationRunResume } from "../preparation/application-run-resume";
import type { loadApplicationRunSettings } from "../admission/application-run-settings";
import type { continueApplicationPage } from "../page-handoffs/application-page-continuation";
import type { readApplicationRunAttachments } from "../preparation/application-run-attachments";
import type { readApplicationRunHistory } from "../send-records/application-run-history";
import type { createProgressUsageWriter } from "../attempts/application-progress-usage";
import { type ConfirmedWorkCommit } from "../attempts/application-progress-usage";
import type { createFormProgress } from "../attempts/application-attempt-state";

type CreateFormProgressWriterInput = {
  formProgress: ReturnType<typeof createFormProgress>;
  usageRecorder: ReturnType<typeof createModelUsageRecorder>;
  row: ApplicationRow;
  artifact: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  attachmentArtifacts: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunAttachments>>
  >["attachmentArtifacts"];
  findResumeArtifactForUpload: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["findResumeArtifactForUpload"];
  verifiedUploadReceipts: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["verifiedUploadReceipts"];
  jobs: JobStore;
  hasConfirmedReceipt: NonNullable<
    ReturnType<typeof createProgressUsageWriter>
  >["hasConfirmedReceipt"];
  applications: ApplicationStore;
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
  syncConfirmedWorkInTx: (
    calls: number,
    explicitReceipt?: SubmissionOutcomeRecord,
  ) => { confirmedWork: ConfirmedWorkCommit | null; clearedPending: boolean };
  commitInMemoryProgressState: NonNullable<
    ReturnType<typeof createProgressUsageWriter>
  >["commitInMemoryProgressState"];
  startingUrl: NonNullable<
    Awaited<ReturnType<typeof continueApplicationPage>>
  >["startingUrl"];
  target: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
};

export function createFormProgressWriter(state: CreateFormProgressWriterInput) {
  const {
    usageRecorder,
    row,
    artifact,
    attachmentArtifacts,
    findResumeArtifactForUpload,
    verifiedUploadReceipts,
    jobs,
    hasConfirmedReceipt,
    applications,
    sendSnapshots,
    commitInMemoryProgressState,
    startingUrl,
    target,
  } = state;

  const saveProgress = (progress: ApplicationAttemptProgress) => {
    state.formProgress.attemptProgress = progress;
    const usage = usageRecorder.snapshot();
    state.formProgress.attemptUploadReceipts =
      buildAttemptUploadReceiptsFromProgress({
        progress,
        attempt: row.attempt,
        allowCurrentArtifactFilenameFallback: false,
        currentArtifact: artifact,
        attachmentArtifacts,
        findResumeArtifact: findResumeArtifactForUpload,
        priorReceipts: verifiedUploadReceipts,
      });
    state.formProgress.liveUploadReceipts =
      state.formProgress.attemptUploadReceipts;
    const committed = jobs.transaction(() => {
      const allowAfterConfirm = hasConfirmedReceipt();
      const wrote = applications.saveAttemptProgress(
        row.id,
        row.attempt,
        {
          ...progress,
          ...(state.formProgress.attemptUploadReceipts.length
            ? { uploadReceipts: state.formProgress.attemptUploadReceipts }
            : {}),
          ...(sendSnapshots.size ? { sends: [...sendSnapshots.values()] } : {}),
          ...(usage.calls > 0 ? { usage } : {}),
        },
        { allowSubmittedOrStopped: allowAfterConfirm },
      );
      const { confirmedWork, clearedPending } = state.syncConfirmedWorkInTx(
        usage.calls,
      );
      return {
        writtenUsageCalls: wrote && usage.calls > 0 ? usage.calls : null,
        confirmedWork,
        clearedPending,
      };
    });
    commitInMemoryProgressState(committed);
  };
  const handoffReview = (card: ApplicationReviewCard | null) =>
    card?.pageUrl
      ? { ...card, pageUrl: sanitizeReopenUrl(card.pageUrl) }
      : card;
  const persistReviewUploadReceipts = (card: ApplicationReviewCard | null) => {
    if (!card?.attachments.length) return;
    const receipts = filterInvalidatedUploadReceipts(
      buildAttemptUploadReceiptsFromReview({
        attachments: card.attachments,
        pageUrl: card.pageUrl ?? state.formProgress.attemptProgress?.pageUrl,
        attempt: row.attempt,
        allowCurrentArtifactFilenameFallback: false,
        currentArtifact: artifact,
        attachmentArtifacts,
        findResumeArtifact: findResumeArtifactForUpload,
        priorReceipts: verifiedUploadReceipts,
      }),
      state.formProgress.attemptProgress?.invalidatedUploadReceipts,
    );
    if (!receipts.length) return;
    state.formProgress.attemptUploadReceipts = receipts;
    const usage = usageRecorder.snapshot();
    const base: ApplicationAttemptProgress = state.formProgress
      .attemptProgress ?? {
      pageUrl: card.pageUrl ?? startingUrl ?? target,
      step: { label: null, index: null, total: null },
      filledFields: [],
      uploadedFiles: card.attachments.map(
        ({ field, fileName, documentId }) => ({
          field,
          fileName,
          ...(documentId ? { documentId } : {}),
        }),
      ),
    };
    const committed = jobs.transaction(() => {
      const allowAfterConfirm = hasConfirmedReceipt();
      const wrote = applications.saveAttemptProgress(
        row.id,
        row.attempt,
        {
          ...base,
          uploadReceipts: state.formProgress.attemptUploadReceipts,
          ...(sendSnapshots.size ? { sends: [...sendSnapshots.values()] } : {}),
          ...(usage.calls > 0 ? { usage } : {}),
        },
        { allowSubmittedOrStopped: allowAfterConfirm },
      );
      const { confirmedWork, clearedPending } = state.syncConfirmedWorkInTx(
        usage.calls,
      );
      return {
        writtenUsageCalls: wrote && usage.calls > 0 ? usage.calls : null,
        confirmedWork,
        clearedPending,
      };
    });
    commitInMemoryProgressState(committed);
  };
  return { saveProgress, handoffReview, persistReviewUploadReceipts };
}
