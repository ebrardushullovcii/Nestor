import { collectVerifiedUploadReceipts } from "../applying/verified-upload-receipts";
import { compactAfterPressObservations } from "@nestor/browser-agent";
import {
  SubmissionOutcomeRecordSchema,
  type ApplicationAttemptProgress,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { unpressedSendNote } from "./send-attempt-facts";
import { currentSendOutcomes } from "../applying/current-send-outcomes";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { continueApplicationPage } from "./application-page-continuation";
import type { readApplicationRunAttachments } from "./application-run-attachments";

type ReadApplicationRunHistoryInput = {
  deps: ApplicationServiceDeps;
  row: ApplicationRow;
  identity: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  applications: ApplicationStore;
  earlierReview: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["earlierReview"];
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  artifact: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  attachmentArtifacts: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["attachmentArtifacts"];
  keptPage: NonNullable<
    ApplicationStepResult<ReturnType<typeof continueApplicationPage>>
  >["keptPage"];
  instructions: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["instructions"];
};

export function* readApplicationRunHistory(
  state: ReadApplicationRunHistoryInput,
) {
  const {
    deps,
    row,
    identity,
    applications,
    earlierReview,
    previous,
    artifact,
    attachmentArtifacts,
    keptPage,
    instructions,
  } = state;

  const readSendHistory = async () =>
    currentSendOutcomes(
      deps.authorityRepository,
      await deps.authorityRepository.listSubmissionOutcomeRecords({
        jobId: String(row.jobId),
      }),
    );
  const previousSends = yield* waitFor(readSendHistory());
  const ownSends = previousSends.flatMap((entry) => {
    const parsed = SubmissionOutcomeRecordSchema.safeParse(entry);
    return parsed.success &&
      parsed.data.applicationRecordId === identity.applicationRecordId
      ? [parsed.data]
      : [];
  });
  const reportedNonDeliveries = ownSends.flatMap((send) => {
    if (send.outcome !== "not_submitted") return [];
    const report = send.evidence.find(
      (entry) => entry.kind === "operator_confirmation",
    );
    if (!report) return [];
    return [
      {
        sendCallId: send.idempotencyKey,
        attemptedAt: send.attemptedAt,
        reportedAt: report.observedAt,
        actionIssued: send.browserAction?.actionIssued ?? null,
        destination: report.destination,
      },
    ];
  });
  const earlierAttemptProgress = applications.earlierAttemptProgress(
    row.id,
    row.attempt,
  );
  const findResumeArtifactForUpload = (
    artifactId: string,
    throughAttempt: number,
  ) => applications.findResumeArtifact(row.id, artifactId, throughAttempt);
  const verifiedUploadReceipts = collectVerifiedUploadReceipts({
    currentAttempt: row.attempt,
    earlierAttemptProgress,
    previousReview: earlierReview,
    previousAttempt: previous?.attempt,
    currentArtifact: artifact,
    attachmentArtifacts,
    findResumeArtifact: findResumeArtifactForUpload,
  });
  const earlierSend = ownSends
    .filter((send) => send.outcome === "outcome_uncertain")
    .sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt));
  const progressForSend = (id: string) =>
    earlierAttemptProgress.findLast(({ sends }) =>
      sends?.some(({ sendCallId }) => sendCallId === id),
    );
  const snapshotFor = (send: SubmissionOutcomeRecord) =>
    progressForSend(send.idempotencyKey)?.sends?.find(
      ({ sendCallId }) => sendCallId === send.idempotencyKey,
    );
  const waitingSends = earlierSend.filter(
    (send) => send.browserAction?.reason === "awaiting_email_verification",
  );
  const waitingSendIds = new Set(
    waitingSends.map((send) => send.idempotencyKey),
  );
  const priorWaitingReceipt = keptPage ? waitingSends[0] : undefined;
  const waitingProgress = priorWaitingReceipt
    ? progressForSend(priorWaitingReceipt.idempotencyKey)
    : undefined;
  const waitingDestination = priorWaitingReceipt?.evidence[0]?.destination;
  const legacyWaitingUrl =
    waitingProgress?.pageUrl ??
    (waitingDestination
      ? waitingDestination.origin + waitingDestination.safePath
      : undefined);
  const priorWaitingSend = priorWaitingReceipt
    ? {
        sendCallId: priorWaitingReceipt.idempotencyKey,
        pressedAt: priorWaitingReceipt.attemptedAt,
        ...(priorWaitingReceipt.browserAction?.verificationForm
          ? {
              verificationForm:
                priorWaitingReceipt.browserAction.verificationForm,
            }
          : legacyWaitingUrl
            ? { pageUrl: legacyWaitingUrl }
            : {}),
      }
    : undefined;
  const sendFacts = ({
    review,
    afterPress,
    ...snapshot
  }: NonNullable<ApplicationAttemptProgress["sends"]>[number]) => ({
    ...snapshot,
    ...(afterPress
      ? { afterPress: compactAfterPressObservations(afterPress) }
      : {}),
    filledValues: review.answers.map(({ question, answer }) => ({
      field: question,
      value: answer,
    })),
  });
  const uncertainSendObservations = earlierSend.flatMap((send) => {
    const snapshot = snapshotFor(send);
    return snapshot ? [sendFacts(snapshot)] : [];
  });
  const uncertainSendIds = new Set(
    earlierSend.map((send) => send.idempotencyKey),
  );
  for (const previousSend of previousSends)
    instructions.push(
      waitingSendIds.has(previousSend.idempotencyKey)
        ? `Send ledger: sendCallId=${previousSend.idempotencyKey} is waiting for emailed verification. Continue on the retained verification form if it is still open, or check the employer site for what happened. Record the outcome on that sendCallId.`
        : `Send ledger: a send to this posting at ${previousSend.attemptedAt} is ${previousSend.outcome} (sendCallId=${previousSend.idempotencyKey}).${unpressedSendNote(previousSend)} This is recorded history, not permission to replay it. Check the site's applied list or confirmation before a new send decision. If you find the outcome of this call, use its sendCallId in record_send_outcome or finish.sendOutcome.`,
    );
  return {
    readSendHistory,
    earlierAttemptProgress,
    findResumeArtifactForUpload,
    verifiedUploadReceipts,
    earlierSend,
    snapshotFor,
    priorWaitingSend,
    priorWaitingReceipt,
    sendFacts,
    uncertainSendObservations,
    uncertainSendIds,
    reportedNonDeliveries,
  };
}
