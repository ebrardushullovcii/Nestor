import {
  SubmissionExecutionGrantSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  type SubmissionIdempotencyRecord,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationAuthorityRepository } from "../application-authority-repository-types";
import type { SendGuardStateStore } from "./send-guard-scope";
import { replaceById } from "./lineage";

/** Closes sends a crash or restart left open. */
export function createAttemptRecoveryMethods(
  store: SendGuardStateStore,
): Pick<ApplicationAuthorityRepository, "recoverArmedSubmissionAttempts"> {
  return {
    async recoverArmedSubmissionAttempts(input) {
      await Promise.resolve();
      return structuredClone(
        store.mutate(
          (state) => {
            const armed = state.submissionIdempotencyRecords.filter(
              (value) =>
                value.status === "armed" &&
                (!input.idempotencyKey ||
                  value.idempotencyKey === input.idempotencyKey),
            );
            const recovered: SubmissionOutcomeRecord[] = [];
            const prepared: Array<{
              outcome: SubmissionOutcomeRecord;
              resolved: SubmissionIdempotencyRecord;
            }> = [];

            // Build every recovery mutation first. A malformed timestamp must
            // fail before any earlier armed attempt is converted, preserving the
            // transaction's all-or-nothing promise in the in-memory
            // implementation as well.
            for (const current of armed) {
              const outcome = SubmissionOutcomeRecordSchema.parse({
                id: `recovery_outcome_${current.id}_${current.revision}`,
                preflightId: current.preflightId,
                idempotencyKey: current.idempotencyKey,
                authorityEnvelopeId: current.authorityEnvelopeId,
                authorityRevision: current.authorityRevision,
                runId: current.runId,
                jobId: current.jobId,
                resultId: current.resultId,
                applicationRecordId: current.applicationRecordId,
                outcome: "outcome_uncertain",
                attemptedAt: current.armedAt ?? input.now,
                verifiedAt: null,
                evidence: [],
                retry: { eligible: false, blockReason: "outcome_uncertain" },
              });
              const resolved = SubmissionIdempotencyRecordSchema.parse({
                ...current,
                status: "outcome_uncertain",
                revision: current.revision + 1,
                updatedAt: input.now,
                outcomeId: outcome.id,
                outcome: "outcome_uncertain",
              });
              prepared.push({ outcome, resolved });
            }

            const revokedGrants = state.submissionExecutionGrants.map(
              (grant) => {
                const belongsToArmedAttempt = armed.some(
                  (current) => current.idempotencyKey === grant.idempotencyKey,
                );
                if (!belongsToArmedAttempt || grant.status !== "active") {
                  return grant;
                }
                return SubmissionExecutionGrantSchema.parse({
                  ...grant,
                  status: "revoked",
                  revokedAt: input.now,
                });
              },
            );

            // Outcome records and idempotency resolve together. Applications
            // project the durable receipt into their indexed store separately.
            for (const entry of prepared) {
              state.submissionOutcomeRecords.push(entry.outcome);
              replaceById(state.submissionIdempotencyRecords, entry.resolved);
              recovered.push(entry.outcome);
            }
            state.submissionExecutionGrants = revokedGrants;
            return recovered;
          },
          {
            collections: {
              submissionIdempotencyRecords: {
                ...(input.idempotencyKey
                  ? { idempotencyKeys: [input.idempotencyKey] }
                  : {}),
                status: "armed",
              },
              submissionExecutionGrants: {
                ...(input.idempotencyKey
                  ? { idempotencyKeys: [input.idempotencyKey] }
                  : {}),
                status: "active",
              },
            },
          },
        ),
      );
    },
  };
}
