import type { applicationIdentity } from "./application-identity";
import type { ApplyPrePressSnapshot } from "@nestor/browser-agent";
import type {
  ApplicationReviewCard,
  ApplicationRow,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import type { ApplicationStepResult } from "./application-step-runner";
import type { lookupPreparationSend } from "./preparation-send-lookup";

type ValidatePreparationReceiptRevisionInput = {
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof lookupPreparationSend>>
  >["previous"];
  identity: ReturnType<typeof applicationIdentity>;
  row: ApplicationRow;
  decision: Parameters<
    NonNullable<
      Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
    >
  >[0];
  repeatedReport: NonNullable<
    ApplicationStepResult<ReturnType<typeof lookupPreparationSend>>
  >["repeatedReport"];
  inferredSend: NonNullable<
    ApplicationStepResult<ReturnType<typeof lookupPreparationSend>>
  >["inferredSend"];
  retainSend: (receipt: SubmissionOutcomeRecord) => void;
  recordPrePressSnapshot: (
    sendCallId: string,
    prePress: ApplyPrePressSnapshot | undefined,
    preparedAt: string,
    review?: ApplicationReviewCard,
  ) => void;
  persistConfirmedSubmissionDetails: (receipt: SubmissionOutcomeRecord) => void;
  applyScheduledReceiptCheck: (receipt: SubmissionOutcomeRecord) => string;
};

export function validatePreparationReceiptRevision(
  state: ValidatePreparationReceiptRevisionInput,
) {
  const {
    previous,
    identity,
    row,
    decision,
    repeatedReport,
    inferredSend,
    retainSend,
    recordPrePressSnapshot,
    persistConfirmedSubmissionDetails,
    applyScheduledReceiptCheck,
  } = state;

  if (
    !previous ||
    previous.applicationRecordId !== identity.applicationRecordId ||
    previous.jobId !== String(row.jobId)
  )
    return {
      completed: {
        recorded: false,
        content:
          "No send with that call ID belongs to this application. Read the send ledger and the result of submit_application.",
      },
    };
  const outcome =
    decision.outcome === "confirmed"
      ? "submitted"
      : decision.outcome === "failed"
        ? "not_submitted"
        : "outcome_uncertain";
  const reason =
    decision.outcome === "waiting"
      ? "awaiting_email_verification"
      : "model_observed_outcome";
  // One send call has one recorded outcome: confirming an already
  // submitted call (e.g. after browser receipt confirmation or on
  // finish) or repeating the same report adds no second row.
  function matchesEarlierSendReport(previous: SubmissionOutcomeRecord) {
    return (
      !inferredSend &&
      previous.outcome === outcome &&
      (previous.browserAction?.reason === reason ||
        previous.browserAction?.reason ===
          "model_reported_send_without_prior_intent") &&
      (!decision.verificationForm ||
        (previous.browserAction?.verificationForm?.origin ===
          decision.verificationForm.origin &&
          previous.browserAction.verificationForm.pathDigest ===
            decision.verificationForm.pathDigest))
    );
  }
  if (
    repeatedReport ||
    (previous.outcome === "submitted" && outcome === "submitted") ||
    matchesEarlierSendReport(previous)
  ) {
    retainSend(previous);
    if (previous.outcome === "submitted") {
      if (
        decision.prePressSnapshot &&
        previous.resultId === identity.resultId
      ) {
        recordPrePressSnapshot(
          previous.idempotencyKey,
          decision.prePressSnapshot,
          previous.verifiedAt ?? previous.attemptedAt,
        );
      }
      persistConfirmedSubmissionDetails(previous);
    }
    const scheduledNote = applyScheduledReceiptCheck(previous);
    return {
      completed: {
        recorded: true,
        sendCallId: previous.idempotencyKey,
        ...(previous.resultId !== identity.resultId
          ? { priorAttempt: true }
          : {}),
        content: `sendCallId=${previous.idempotencyKey} already has this ${decision.outcome} outcome recorded; nothing new was written. This call ID remains consumed and will never be replayed.${scheduledNote}`,
      },
    };
  }
  return { outcome, reason };
}
