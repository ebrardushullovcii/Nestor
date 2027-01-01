import {
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { mergeMonotonicUsage } from "../submissions/submission-usage";
import {
  originOfUrl,
  filterInvalidatedCardAttachments,
} from "../preparation/upload-invalidation";
import type {
  ConfirmedDetailSql,
  ConfirmedProgress,
  ExistingApplicationDetails,
} from "./confirmed-detail-types";
export function refreshConfirmedExecution(input: {
  sql: ConfirmedDetailSql;
  existing: ExistingApplicationDetails & { execution_json: string };
  receipt: SubmissionOutcomeRecord;
  jobId: number;
  applicationId: number;
  targetAttempt: number;
  cumulativeUsage: ConfirmedProgress["totals"];
  usageAttemptCount: number;
}) {
  const {
    sql,
    existing,
    receipt,
    jobId,
    applicationId,
    targetAttempt,
    cumulativeUsage,
    usageAttemptCount,
  } = input;
  const submittedAt = receipt.verifiedAt ?? receipt.attemptedAt;
  let wasNotSubmitted = false;
  try {
    const parsedExec = ApplyExecutionResultSchema.parse(
      JSON.parse(existing.execution_json),
    );
    wasNotSubmitted = parsedExec.state !== "submitted";
    const isEarlyConfirmation =
      parsedExec.checkpoints.length === 1 &&
      parsedExec.checkpoints[0]?.id === `checkpoint_${jobId}_confirmed`;
    const shouldRefreshUsage = Boolean(
      cumulativeUsage &&
      cumulativeUsage.calls > 0 &&
      (isEarlyConfirmation || wasNotSubmitted) &&
      cumulativeUsage.calls > (parsedExec.applyUsageTotals?.calls ?? 0),
    );
    if (wasNotSubmitted || shouldRefreshUsage) {
      const updatedExec = ApplyExecutionResultSchema.parse({
        ...parsedExec,
        ...(wasNotSubmitted
          ? {
              state: "submitted" as const,
              outcome: "submitted" as const,
              submittedAt: parsedExec.submittedAt ?? submittedAt,
              nextActionLabel: null,
            }
          : {}),
        ...(shouldRefreshUsage && cumulativeUsage
          ? {
              applyUsageTotals: mergeMonotonicUsage(
                parsedExec.applyUsageTotals,
                cumulativeUsage,
                Math.max(usageAttemptCount, targetAttempt),
              ),
            }
          : {}),
      });
      sql(
        "UPDATE application_details SET execution_json = ? WHERE application_id = ? AND attempt = ?",
      ).run(JSON.stringify(updatedExec), applicationId, targetAttempt);
    }
  } catch {
    // Leave existing execution_json intact if parsing fails.
  }
  return wasNotSubmitted;
}
export function refreshConfirmedReview(input: {
  sql: ConfirmedDetailSql;
  existing: ExistingApplicationDetails & { review_json: string };
  receipt: SubmissionOutcomeRecord;
  applicationId: number;
  targetAttempt: number;
  parsedProgress: ConfirmedProgress["targetProgress"];
  wasNotSubmitted: boolean;
}) {
  const {
    sql,
    existing,
    receipt,
    applicationId,
    targetAttempt,
    parsedProgress,
    wasNotSubmitted,
  } = input;
  const invalidations = parsedProgress?.invalidatedUploadReceipts;
  const sendSnapshot = parsedProgress?.sends?.find(
    (entry) => entry.sendCallId === receipt.idempotencyKey,
  );
  if (
    (invalidations?.length && !sendSnapshot?.review) ||
    (wasNotSubmitted && sendSnapshot?.review)
  ) {
    try {
      const parsedReview = ApplicationReviewCardSchema.parse(
        JSON.parse(existing.review_json),
      );
      let reconciledReview = parsedReview;
      if (wasNotSubmitted && sendSnapshot?.review) {
        // Preserve the pre-press send snapshot's verified attachments verbatim
        // without retroactively applying post-submit form-clear invalidations.
        const snapshotReview = ApplicationReviewCardSchema.parse(
          sendSnapshot.review,
        );
        const snapshotOrigin = originOfUrl(snapshotReview.pageUrl);
        const existingOrigin = originOfUrl(parsedReview.pageUrl);
        const sameOrigin =
          !snapshotOrigin ||
          !existingOrigin ||
          snapshotOrigin === existingOrigin;
        reconciledReview =
          snapshotReview.answers.length > 0 ||
          parsedReview.answers.length === 0 ||
          !sameOrigin
            ? snapshotReview
            : {
                ...parsedReview,
                attachments: snapshotReview.attachments,
              };
      } else if (invalidations?.length && !sendSnapshot?.review) {
        reconciledReview = ApplicationReviewCardSchema.parse(
          filterInvalidatedCardAttachments(
            parsedReview,
            invalidations,
            parsedProgress?.pageUrl,
          ),
        );
      }
      const reconciledJson = JSON.stringify(reconciledReview);
      if (reconciledJson !== existing.review_json) {
        sql(
          "UPDATE application_details SET review_json = ? WHERE application_id = ? AND attempt = ?",
        ).run(reconciledJson, applicationId, targetAttempt);
      }
    } catch {
      // Leave existing review_json intact if parsing fails.
    }
  }
}
