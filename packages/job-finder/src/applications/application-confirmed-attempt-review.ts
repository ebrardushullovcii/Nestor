import { buildConfirmedSubmissionDetails } from "./confirmed-submission-details";
import {
  filterInvalidatedReviewAttachments,
  selectReviewWithSendSnapshot,
} from "../applying/verified-upload-receipts";
import type {
  ApplicationAttemptProgress,
  ApplicationRow,
  JobDetail,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { sanitizeDurableMailboxEvidence } from "@nestor/core/run-trace";
import type { applicationAnswerDependencies } from "./answer-dependencies";
import type { ApplicationStepResult } from "./application-step-runner";
import type { verifyApplicationPreparedResume } from "./prepared-resume-verification";

type BuildEarlierConfirmedAttemptWorkInput = {
  priorSubmittedAttempt: number | null;
  applications: ApplicationStore;
  row: ApplicationRow;
  effectiveSubmitted: SubmissionOutcomeRecord | null;
  earlierAttemptProgress: ReturnType<
    ApplicationStore["earlierAttemptProgress"]
  >;
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof verifyApplicationPreparedResume>>
  >["previous"];
  snapshotFor: (
    send: SubmissionOutcomeRecord,
  ) => NonNullable<ApplicationAttemptProgress["sends"]>[number] | undefined;
  finalUsageTotals: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    reasoningTokens: number;
    calls: number;
    unreportedCalls: number;
    preparationAttempts: number;
    estimated?:
      | {
          method: "utf8_bytes_div_4_visible_only";
          inputTokens: number;
          outputTokens: number;
          calls: number;
        }
      | undefined;
  };
  job: JobDetail;
  target: string;
  answerDependencies: ReturnType<typeof applicationAnswerDependencies>;
  durableEvidenceOptions: () => Parameters<
    typeof sanitizeDurableMailboxEvidence
  >[1];
};

export function buildEarlierConfirmedAttemptWork(
  state: BuildEarlierConfirmedAttemptWorkInput,
) {
  const {
    priorSubmittedAttempt,
    applications,
    row,
    effectiveSubmitted,
    earlierAttemptProgress,
    previous,
    snapshotFor,
    finalUsageTotals,
    job,
    target,
    answerDependencies,
    durableEvidenceOptions,
  } = state;

  const priorSubmittedResume =
    priorSubmittedAttempt !== null
      ? applications.getResumeArtifact(row.id, priorSubmittedAttempt)
      : null;
  const priorSubmittedDetails =
    priorSubmittedAttempt !== null && effectiveSubmitted && priorSubmittedResume
      ? (() => {
          const priorProgress = earlierAttemptProgress.find(
            (entry) => entry.attempt === priorSubmittedAttempt,
          );
          if (previous && previous.attempt === priorSubmittedAttempt) {
            const priorSnapshot = snapshotFor(effectiveSubmitted);
            const priorReview = priorSnapshot?.review
              ? selectReviewWithSendSnapshot(
                  priorSnapshot.review,
                  previous.reviewCard,
                )
              : filterInvalidatedReviewAttachments(
                  previous.reviewCard,
                  priorProgress?.invalidatedUploadReceipts,
                  priorProgress?.pageUrl,
                );
            return {
              execution: {
                ...previous.execution,
                state: "submitted" as const,
                outcome: "submitted" as const,
                submittedAt:
                  effectiveSubmitted.verifiedAt ??
                  effectiveSubmitted.attemptedAt,
                nextActionLabel: null,
                applyUsageTotals: finalUsageTotals,
              },
              reviewCard: priorReview,
            };
          }
          return buildConfirmedSubmissionDetails({
            jobId: row.jobId,
            company: job.company,
            targetUrl: target,
            receipt: effectiveSubmitted,
            sendSnapshot: snapshotFor(effectiveSubmitted),
            review: null,
            currentReview: null,
            attemptProgress: priorProgress,
            attemptUploadReceipts: priorProgress?.uploadReceipts ?? [],
            previousPickerAttempts: previous?.execution.pickerAttempts,
            applyUsageTotals: finalUsageTotals,
            answerDependencies: answerDependencies.snapshot(),
            durableEvidenceOptions: durableEvidenceOptions(),
          });
        })()
      : null;
  return { priorSubmittedResume, priorSubmittedDetails };
}
