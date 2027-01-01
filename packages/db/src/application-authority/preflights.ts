import {
  SubmissionIdempotencyRecordSchema,
  SubmissionPreflightRecordSchema,
} from "@nestor/contracts";
import type { ApplicationAuthorityRepository } from "../application-authority-repository-types";
import type { SendGuardStateStore } from "./send-guard-scope";
import { sameValue, sortById } from "./lineage";

/** The checks made before a send. */
export function createPreflightMethods(
  store: SendGuardStateStore,
): Pick<
  ApplicationAuthorityRepository,
  | "listSubmissionPreflightRecords"
  | "getSubmissionPreflightRecord"
  | "commitSubmissionPreflight"
> {
  return {
    async listSubmissionPreflightRecords(options) {
      await Promise.resolve();
      return structuredClone(
        sortById(
          store
            .read(options)
            .submissionPreflights.filter(
              (value) =>
                (options?.id === undefined || value.id === options.id) &&
                (options?.idempotencyKey === undefined ||
                  value.idempotencyKey === options.idempotencyKey) &&
                (options?.runId === undefined ||
                  value.runId === options.runId) &&
                (options?.jobId === undefined ||
                  value.jobId === options.jobId) &&
                (options?.resultId === undefined ||
                  value.resultId === options.resultId) &&
                (options?.applicationRecordId === undefined ||
                  value.applicationRecordId === options.applicationRecordId),
            ),
        ),
      );
    },
    async getSubmissionPreflightRecord(id) {
      await Promise.resolve();
      return structuredClone(
        store
          .read({ id })
          .submissionPreflights.find((value) => value.id === id) ?? null,
      );
    },
    async commitSubmissionPreflight(input) {
      await Promise.resolve();
      const preflight = SubmissionPreflightRecordSchema.parse(
        structuredClone(input),
      );
      return structuredClone(
        store.mutate(
          (state) => {
            const current =
              state.submissionPreflights.find(
                (value) =>
                  value.id === preflight.id ||
                  value.idempotencyKey === preflight.idempotencyKey,
              ) ?? null;
            const currentIdempotency =
              state.submissionIdempotencyRecords.find(
                (value) =>
                  value.idempotencyKey === preflight.idempotencyKey ||
                  value.preflightId === preflight.id,
              ) ?? null;
            if (current || currentIdempotency) {
              if (
                current &&
                currentIdempotency &&
                sameValue(current, preflight)
              ) {
                return {
                  status: "duplicate" as const,
                  preflight: current,
                  idempotency: currentIdempotency,
                };
              }
              return { status: "conflict" as const, current };
            }
            const idempotency = SubmissionIdempotencyRecordSchema.parse({
              id: `submission_idempotency_${preflight.id}`,
              idempotencyKey: preflight.idempotencyKey,
              preflightId: preflight.id,
              authorityEnvelopeId: preflight.authorityEnvelopeId,
              authorityRevision: preflight.authorityRevision,
              runId: preflight.runId,
              jobId: preflight.jobId,
              resultId: preflight.resultId,
              applicationRecordId: preflight.applicationRecordId,
              status: "available",
              revision: 1,
              createdAt: preflight.createdAt,
              updatedAt: preflight.createdAt,
              armedAt: null,
              outcomeId: null,
              outcome: null,
              revokedAt: null,
            });
            state.submissionPreflights.push(preflight);
            state.submissionIdempotencyRecords.push(idempotency);
            return { status: "created" as const, preflight, idempotency };
          },
          {
            collections: {
              submissionPreflights: {
                ids: [preflight.id],
                idempotencyKeys: [preflight.idempotencyKey],
              },
              submissionIdempotencyRecords: {
                ids: [`submission_idempotency_${preflight.id}`],
                idempotencyKeys: [preflight.idempotencyKey],
                preflightIds: [preflight.id],
              },
            },
          },
        ),
      );
    },
  };
}
