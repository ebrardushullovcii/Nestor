import {
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
} from "@nestor/contracts";
import type { ApplicationAuthorityRepository } from "../application-authority-repository-types";
import type { SendGuardStateStore } from "./send-guard-scope";
import {
  sameValue,
  replaceById,
  matchesOutcomeLineage,
  sortById,
  appendOrder,
} from "./lineage";

/** What happened to each send. */
export function createOutcomeMethods(
  store: SendGuardStateStore,
): Pick<
  ApplicationAuthorityRepository,
  | "listSubmissionOutcomeRecords"
  | "getSubmissionOutcomeRecord"
  | "commitSubmissionOutcome"
> {
  return {
    async listSubmissionOutcomeRecords(options) {
      await Promise.resolve();
      const records = structuredClone(
        store
          .read(options)
          .submissionOutcomeRecords.filter(
            (value) =>
              (options?.id === undefined || value.id === options.id) &&
              (options?.preflightId === undefined ||
                value.preflightId === options.preflightId) &&
              (options?.idempotencyKey === undefined ||
                value.idempotencyKey === options.idempotencyKey) &&
              (options?.runId === undefined || value.runId === options.runId) &&
              (options?.jobId === undefined || value.jobId === options.jobId) &&
              (options?.resultId === undefined ||
                value.resultId === options.resultId) &&
              (options?.applicationRecordId === undefined ||
                value.applicationRecordId === options.applicationRecordId),
          ),
      );
      records.forEach((record, index) => appendOrder.set(record, index));
      return sortById(records);
    },
    async getSubmissionOutcomeRecord(id) {
      await Promise.resolve();
      return structuredClone(
        store
          .read({ id })
          .submissionOutcomeRecords.find((value) => value.id === id) ?? null,
      );
    },
    async commitSubmissionOutcome(input) {
      await Promise.resolve();
      const outcome = SubmissionOutcomeRecordSchema.parse(
        structuredClone(input.outcome),
      );
      return structuredClone(
        store.mutate(
          (state) => {
            const existing =
              state.submissionOutcomeRecords.find(
                (value) =>
                  value.id === outcome.id ||
                  value.idempotencyKey === outcome.idempotencyKey,
              ) ?? null;
            const idempotency =
              state.submissionIdempotencyRecords.find(
                (value) => value.idempotencyKey === outcome.idempotencyKey,
              ) ?? null;
            if (!idempotency) {
              return {
                status: "missing" as const,
                idempotency: null,
                outcome: null,
              };
            }

            if (existing) {
              if (!sameValue(existing, outcome)) {
                return {
                  status: "blocked" as const,
                  outcome: existing,
                  idempotency,
                };
              }
              return {
                status: "duplicate" as const,
                outcome: existing,
                idempotency,
              };
            }
            if (
              !matchesOutcomeLineage(idempotency, outcome) ||
              idempotency.status !== "armed"
            ) {
              return { status: "blocked" as const, outcome: null, idempotency };
            }
            if (
              input.expectedIdempotencyRevision !== undefined &&
              idempotency.revision !== input.expectedIdempotencyRevision
            ) {
              return { status: "stale" as const, outcome: null, idempotency };
            }
            const resolved = SubmissionIdempotencyRecordSchema.parse({
              ...idempotency,
              status:
                outcome.outcome === "outcome_uncertain"
                  ? "outcome_uncertain"
                  : "resolved",
              revision: idempotency.revision + 1,
              updatedAt: outcome.verifiedAt ?? outcome.attemptedAt,
              outcomeId: outcome.id,
              outcome: outcome.outcome,
            });
            state.submissionOutcomeRecords.push(outcome);
            replaceById(state.submissionIdempotencyRecords, resolved);
            return {
              status: "recorded" as const,
              outcome,
              idempotency: resolved,
            };
          },
          {
            collections: {
              submissionOutcomeRecords: {
                ids: [outcome.id],
                idempotencyKeys: [outcome.idempotencyKey],
              },
              submissionIdempotencyRecords: {
                idempotencyKeys: [outcome.idempotencyKey],
              },
            },
          },
        ),
      );
    },
  };
}
