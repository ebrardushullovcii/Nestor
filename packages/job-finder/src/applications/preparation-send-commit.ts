import type { applicationIdentity } from "./application-identity";
import type { ApplyPrePressSnapshot } from "@nestor/browser-agent";
import type {
  ApplicationReviewCard,
  ApplicationRow,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { traceVerificationOutcome } from "./application-verification-trace";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { lookupPreparationSend } from "./preparation-send-lookup";
import type { buildPreparationReceiptRevision } from "./preparation-send-evidence";

type CommitPreparationReceiptRevisionInput = {
  repository: NonNullable<
    ApplicationStepResult<ReturnType<typeof lookupPreparationSend>>
  >["repository"];
  previous: SubmissionOutcomeRecord;
  ledger: NonNullable<
    Awaited<
      ReturnType<
        ApplicationServiceDeps["authorityRepository"]["getSubmissionIdempotencyRecord"]
      >
    >
  >;
  at: NonNullable<ReturnType<typeof buildPreparationReceiptRevision>>["at"];
  receipt: NonNullable<
    ReturnType<typeof buildPreparationReceiptRevision>
  >["receipt"];
  retainSend: (receipt: SubmissionOutcomeRecord) => void;
  decision: Parameters<
    NonNullable<
      Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
    >
  >[0];
  identity: ReturnType<typeof applicationIdentity>;
  recordPrePressSnapshot: (
    sendCallId: string,
    prePress: ApplyPrePressSnapshot | undefined,
    preparedAt: string,
    review?: ApplicationReviewCard,
  ) => void;
  persistConfirmedSubmissionDetails: (receipt: SubmissionOutcomeRecord) => void;
  applications: ApplicationStore;
  row: ApplicationRow;
  applyScheduledReceiptCheck: (receipt: SubmissionOutcomeRecord) => string;
  sanitizedEvidence: string;
};

export function* commitPreparationReceiptRevision(
  state: CommitPreparationReceiptRevisionInput,
) {
  const {
    repository,
    previous,
    ledger,
    at,
    receipt,
    retainSend,
    decision,
    identity,
    recordPrePressSnapshot,
    persistConfirmedSubmissionDetails,
    applications,
    row,
    applyScheduledReceiptCheck,
    sanitizedEvidence,
  } = state;

  const recorded = yield* waitFor(
    repository.resolveSubmissionOutcome({
      expectedOutcomeId: previous.id,
      expectedIdempotencyRevision: ledger.revision,
      revisedAt: at,
      outcome: receipt,
    }),
  );
  if (recorded.status !== "recorded" && recorded.status !== "duplicate")
    return {
      completed: {
        recorded: false,
        content: `The ledger update returned ${recorded.status}; read its current state before deciding again.`,
      },
    };
  retainSend(receipt);
  if (receipt.outcome === "submitted") {
    if (decision.prePressSnapshot && receipt.resultId === identity.resultId) {
      recordPrePressSnapshot(
        receipt.idempotencyKey,
        decision.prePressSnapshot,
        receipt.verifiedAt ?? receipt.attemptedAt,
      );
    }
    persistConfirmedSubmissionDetails(receipt);
  }
  if (decision.outcome === "waiting")
    applications.recordUnsettledSend(row.id, row.attempt, receipt);
  if (recorded.status === "recorded")
    traceVerificationOutcome(receipt, previous);
  const scheduledNote = applyScheduledReceiptCheck(receipt);
  return {
    completed: {
      recorded: true,
      sendCallId: receipt.idempotencyKey,
      ...(receipt.resultId !== identity.resultId ? { priorAttempt: true } : {}),
      content:
        decision.outcome === "confirmed"
          ? `Recorded confirmed for sendCallId=${receipt.idempotencyKey}: ${sanitizedEvidence}. The submission is confirmed; this call ID remains consumed and will never be replayed.`
          : `Recorded ${decision.outcome} for sendCallId=${receipt.idempotencyKey}: ${sanitizedEvidence}. The form remains bound. This call ID remains consumed and will never be replayed.${scheduledNote}`,
    },
  };
}
