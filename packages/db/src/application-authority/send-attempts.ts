import {
  SubmissionArmedMarkerSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionPreflightRecordSchema,
  type SubmissionArmedMarker,
  type SubmissionExecutionGrant,
  type SubmissionIdempotencyRecord,
} from "@nestor/contracts";
import type {
  ApplicationAuthorityRepository,
  SubmissionAttemptArmBlockReason,
  SubmissionAttemptArmResult,
} from "../application-authority-repository-types";
import type { SendGuardStateStore } from "./send-guard-scope";
import {
  replaceById,
  matchesExactPreflight,
  matchesMarkerLineage,
  matchesIdempotencyLineage,
  sortById,
} from "./lineage";

function armFailure(
  status: "blocked" | "stale" | "missing",
  reason: SubmissionAttemptArmBlockReason,
  idempotency: SubmissionIdempotencyRecord | null,
  marker: SubmissionArmedMarker | null = null,
  executionGrant: SubmissionExecutionGrant | null = null,
): SubmissionAttemptArmResult {
  return {
    status,
    reason,
    idempotency,
    marker,
    executionGrant,
  };
}

/** The keys and marks that stop the same send going out twice. */
export function createSendAttemptMethods(
  store: SendGuardStateStore,
): Pick<
  ApplicationAuthorityRepository,
  | "listSubmissionIdempotencyRecords"
  | "getSubmissionIdempotencyRecord"
  | "authorizeAndArmSubmissionAttempt"
  | "listSubmissionArmedMarkers"
> {
  return {
    async listSubmissionIdempotencyRecords(options) {
      await Promise.resolve();
      return structuredClone(
        sortById(
          store
            .read(options)
            .submissionIdempotencyRecords.filter(
              (value) =>
                (options?.id === undefined || value.id === options.id) &&
                (options?.idempotencyKey === undefined ||
                  value.idempotencyKey === options.idempotencyKey) &&
                (options?.preflightId === undefined ||
                  value.preflightId === options.preflightId) &&
                (options?.status === undefined ||
                  value.status === options.status),
            ),
        ),
      );
    },
    async getSubmissionIdempotencyRecord(idempotencyKey) {
      await Promise.resolve();
      return structuredClone(
        store
          .read({ idempotencyKey })
          .submissionIdempotencyRecords.find(
            (value) => value.idempotencyKey === idempotencyKey,
          ) ?? null,
      );
    },
    async authorizeAndArmSubmissionAttempt(input) {
      await Promise.resolve();
      const preflight = SubmissionPreflightRecordSchema.parse(
        structuredClone(input.preflight),
      );
      const marker = SubmissionArmedMarkerSchema.parse(
        structuredClone(input.marker),
      );
      if (
        !Number.isInteger(input.expectedIdempotencyRevision) ||
        input.expectedIdempotencyRevision < 1 ||
        !Number.isFinite(Date.parse(input.now))
      ) {
        return armFailure("blocked", "invalid_input", null);
      }

      return structuredClone(
        store.mutate(
          (state): SubmissionAttemptArmResult => {
            const persistedPreflightById =
              state.submissionPreflights.find(
                (value) => value.id === preflight.id,
              ) ?? null;
            const persistedPreflightByKey =
              state.submissionPreflights.find(
                (value) => value.idempotencyKey === preflight.idempotencyKey,
              ) ?? null;
            if (!persistedPreflightById || !persistedPreflightByKey) {
              return armFailure("missing", "preflight_missing", null);
            }
            if (
              persistedPreflightById.id !== persistedPreflightByKey.id ||
              !matchesExactPreflight(preflight, persistedPreflightById)
            ) {
              return armFailure("blocked", "preflight_mismatch", null);
            }

            const idempotency =
              state.submissionIdempotencyRecords.find(
                (value) => value.idempotencyKey === preflight.idempotencyKey,
              ) ?? null;
            if (!idempotency) {
              return armFailure("missing", "idempotency_missing", null);
            }
            if (!matchesIdempotencyLineage(idempotency, preflight)) {
              return armFailure(
                "blocked",
                "idempotency_lineage_mismatch",
                idempotency,
              );
            }

            const existingMarker =
              state.submissionArmedMarkers.find(
                (value) =>
                  value.idempotencyKey === preflight.idempotencyKey ||
                  value.preflightId === preflight.id,
              ) ?? null;

            if (idempotency.status === "armed") {
              if (!existingMarker) {
                return armFailure(
                  "blocked",
                  "armed_marker_missing",
                  idempotency,
                );
              }
              if (
                !matchesMarkerLineage(existingMarker, preflight) ||
                existingMarker.armedAt !== idempotency.armedAt
              ) {
                return armFailure(
                  "blocked",
                  "armed_marker_mismatch",
                  idempotency,
                  existingMarker,
                );
              }

              return {
                status: "duplicate",
                idempotency,
                marker: existingMarker,
                executionGrant: null,
              };
            }

            if (existingMarker) {
              return armFailure(
                "blocked",
                "marker_conflict",
                idempotency,
                existingMarker,
              );
            }
            if (idempotency.status !== "available") {
              return armFailure(
                "blocked",
                "idempotency_not_available",
                idempotency,
              );
            }
            if (idempotency.revision !== input.expectedIdempotencyRevision) {
              return armFailure(
                "stale",
                "idempotency_revision_mismatch",
                idempotency,
              );
            }
            if (
              !matchesMarkerLineage(marker, preflight) ||
              marker.idempotencyKey !== idempotency.idempotencyKey
            ) {
              return armFailure("blocked", "marker_mismatch", idempotency);
            }
            if (
              state.submissionArmedMarkers.some(
                (value) => value.id === marker.id,
              )
            ) {
              return armFailure("blocked", "marker_conflict", idempotency);
            }

            const armedIdempotency = SubmissionIdempotencyRecordSchema.parse({
              ...idempotency,
              status: "armed",
              revision: idempotency.revision + 1,
              updatedAt: marker.armedAt,
              armedAt: marker.armedAt,
            });
            replaceById(state.submissionIdempotencyRecords, armedIdempotency);
            state.submissionArmedMarkers.push(marker);
            return {
              status: "armed",
              idempotency: armedIdempotency,
              marker,
              executionGrant: null,
            };
          },
          {
            collections: {
              submissionPreflights: {
                ids: [preflight.id],
                idempotencyKeys: [preflight.idempotencyKey],
              },
              submissionIdempotencyRecords: {
                idempotencyKeys: [preflight.idempotencyKey],
              },
              submissionArmedMarkers: {
                ids: [marker.id],
                idempotencyKeys: [preflight.idempotencyKey],
                preflightIds: [preflight.id],
              },
            },
          },
        ),
      );
    },
    async listSubmissionArmedMarkers(options) {
      await Promise.resolve();
      return structuredClone(
        sortById(
          store
            .read(options)
            .submissionArmedMarkers.filter(
              (value) =>
                (options?.id === undefined || value.id === options.id) &&
                (options?.idempotencyKey === undefined ||
                  value.idempotencyKey === options.idempotencyKey) &&
                (options?.preflightId === undefined ||
                  value.preflightId === options.preflightId),
            ),
        ),
      );
    },
  };
}
