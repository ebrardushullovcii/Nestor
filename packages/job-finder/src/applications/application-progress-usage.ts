import type { createModelUsageRecorder } from "@nestor/ai-providers";
import type {
  ApplicationAttemptProgress,
  ApplicationReviewCard,
  ApplicationRow,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { ApplicationStepResult } from "./application-step-runner";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { continueApplicationPage } from "./application-page-continuation";
import type {
  createFormProgress,
  createConfirmedProgress,
} from "./application-attempt-state";

type CreateProgressUsageWriterInput = {
  confirmedProgress: ReturnType<typeof createConfirmedProgress>;
  usageRecorder: ReturnType<typeof createModelUsageRecorder>;
  formProgress: ReturnType<typeof createFormProgress>;
  startingUrl: NonNullable<
    ApplicationStepResult<ReturnType<typeof continueApplicationPage>>
  >["startingUrl"];
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  applications: ApplicationStore;
  row: ApplicationRow;
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
};

export function createProgressUsageWriter(
  state: CreateProgressUsageWriterInput,
) {
  const {
    usageRecorder,
    startingUrl,
    target,
    applications,
    row,
    sendSnapshots,
  } = state;

  const commitInMemoryProgressState = (outcome: {
    writtenUsageCalls: number | null;
    confirmedWork: ConfirmedWorkCommit | null;
    clearedPending: boolean;
  }) => {
    if (outcome.clearedPending) {
      state.confirmedProgress.pendingConfirmedReceipt = null;
    }
    if (
      outcome.writtenUsageCalls !== null &&
      outcome.writtenUsageCalls >
        state.confirmedProgress.lastPersistedUsageCalls
    ) {
      state.confirmedProgress.lastPersistedUsageCalls =
        outcome.writtenUsageCalls;
    }
    if (outcome.confirmedWork) {
      if (outcome.confirmedWork.reviewCard) {
        state.confirmedProgress.confirmedReviewCard =
          outcome.confirmedWork.reviewCard;
      }
      state.confirmedProgress.persistedConfirmedReceipt =
        outcome.confirmedWork.receipt;
      state.confirmedProgress.persistedConfirmedUsageCalls =
        outcome.confirmedWork.calls;
    }
  };
  const hasConfirmedReceipt = (): boolean =>
    state.confirmedProgress.persistedConfirmedReceipt !== null ||
    state.confirmedProgress.pendingConfirmedReceipt !== null;
  const writeUsageProgressInTx = (
    allowSubmittedOrStopped: boolean,
  ): number | null => {
    const usage = usageRecorder.snapshot();
    if (
      usage.calls <= 0 ||
      usage.calls <= state.confirmedProgress.lastPersistedUsageCalls
    )
      return null;
    const base: ApplicationAttemptProgress = state.formProgress
      .attemptProgress ?? {
      pageUrl: startingUrl ?? target,
      step: { label: null, index: null, total: null },
      filledFields: [],
      uploadedFiles: [],
    };
    const wrote = applications.saveAttemptProgress(
      row.id,
      row.attempt,
      {
        ...base,
        ...(state.formProgress.attemptUploadReceipts.length
          ? { uploadReceipts: state.formProgress.attemptUploadReceipts }
          : {}),
        ...(sendSnapshots.size ? { sends: [...sendSnapshots.values()] } : {}),
        usage,
      },
      { allowSubmittedOrStopped },
    );
    return wrote ? usage.calls : null;
  };
  return {
    commitInMemoryProgressState,
    hasConfirmedReceipt,
    writeUsageProgressInTx,
  };
}

export type ConfirmedWorkCommit = {
  receipt: SubmissionOutcomeRecord;
  reviewCard: ApplicationReviewCard | null;
  calls: number;
};
