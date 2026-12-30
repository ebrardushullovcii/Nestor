import { isDeepStrictEqual } from "node:util";
import type { applicationIdentity } from "./application-identity";
import { settleAllUnsettledApplicationSends } from "./uncertain-send-settlement";
import {
  SubmissionOutcomeRecordSchema,
  type ApplicationRow,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { randomUUID } from "node:crypto";
import type { createApplyFormPreparer } from "../applying/agent-application-preparation";
import { traceVerificationOutcome } from "./application-verification-trace";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { lookupInvestigatedSend } from "./receipt-check-send-lookup";
import type { buildInvestigatedSendEvidence } from "./receipt-check-send-evidence";

type ReviseInvestigatedSendInput = {
  ledger: Exclude<
    ApplicationStepResult<ReturnType<typeof lookupInvestigatedSend>>,
    { completed: unknown }
  >["ledger"];
  previous: SubmissionOutcomeRecord | null;
  identity: ReturnType<typeof applicationIdentity>;
  row: ApplicationRow;
  checkedReceipts: Map<string, SubmissionOutcomeRecord>;
  outcome: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["outcome"];
  sanitizedEvidence: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["sanitizedEvidence"];
  destinationRecord: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["destinationRecord"];
  evidenceEntry: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["evidenceEntry"];
  retainCheckedReceipt: (receipt: SubmissionOutcomeRecord) => void;
  checkedSummary: string | null;
  decision: Parameters<
    NonNullable<
      Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
    >
  >[0];
  noteReschedule: NonNullable<
    ReturnType<typeof buildInvestigatedSendEvidence>
  >["noteReschedule"];
  at: NonNullable<ReturnType<typeof buildInvestigatedSendEvidence>>["at"];
  repository: Exclude<
    ApplicationStepResult<ReturnType<typeof lookupInvestigatedSend>>,
    { completed: unknown }
  >["repository"];
  expectedOutcomeIds: Set<string>;
};

type InvestigatedSendRevision = Generator<
  unknown,
  {
    completed?: Awaited<
      ReturnType<
        NonNullable<
          Parameters<typeof createApplyFormPreparer>[0]["recordSendOutcome"]
        >
      >
    >;
  },
  unknown
>;

export function* reviseInvestigatedSend(
  state: ReviseInvestigatedSendInput,
): InvestigatedSendRevision {
  const {
    ledger,
    previous,
    identity,
    row,
    checkedReceipts,
    outcome,
    sanitizedEvidence,
    destinationRecord,
    evidenceEntry,
    retainCheckedReceipt,
    decision,
    noteReschedule,
    at,
    repository,
    expectedOutcomeIds,
  } = state;

  if (ledger && previous) {
    if (
      previous.applicationRecordId !== identity.applicationRecordId ||
      previous.jobId !== String(row.jobId)
    ) {
      return {
        completed: {
          recorded: false,
          content:
            "No send with that call ID belongs to this application. Read the send ledger facts.",
        },
      };
    }
    // The final report can repeat the receipt tool's
    // finding. Coalesce only a repeat from this check.
    // A later investigation still gets its own record.
    const prior = previous.evidence[0];
    function matchesRecordedReceipt(previous: SubmissionOutcomeRecord) {
      return (
        checkedReceipts.get(previous.idempotencyKey)?.id === previous.id &&
        previous.outcome === outcome &&
        prior?.summary === sanitizedEvidence &&
        isDeepStrictEqual(prior.destination, destinationRecord) &&
        isDeepStrictEqual(prior.receiptCheck, evidenceEntry.receiptCheck)
      );
    }
    const sameFinding = matchesRecordedReceipt(previous);
    if (
      (previous.outcome === "submitted" && outcome === "submitted") ||
      sameFinding
    ) {
      retainCheckedReceipt(previous);
      state.checkedSummary =
        state.checkedSummary ??
        previous.evidence[0]?.summary ??
        sanitizedEvidence;
      return {
        completed: {
          recorded: true,
          sendCallId: previous.idempotencyKey,
          content: `sendCallId=${previous.idempotencyKey} already has this ${decision.outcome} outcome recorded; nothing new was written. This call ID remains consumed and will never be replayed.${noteReschedule()}`,
        },
      };
    }
    function readReceiptBaseOutcomeId(previous: SubmissionOutcomeRecord) {
      return previous.id.replace(/(?:_model_[0-9a-f-]+)+$/iu, "");
    }
    const baseOutcomeId = readReceiptBaseOutcomeId(previous);
    const receipt = SubmissionOutcomeRecordSchema.parse({
      ...previous,
      id: `${baseOutcomeId || previous.id}_model_${randomUUID()}`,
      outcome,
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
        ...previous.browserAction,
        reason: "model_observed_outcome",
      },
    });
    const recorded = yield* waitFor(
      repository.resolveSubmissionOutcome({
        expectedOutcomeId: previous.id,
        expectedIdempotencyRevision: ledger.revision,
        revisedAt: at,
        outcome: receipt,
      }),
    );
    if (recorded.status !== "recorded" && recorded.status !== "duplicate") {
      return {
        completed: {
          recorded: false,
          content: `The ledger update returned ${recorded.status}; read its current state before deciding again.`,
        },
      };
    }
    retainCheckedReceipt(receipt);
    state.checkedSummary = sanitizedEvidence;
    if (recorded.status === "recorded")
      traceVerificationOutcome(receipt, previous);
    function isConfirmedDelivery(outcome: string) {
      return outcome === "submitted" || outcome === "not_submitted";
    }
    if (isConfirmedDelivery(outcome)) {
      const siblings = yield* waitFor(
        settleAllUnsettledApplicationSends({
          repository,
          jobId: String(row.jobId),
          applicationRecordId: identity.applicationRecordId,
          resolution: outcome,
          evidenceKind: "employer_site_state",
          summary: sanitizedEvidence,
          destination: destinationRecord,
          excludeSendCallIds: new Set([receipt.idempotencyKey]),
          expectedOutcomeIds,
          browserActionReason: "model_observed_outcome",
          now: at,
          onRecorded: traceVerificationOutcome,
        }),
      );
      for (const sibling of siblings.outcomes) {
        retainCheckedReceipt(sibling);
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
  return {};
}
