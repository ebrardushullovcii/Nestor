import type { createModelUsageRecorder } from "@nestor/ai-providers";
import {
  buildConfirmedSubmissionDetails,
  parseReceiptAttemptNumber,
} from "./confirmed-submission-details";
import type {
  ApplicationAttemptProgress,
  ApplicationRow,
  JobDetail,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { accumulateApplyUsage } from "./apply-usage";
import type { ApplicationStepResult } from "./application-step-runner";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { readApplicationRunAttachments } from "./application-run-attachments";
import type { readApplicationRunHistory } from "./application-run-history";
import type { createProgressUsageWriter } from "./application-progress-usage";
import { type ConfirmedWorkCommit } from "./application-progress-usage";
import type { trackApplicationMailboxEvidence } from "./application-mailbox-evidence";
import type {
  createFormProgress,
  createConfirmedProgress,
} from "./application-attempt-state";

type CreateConfirmedWorkWriterInput = {
  row: ApplicationRow;
  earlierAttemptProgress: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["earlierAttemptProgress"];
  applications: ApplicationStore;
  artifact: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  usageRecorder: ReturnType<typeof createModelUsageRecorder>;
  job: JobDetail;
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  snapshotFor: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["snapshotFor"];
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  formProgress: ReturnType<typeof createFormProgress>;
  answerDependencies: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["answerDependencies"];
  durableEvidenceOptions: NonNullable<
    ReturnType<typeof trackApplicationMailboxEvidence>
  >["durableEvidenceOptions"];
  envelope: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["envelope"];
  profileDigest: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["profileDigest"];
  confirmedProgress: ReturnType<typeof createConfirmedProgress>;
  jobs: JobStore;
  writeUsageProgressInTx: NonNullable<
    ReturnType<typeof createProgressUsageWriter>
  >["writeUsageProgressInTx"];
  commitInMemoryProgressState: NonNullable<
    ReturnType<typeof createProgressUsageWriter>
  >["commitInMemoryProgressState"];
  hasConfirmedReceipt: NonNullable<
    ReturnType<typeof createProgressUsageWriter>
  >["hasConfirmedReceipt"];
};

export function createConfirmedWorkWriter(
  state: CreateConfirmedWorkWriterInput,
) {
  const {
    row,
    earlierAttemptProgress,
    applications,
    artifact,
    usageRecorder,
    job,
    target,
    previous,
    answerDependencies,
    durableEvidenceOptions,
    profileDigest,
    jobs,
    writeUsageProgressInTx,
    commitInMemoryProgressState,
    hasConfirmedReceipt,
  } = state;

  const writeConfirmedSubmissionWorkInTx = (
    receipt: SubmissionOutcomeRecord,
  ): ConfirmedWorkCommit | null => {
    if (receipt.outcome !== "submitted") return null;
    const parsedReceiptAttempt = parseReceiptAttemptNumber(
      row.id,
      receipt.resultId,
    );
    const isPriorAttempt =
      parsedReceiptAttempt !== null && parsedReceiptAttempt < row.attempt;
    const receiptAttempt = isPriorAttempt ? parsedReceiptAttempt : row.attempt;
    const priorProgress = isPriorAttempt
      ? earlierAttemptProgress.find((entry) => entry.attempt === receiptAttempt)
      : undefined;
    const receiptResume = isPriorAttempt
      ? applications.getResumeArtifact(row.id, receiptAttempt)
      : artifact;
    // Never substitute a newer attempt's draft PDF onto a prior attempt.
    if (!receiptResume) return null;
    const receiptUsage = usageRecorder.snapshot();

    const { execution, reviewCard } = buildConfirmedSubmissionDetails({
      jobId: row.jobId,
      company: job.company,
      targetUrl: target,
      receipt,
      sendSnapshot: readReceiptSnapshot(state, isPriorAttempt, receipt),
      review: readReceiptReview({
        isPriorAttempt,
        previous,
        receiptAttempt,
        formProgress: state.formProgress,
      }),
      currentReview: isPriorAttempt ? null : state.formProgress.currentReview,
      attemptProgress: isPriorAttempt
        ? priorProgress
        : state.formProgress.attemptProgress,
      attemptUploadReceipts: isPriorAttempt
        ? (priorProgress?.uploadReceipts ?? [])
        : state.formProgress.attemptUploadReceipts,
      previousPickerAttempts: previous?.execution.pickerAttempts,
      applyUsageTotals: accumulateApplyUsage(
        previous?.execution,
        receiptUsage,
        earlierAttemptProgress
          .filter(
            (entry) =>
              entry.attempt > (previous?.attempt ?? 0) &&
              entry.usage &&
              entry.usage.calls > 0,
          )
          .map((entry) => entry.usage!),
      ),
      answerDependencies: answerDependencies.snapshot(),
      durableEvidenceOptions: durableEvidenceOptions(),
    });
    const saved = applications.saveConfirmedSubmissionWork(row.id, {
      currentAttempt: row.attempt,
      attempt: receiptAttempt,
      resumeArtifact: receiptResume,
      execution,
      reviewCard,
      authorityEnvelopeId: isPriorAttempt
        ? (receipt.authorityEnvelopeId ?? null)
        : (state.envelope?.id ?? null),
      profileDigest,
    });
    if (!saved) return null;
    return { receipt, reviewCard, calls: receiptUsage.calls };
  };
  const syncConfirmedWorkInTx = (
    calls: number,
    explicitReceipt?: SubmissionOutcomeRecord,
  ): {
    confirmedWork: ConfirmedWorkCommit | null;
    clearedPending: boolean;
  } => {
    const candidate =
      explicitReceipt ?? state.confirmedProgress.pendingConfirmedReceipt;
    let confirmedWork = candidate
      ? writeConfirmedSubmissionWorkInTx(candidate)
      : null;
    const clearedPending = candidate !== null;
    // If a pending/older receipt was cleanly declined by the DB (or none was
    // pending), still refresh the already-committed receipt in the same tx.
    if (
      !confirmedWork &&
      state.confirmedProgress.persistedConfirmedReceipt &&
      calls > state.confirmedProgress.persistedConfirmedUsageCalls
    ) {
      confirmedWork = writeConfirmedSubmissionWorkInTx(
        state.confirmedProgress.persistedConfirmedReceipt,
      );
    }
    return { confirmedWork, clearedPending };
  };
  const persistConfirmedSubmissionDetails = (
    receipt: SubmissionOutcomeRecord,
  ) => {
    if (receipt.outcome !== "submitted") return;
    // Track the pending receipt separately from `persistedConfirmedReceipt`
    // so a rolled-back first write retries cleanly AND a rolled-back older
    // receipt never loses the already-committed newer receipt.
    state.confirmedProgress.pendingConfirmedReceipt = receipt;
    const committed = jobs.transaction(() => {
      const writtenUsageCalls = writeUsageProgressInTx(true);
      const { confirmedWork, clearedPending } = syncConfirmedWorkInTx(
        usageRecorder.snapshot().calls,
        receipt,
      );
      return { writtenUsageCalls, confirmedWork, clearedPending };
    });
    commitInMemoryProgressState(committed);
  };
  const persistProgressAndConfirmedUsage = () => {
    const committed = jobs.transaction(() => {
      const allowAfterConfirm = hasConfirmedReceipt();
      const writtenUsageCalls = writeUsageProgressInTx(allowAfterConfirm);
      const { confirmedWork, clearedPending } = syncConfirmedWorkInTx(
        usageRecorder.snapshot().calls,
      );
      return { writtenUsageCalls, confirmedWork, clearedPending };
    });
    commitInMemoryProgressState(committed);
  };
  return {
    syncConfirmedWorkInTx,
    persistConfirmedSubmissionDetails,
    persistProgressAndConfirmedUsage,
  };
}

function readReceiptSnapshot(
  {
    sendSnapshots,
    snapshotFor,
  }: Pick<CreateConfirmedWorkWriterInput, "snapshotFor" | "sendSnapshots">,
  isPriorAttempt: boolean,
  receipt: SubmissionOutcomeRecord,
) {
  return isPriorAttempt
    ? snapshotFor(receipt)
    : (sendSnapshots.get(receipt.idempotencyKey) ?? snapshotFor(receipt));
}

function readReceiptReview(input: {
  isPriorAttempt: boolean;
  previous: CreateConfirmedWorkWriterInput["previous"];
  receiptAttempt: number;
  formProgress: CreateConfirmedWorkWriterInput["formProgress"];
}) {
  const { isPriorAttempt, previous, receiptAttempt, formProgress } = input;
  return isPriorAttempt
    ? previous?.attempt === receiptAttempt
      ? previous.reviewCard
      : null
    : formProgress.review;
}
