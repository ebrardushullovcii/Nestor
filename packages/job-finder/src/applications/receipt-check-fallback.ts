import type { applicationIdentity } from "./application-identity";
import { settleAllUnsettledApplicationSends } from "./uncertain-send-settlement";
import {
  SubmissionOutcomeRecordSchema,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { randomUUID } from "node:crypto";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import { traceVerificationOutcome } from "./application-verification-trace";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { lookupInvestigatedSend } from "./receipt-check-send-lookup";
import type { buildInvestigatedSendEvidence } from "./receipt-check-send-evidence";

type RecordInvestigatedSendWithoutLedgerInput = {
  baseReceipt: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["baseReceipt"];
  identity: ReturnType<typeof applicationIdentity>;
  row: ApplicationRow;
  outcome: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["outcome"];
  at: NonNullable<ReturnType<typeof buildInvestigatedSendEvidence>>["at"];
  evidenceEntry: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["evidenceEntry"];
  retainCheckedReceipt: (receipt: SubmissionOutcomeRecord) => void;
  applications: ApplicationStore;
  checkedSummary: string | null;
  sanitizedEvidence: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["sanitizedEvidence"];
  repository: Exclude<
    ApplicationStepResult<ReturnType<typeof lookupInvestigatedSend>>,
    { completed: unknown }
  >["repository"];
  destinationRecord: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["destinationRecord"];
  expectedOutcomeIds: Set<string>;
  noteReschedule: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["noteReschedule"];
  decision: Parameters<
    NonNullable<
      Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
    >
  >[0];
};

export function* recordInvestigatedSendWithoutLedger(
  state: RecordInvestigatedSendWithoutLedgerInput,
): Generator<
  unknown,
  {
    completed: Awaited<
      ReturnType<
        NonNullable<
          Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
        >
      >
    >;
  },
  unknown
> {
  const {
    baseReceipt,
    identity,
    row,
    outcome,
    at,
    evidenceEntry,
    retainCheckedReceipt,
    applications,
    sanitizedEvidence,
    repository,
    destinationRecord,
    expectedOutcomeIds,
    noteReschedule,
    decision,
  } = state;

  const fallbackKey =
    baseReceipt?.idempotencyKey ?? `model_check_${identity.resultId}`;
  function buildReceiptFromLegacyRow() {
    return SubmissionOutcomeRecordSchema.parse({
      id: baseReceipt
        ? `${baseReceipt.id.replace(/(?:_model_[0-9a-f-]+)+$/iu, "")}_model_${randomUUID()}`
        : `${fallbackKey}_model_${randomUUID()}`,
      preflightId: baseReceipt?.preflightId ?? fallbackKey,
      idempotencyKey: fallbackKey,
      authorityEnvelopeId: baseReceipt?.authorityEnvelopeId ?? fallbackKey,
      authorityRevision: baseReceipt?.authorityRevision ?? 1,
      ...identity,
      jobId: String(row.jobId),
      outcome,
      attemptedAt: baseReceipt?.attemptedAt ?? at,
      verifiedAt: outcome === "outcome_uncertain" ? null : at,
      evidence: [evidenceEntry],
      retry: {
        eligible: false,
        blockReason:
          outcome === "submitted"
            ? "submission_confirmed"
            : outcome === "not_submitted"
              ? "policy_decision"
              : "outcome_uncertain",
      },
      browserAction: {
        ...(baseReceipt?.browserAction ?? {}),
        reason: "model_observed_outcome",
      },
    });
  }
  const receipt = buildReceiptFromLegacyRow();
  retainCheckedReceipt(receipt);
  // A row-only legacy send has no ledger revision to
  // project if the check is interrupted after this tool.
  const current = applications.getApplication(row.id);
  if (
    outcome === "submitted" &&
    (current?.state === "needs_you" || current?.state === "blocked")
  ) {
    applications.recordSubmission(row.id, row.attempt, receipt);
  }
  state.checkedSummary = sanitizedEvidence;
  if (outcome === "submitted" || outcome === "not_submitted") {
    const remaining = yield* waitFor(
      settleAllUnsettledApplicationSends({
        repository,
        jobId: String(row.jobId),
        applicationRecordId: identity.applicationRecordId,
        resolution: outcome,
        evidenceKind: "employer_site_state",
        summary: sanitizedEvidence,
        destination: destinationRecord,
        expectedOutcomeIds,
        browserActionReason: "model_observed_outcome",
        now: at,
        onRecorded: traceVerificationOutcome,
      }),
    );
    for (const settledEntry of remaining.outcomes) {
      retainCheckedReceipt(settledEntry);
    }
  }
  const scheduledNote = noteReschedule();
  return {
    completed: {
      recorded: true,
      sendCallId: receipt.idempotencyKey,
      content: `Recorded ${decision.outcome} for sendCallId=${receipt.idempotencyKey}: ${sanitizedEvidence}. No send was replayed.${scheduledNote}`,
    },
  };
}
