import {
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  SubmissionOutcomeResolutionInputSchema,
  IsoDateTimeSchema,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type {
  ApplicationAuthorityRepository,
  KeylessOutcomeRevisionResult,
  SendGuardState,
  SubmissionOutcomeResolutionResult,
} from "../application-authority-repository-types";
import { selectEffectiveSendOutcomes } from "../job-store/sends/ledger/send-outcome-selection";
import type { SendGuardStateStore } from "./send-guard-scope";
import { sameValue, replaceById, matchesOutcomeLineage } from "./lineage";

interface OutcomeRevisionHooks {
  projectRevisedOutcome:
    | ((
        state: SendGuardState,
        previousOutcome: SubmissionOutcomeRecord,
        outcome: SubmissionOutcomeRecord,
        updatedAt: string,
      ) => void)
    | undefined;
  hasRowOnlyOutcome:
    | ((previousOutcome: SubmissionOutcomeRecord) => boolean)
    | undefined;
}

/** Changing a recorded outcome once more is known. */
export function createOutcomeRevisionMethods(
  store: SendGuardStateStore,
  { projectRevisedOutcome, hasRowOnlyOutcome }: OutcomeRevisionHooks,
): Pick<
  ApplicationAuthorityRepository,
  "resolveSubmissionOutcome" | "reviseKeylessSubmissionOutcome"
> {
  return {
    async resolveSubmissionOutcome(input) {
      await Promise.resolve();
      const resolution = SubmissionOutcomeResolutionInputSchema.parse(
        structuredClone(input),
      );
      return structuredClone(
        store.mutate((state): SubmissionOutcomeResolutionResult => {
          const idempotency =
            state.submissionIdempotencyRecords.find(
              (value) =>
                value.idempotencyKey === resolution.outcome.idempotencyKey,
            ) ?? null;
          if (idempotency === null) {
            return {
              status: "missing",
              previousOutcome: null,
              outcome: null,
              idempotency: null,
            };
          }

          const previousOutcome =
            state.submissionOutcomeRecords.find(
              (value) => value.id === resolution.expectedOutcomeId,
            ) ?? null;
          const alreadyResolved =
            state.submissionOutcomeRecords.find(
              (value) => value.id === resolution.outcome.id,
            ) ?? null;
          if (
            previousOutcome !== null &&
            alreadyResolved !== null &&
            sameValue(alreadyResolved, resolution.outcome) &&
            idempotency.outcomeId === alreadyResolved.id &&
            (idempotency.status === "resolved" ||
              idempotency.status === "outcome_uncertain")
          ) {
            return {
              status: "duplicate",
              previousOutcome,
              outcome: alreadyResolved,
              idempotency,
            };
          }

          if (
            previousOutcome === null ||
            idempotency.outcomeId !== previousOutcome.id ||
            idempotency.revision !== resolution.expectedIdempotencyRevision ||
            alreadyResolved !== null
          ) {
            return {
              status:
                idempotency.revision !== resolution.expectedIdempotencyRevision
                  ? "stale"
                  : "blocked",
              previousOutcome,
              outcome: alreadyResolved,
              idempotency,
            };
          }

          const lineageMatches =
            previousOutcome.preflightId === resolution.outcome.preflightId &&
            previousOutcome.idempotencyKey ===
              resolution.outcome.idempotencyKey &&
            previousOutcome.authorityEnvelopeId ===
              resolution.outcome.authorityEnvelopeId &&
            previousOutcome.authorityRevision ===
              resolution.outcome.authorityRevision &&
            previousOutcome.runId === resolution.outcome.runId &&
            previousOutcome.jobId === resolution.outcome.jobId &&
            previousOutcome.resultId === resolution.outcome.resultId &&
            previousOutcome.applicationRecordId ===
              resolution.outcome.applicationRecordId &&
            matchesOutcomeLineage(idempotency, resolution.outcome);
          if (!lineageMatches) {
            return {
              status: "blocked",
              previousOutcome,
              outcome: null,
              idempotency,
            };
          }

          const resolvedIdempotency = SubmissionIdempotencyRecordSchema.parse({
            ...idempotency,
            status:
              resolution.outcome.outcome === "outcome_uncertain"
                ? "outcome_uncertain"
                : "resolved",
            revision: idempotency.revision + 1,
            updatedAt:
              resolution.revisedAt ??
              resolution.outcome.verifiedAt ??
              new Date().toISOString(),
            outcomeId: resolution.outcome.id,
            outcome: resolution.outcome.outcome,
          });
          state.submissionOutcomeRecords.push(resolution.outcome);
          replaceById(state.submissionIdempotencyRecords, resolvedIdempotency);
          projectRevisedOutcome?.(
            state,
            previousOutcome,
            resolution.outcome,
            resolvedIdempotency.updatedAt,
          );
          return {
            status: "recorded",
            previousOutcome,
            outcome: resolution.outcome,
            idempotency: resolvedIdempotency,
          };
        }),
      );
    },
    async reviseKeylessSubmissionOutcome(input) {
      await Promise.resolve();
      const previousOutcome = SubmissionOutcomeRecordSchema.parse(
        structuredClone(input.previousOutcome),
      );
      const outcome = SubmissionOutcomeRecordSchema.parse(
        structuredClone(input.outcome),
      );
      const revisedAt =
        input.revisedAt !== undefined
          ? IsoDateTimeSchema.parse(input.revisedAt)
          : (outcome.verifiedAt ??
            outcome.evidence[0]?.observedAt ??
            new Date().toISOString());
      return structuredClone(
        store.mutate((state): KeylessOutcomeRevisionResult => {
          if (outcome.id === previousOutcome.id) {
            return {
              status: "blocked",
              previousOutcome,
              outcome: null,
            };
          }
          const existingKey =
            state.submissionIdempotencyRecords.find(
              (value) =>
                value.idempotencyKey === previousOutcome.idempotencyKey ||
                value.preflightId === previousOutcome.preflightId,
            ) ?? null;
          if (existingKey !== null) {
            return {
              status: "has_ledger_key",
              previousOutcome,
              outcome: null,
            };
          }
          const lineageMatches =
            previousOutcome.preflightId === outcome.preflightId &&
            previousOutcome.idempotencyKey === outcome.idempotencyKey &&
            previousOutcome.authorityEnvelopeId ===
              outcome.authorityEnvelopeId &&
            previousOutcome.authorityRevision === outcome.authorityRevision &&
            previousOutcome.runId === outcome.runId &&
            previousOutcome.jobId === outcome.jobId &&
            previousOutcome.resultId === outcome.resultId &&
            previousOutcome.applicationRecordId === outcome.applicationRecordId;
          if (!lineageMatches) {
            return {
              status: "blocked",
              previousOutcome,
              outcome: null,
            };
          }

          const sameCallRecords = state.submissionOutcomeRecords.filter(
            (record) =>
              record.jobId === previousOutcome.jobId &&
              record.idempotencyKey === previousOutcome.idempotencyKey,
          );
          const effective =
            sameCallRecords.length > 0
              ? (selectEffectiveSendOutcomes(
                  sameCallRecords.map((record, index) => ({
                    id: record.id,
                    jobId: record.jobId,
                    outcome: record.outcome,
                    idempotencyKey: record.idempotencyKey,
                    preflightId: record.preflightId,
                    attemptedAt: record.attemptedAt,
                    verifiedAt: record.verifiedAt,
                    evidence: record.evidence,
                    rowOrder: index,
                    item: record,
                  })),
                  [],
                )[0] ?? null)
              : null;

          const alreadyResolved =
            state.submissionOutcomeRecords.find(
              (value) => value.id === outcome.id,
            ) ?? null;
          if (alreadyResolved !== null) {
            if (
              sameValue(alreadyResolved, outcome) &&
              effective?.id === alreadyResolved.id
            ) {
              return {
                status: "duplicate",
                previousOutcome,
                outcome: alreadyResolved,
              };
            }
            return {
              status: "blocked",
              previousOutcome: effective ?? previousOutcome,
              outcome: alreadyResolved,
            };
          }

          if (sameCallRecords.length === 0) {
            if (hasRowOnlyOutcome && !hasRowOnlyOutcome(previousOutcome)) {
              return {
                status: "missing",
                previousOutcome: null,
                outcome: null,
              };
            }
            // Persist the exact recorded prior proof before appending the revision.
            state.submissionOutcomeRecords.push(previousOutcome);
          } else if (effective?.id !== previousOutcome.id) {
            return {
              status: "stale",
              previousOutcome: effective,
              outcome: null,
            };
          }

          state.submissionOutcomeRecords.push(outcome);
          projectRevisedOutcome?.(state, previousOutcome, outcome, revisedAt);
          return {
            status: "recorded",
            previousOutcome,
            outcome,
          };
        }),
      );
    },
  };
}
