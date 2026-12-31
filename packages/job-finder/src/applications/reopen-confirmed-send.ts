import { randomUUID } from "node:crypto";

import {
  SubmissionOutcomeRecordSchema,
  type ReopenConfirmedSendResult,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { SendGuards } from "@nestor/db/job-store";

/** The ledger reason on a confirmation the person reopened for checking. */
export const REOPENED_FOR_CHECK_REASON = "reopened_for_check";

/**
 * The person doubts a send the ledger records as confirmed (for example the
 * receipt only quoted a scheduled or later delivery). Append an uncertain
 * revision of the same send call, so the application is checked again like
 * any unconfirmed send: by the person on the employer's site, or by a
 * verification-only AI check. Nothing is sent or replayed; the original
 * confirmation stays in the ledger as history (ADR 0079, mechanics 3 and 4).
 */
export async function reopenConfirmedSend(input: {
  applications: Pick<
    ApplicationStore,
    "getApplication" | "getSubmissionReceipt"
  >;
  repository: Pick<
    SendGuards,
    | "getSubmissionIdempotencyRecord"
    | "resolveSubmissionOutcome"
    | "reviseKeylessSubmissionOutcome"
  >;
  id: number;
  note?: string | null;
  now?: () => Date;
}): Promise<ReopenConfirmedSendResult> {
  const { applications, repository, id } = input;
  const row = applications.getApplication(id);
  const receipt = row ? applications.getSubmissionReceipt(id) : null;
  if (
    !row ||
    row.state !== "submitted" ||
    receipt?.outcome !== "submitted" ||
    receipt.jobId !== String(row.jobId) ||
    receipt.applicationRecordId !== `application_${id}`
  )
    return { reopened: false, reason: "not_confirmed" };
  const ledger = await repository.getSubmissionIdempotencyRecord(
    receipt.idempotencyKey,
  );
  if (ledger && ledger.outcomeId !== receipt.id)
    return { reopened: false, reason: "stale" };
  const destination = receipt.evidence[0]?.destination;
  if (!destination) return { reopened: false, reason: "no_ledger_record" };
  const { at, outcome } = buildReopenedOutcome(input, receipt, destination);
  if (ledger) {
    const result = await repository.resolveSubmissionOutcome({
      expectedOutcomeId: receipt.id,
      expectedIdempotencyRevision: ledger.revision,
      revisedAt: at,
      outcome,
    });
    if (result.status !== "recorded" && result.status !== "duplicate")
      return { reopened: false, reason: "stale" };
    return { reopened: true, outcome: result.outcome ?? outcome };
  }
  if (typeof repository.reviseKeylessSubmissionOutcome !== "function")
    return { reopened: false, reason: "no_ledger_record" };
  const result = await repository.reviseKeylessSubmissionOutcome({
    previousOutcome: receipt,
    revisedAt: at,
    outcome,
  });
  if (result.status === "recorded" || result.status === "duplicate")
    return { reopened: true, outcome: result.outcome };
  if (result.status === "missing")
    return { reopened: false, reason: "no_ledger_record" };
  return { reopened: false, reason: "stale" };
}

function buildReopenedOutcome(
  input: Parameters<typeof reopenConfirmedSend>[0],
  receipt: SubmissionOutcomeRecord,
  destination: SubmissionOutcomeRecord["evidence"][number]["destination"],
) {
  const floorMs = [
    (input.now?.() ?? new Date()).getTime(),
    Date.parse(receipt.attemptedAt),
    receipt.verifiedAt ? Date.parse(receipt.verifiedAt) : Number.NaN,
    ...receipt.evidence.map((entry) => Date.parse(entry.observedAt)),
  ].reduce(
    (max, candidate) =>
      Number.isFinite(candidate) && candidate > max ? candidate : max,
    0,
  );
  const at = new Date(floorMs).toISOString();
  const note = input.note?.trim().replace(/\s+/gu, " ").slice(0, 500) ?? "";
  const outcome: SubmissionOutcomeRecord = SubmissionOutcomeRecordSchema.parse({
    ...receipt,
    id: `${receipt.id}_reopened_${randomUUID()}`,
    outcome: "outcome_uncertain",
    verifiedAt: null,
    evidence: [
      {
        id: `evidence_${randomUUID()}`,
        kind: "operator_confirmation",
        observedAt: at,
        destination,
        artifactRefId: null,
        summary: note
          ? `The person reopened this send for checking: ${note}`
          : "The person reopened this send for checking.",
      },
    ],
    retry: { eligible: false, blockReason: "outcome_uncertain" },
    browserAction: {
      ...receipt.browserAction,
      reason: REOPENED_FOR_CHECK_REASON,
    },
  });
  return { at, outcome };
}
