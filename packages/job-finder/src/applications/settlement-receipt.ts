import { randomUUID } from "node:crypto";
import {
  SubmissionOutcomeRecordSchema,
  type SubmissionEvidenceDestination,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";

export interface SettlementReceiptDetails {
  resolution: "submitted" | "not_submitted";
  evidenceKind: "operator_confirmation" | "employer_site_state";
  summary: string;
  browserActionReason?: "model_observed_outcome";
}

export function buildSettlementReceipt(
  input: SettlementReceiptDetails,
  entry: SubmissionOutcomeRecord,
  primary: SubmissionOutcomeRecord | null,
  {
    at,
    entryDestination,
    siblingSummary,
  }: {
    at: string;
    entryDestination: SubmissionEvidenceDestination;
    siblingSummary: string;
  },
) {
  const entryFloorMs = [
    Date.parse(at),
    Date.parse(entry.attemptedAt),
    entry.verifiedAt ? Date.parse(entry.verifiedAt) : Number.NaN,
    ...entry.evidence.map((item) => Date.parse(item.observedAt)),
  ].reduce(
    (max, candidate) =>
      Number.isFinite(candidate) && candidate > max ? candidate : max,
    0,
  );
  const entryAt = new Date(entryFloorMs).toISOString();

  const entryOutcome: "submitted" | "not_submitted" =
    primary && entry.id === primary.id ? "submitted" : "not_submitted";
  const baseOutcomeId = entry.id.replace(/(?:_model_[0-9a-f-]+)+$/iu, "");
  const nextId =
    input.evidenceKind === "operator_confirmation"
      ? `outcome_${randomUUID()}`
      : `${baseOutcomeId || entry.id}_model_${randomUUID()}`;
  const receipt = SubmissionOutcomeRecordSchema.parse({
    ...entry,
    id: nextId,
    outcome: entryOutcome,
    verifiedAt: entryAt,
    evidence: [
      {
        id: `${input.evidenceKind === "operator_confirmation" ? "evidence" : "model"}_${randomUUID()}`,
        kind: input.evidenceKind,
        observedAt: entryAt,
        destination: entryDestination,
        artifactRefId: null,
        summary:
          entryOutcome === "submitted" || input.resolution === "not_submitted"
            ? input.summary
            : siblingSummary,
      },
    ],
    retry: {
      eligible: false,
      blockReason:
        entryOutcome === "submitted"
          ? "submission_confirmed"
          : "policy_decision",
    },
    ...(input.browserActionReason
      ? {
          browserAction: {
            ...entry.browserAction,
            reason: input.browserActionReason,
          },
        }
      : {}),
  });
  return { entryAt, receipt };
}
