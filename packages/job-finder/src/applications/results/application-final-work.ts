import {
  filterInvalidatedReviewAttachments,
  filterInvalidatedUploadReceipts,
  reviewWithVerifiedUploads,
} from "../../applying/documents/verified-upload-receipts";
import {
  buildPreparedApplicationSnapshot,
  embedPreparedApplicationSnapshotCheckpoint,
} from "../../applying/preparation/prepared-application-snapshot";
import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { stampApplyTimingAttempt } from "../attempts/apply-usage";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import { buildEarlierConfirmedAttemptWork } from "../preparation/application-confirmed-attempt-review";
import type { loadApplicationRunResume } from "../preparation/application-run-resume";
import type { loadApplicationRunSettings } from "../admission/application-run-settings";
import type { readApplicationRunAttachments } from "../preparation/application-run-attachments";
import type { readApplicationRunHistory } from "../send-records/application-run-history";
import type { trackApplicationMailboxEvidence } from "../run/application-mailbox-evidence";
import type { executeApplicationForm } from "../run/application-form-execution";
import type { readApplicationFinalResult } from "./application-final-result";
import type { readEffectiveApplicationResult } from "./application-effective-results";
import type { createFormProgress } from "../attempts/application-attempt-state";

type BuildFinalApplicationWorkInput = {
  reviewSend: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["reviewSend"];
  isOwnBrowserHandoff: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["isOwnBrowserHandoff"];
  result: NonNullable<
    Awaited<ReturnType<typeof executeApplicationForm>>
  >["result"];
  formProgress: ReturnType<typeof createFormProgress>;
  reviewResolvedFromSendSnapshot: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["reviewResolvedFromSendSnapshot"];
  effectiveSubmitted: NonNullable<
    Awaited<ReturnType<typeof readEffectiveApplicationResult>>
  >["effectiveSubmitted"];
  prepared: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["prepared"];
  sends: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
  >["sends"];
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  job: JobDetail;
  artifact: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  preparedSnapshot: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunResume>>
  >["preparedSnapshot"];
  finalUsageTotals: NonNullable<
    Awaited<ReturnType<typeof readEffectiveApplicationResult>>
  >["finalUsageTotals"];
  questions: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["questions"];
  previous: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  answerDependencies: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunAttachments>>
  >["answerDependencies"];
  priorSubmittedAttempt: NonNullable<
    Awaited<ReturnType<typeof readEffectiveApplicationResult>>
  >["priorSubmittedAttempt"];
  applications: ApplicationStore;
  row: ApplicationRow;
  earlierAttemptProgress: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["earlierAttemptProgress"];
  snapshotFor: NonNullable<
    Awaited<ReturnType<typeof readApplicationRunHistory>>
  >["snapshotFor"];
  target: NonNullable<
    Awaited<ReturnType<typeof loadApplicationRunSettings>>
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
