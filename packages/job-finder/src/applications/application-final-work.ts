import {
  filterInvalidatedReviewAttachments,
  filterInvalidatedUploadReceipts,
  reviewWithVerifiedUploads,
} from "../applying/verified-upload-receipts";
import {
  buildPreparedApplicationSnapshot,
  embedPreparedApplicationSnapshotCheckpoint,
} from "../applying/prepared-application-snapshot";
import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { stampApplyTimingAttempt } from "./apply-usage";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import type { ApplicationStepResult } from "./application-step-runner";
import { buildEarlierConfirmedAttemptWork } from "./application-confirmed-attempt-review";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { readApplicationRunAttachments } from "./application-run-attachments";
import type { readApplicationRunHistory } from "./application-run-history";
import type { trackApplicationMailboxEvidence } from "./application-mailbox-evidence";
import type { executeApplicationForm } from "./application-form-execution";
import type { readApplicationFinalResult } from "./application-final-result";
import type { readEffectiveApplicationResult } from "./application-effective-results";
import type { createFormProgress } from "./application-attempt-state";

type BuildFinalApplicationWorkInput = {
  reviewSend: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["reviewSend"];
  isOwnBrowserHandoff: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["isOwnBrowserHandoff"];
  result: NonNullable<
    ApplicationStepResult<ReturnType<typeof executeApplicationForm>>
  >["result"];
  formProgress: ReturnType<typeof createFormProgress>;
  reviewResolvedFromSendSnapshot: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["reviewResolvedFromSendSnapshot"];
  effectiveSubmitted: NonNullable<
    ApplicationStepResult<ReturnType<typeof readEffectiveApplicationResult>>
  >["effectiveSubmitted"];
  prepared: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["prepared"];
  sends: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["sends"];
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  job: JobDetail;
  artifact: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  preparedSnapshot: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["preparedSnapshot"];
  finalUsageTotals: NonNullable<
    ApplicationStepResult<ReturnType<typeof readEffectiveApplicationResult>>
  >["finalUsageTotals"];
  questions: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["questions"];
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  answerDependencies: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["answerDependencies"];
  priorSubmittedAttempt: NonNullable<
    ApplicationStepResult<ReturnType<typeof readEffectiveApplicationResult>>
  >["priorSubmittedAttempt"];
  applications: ApplicationStore;
  row: ApplicationRow;
  earlierAttemptProgress: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["earlierAttemptProgress"];
  snapshotFor: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["snapshotFor"];
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  durableEvidenceOptions: NonNullable<
    ReturnType<typeof trackApplicationMailboxEvidence>
  >["durableEvidenceOptions"];
};

export function buildFinalApplicationWork(
  state: BuildFinalApplicationWorkInput,
) {
  const {
    reviewSend,
    isOwnBrowserHandoff,
    result,
    reviewResolvedFromSendSnapshot,
    effectiveSubmitted,
    prepared,
    sends,
    sanitizedResult,
    job,
    artifact,
    preparedSnapshot,
    finalUsageTotals,
    questions,
    previous,
    answerDependencies,
    priorSubmittedAttempt,
    applications,
    row,
    earlierAttemptProgress,
    snapshotFor,
    target,
    durableEvidenceOptions,
  } = state;

  // A review card resolved from an immutable pre-press send snapshot was
  // already filtered against pre-press invalidations at capture time; post-submit
  // form clears or redirects must never strip its verified attachments.
  // Only a pre-send pause or review can use live progress. Never modify a
  // send snapshot or attach a different browser's files to a handoff.
  const pausedReview =
    !reviewSend &&
    !isOwnBrowserHandoff &&
    (result.state === "paused" || result.state === "ready")
      ? reviewWithVerifiedUploads(
          state.formProgress.review,
          filterInvalidatedUploadReceipts(
            state.formProgress.liveUploadReceipts,
            state.formProgress.attemptProgress?.invalidatedUploadReceipts,
          ),
        )
      : state.formProgress.review;
  function selectFinalWorkReview() {
    return reviewResolvedFromSendSnapshot
      ? state.formProgress.review
      : filterInvalidatedReviewAttachments(
          pausedReview,
          state.formProgress.attemptProgress?.invalidatedUploadReceipts,
          state.formProgress.attemptProgress?.pageUrl,
        );
  }
  const finalWorkReview = selectFinalWorkReview();
  const parksReadyForPerson =
    result.state === "ready" &&
    !effectiveSubmitted &&
    (!prepared?.readyToSend || !sends);
  const finalWorkCheckpoints = parksReadyForPerson
    ? embedPreparedApplicationSnapshotCheckpoint(
        sanitizedResult.checkpoints,
        buildPreparedApplicationSnapshot({
          job,
          reviewCard: finalWorkReview,
          resumeArtifact: artifact,
          execution: sanitizedResult,
        }),
      )
    : preparedSnapshot && !effectiveSubmitted
      ? embedPreparedApplicationSnapshotCheckpoint(
          sanitizedResult.checkpoints,
          preparedSnapshot,
        )
      : sanitizedResult.checkpoints;
  const finalWorkExecution = {
    ...sanitizedResult,
    ...(sanitizedResult.agentTiming
      ? {
          agentTiming: stampApplyTimingAttempt(
            sanitizedResult.agentTiming,
            finalUsageTotals.preparationAttempts,
          ),
        }
      : {}),
    checkpoints: finalWorkCheckpoints,
    ...(effectiveSubmitted
      ? {
          state: "submitted" as const,
          outcome: "submitted" as const,
          submittedAt:
            effectiveSubmitted.verifiedAt ?? effectiveSubmitted.attemptedAt,
          nextActionLabel: null,
        }
      : {}),
    questions,
    // A run that never reached the form still keeps what earlier runs
    // learned about its pickers.
    pickerAttempts: sanitizedResult.pickerAttempts?.length
      ? sanitizedResult.pickerAttempts
      : (previous?.execution.pickerAttempts ?? []),
    applyUsageTotals: finalUsageTotals,
    answerDependencies: answerDependencies.snapshot(),
  };
  const { priorSubmittedResume, priorSubmittedDetails } =
    buildEarlierConfirmedAttemptWork({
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
    });
  return {
    finalWorkReview,
    finalWorkExecution,
    priorSubmittedResume,
    priorSubmittedDetails,
  };
}
