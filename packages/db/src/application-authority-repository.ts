import {
  ApplicationAuthorityEnvelopeSchema,
  SubmissionArmedMarkerSchema,
  SubmissionExecutionGrantSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  SubmissionOutcomeResolutionInputSchema,
  SubmissionPreflightRecordSchema,
  IsoDateTimeSchema,
  NonEmptyStringSchema,
  type ApplicationAuthorityEnvelope,
  type SubmissionArmedMarker,
  type SubmissionExecutionGrant,
  type SubmissionIdempotencyRecord,
  type SubmissionOutcomeRecord,
  type SubmissionPreflightRecord,
} from "@nestor/contracts";

import type {
  ApplicationAuthorityRepository,
  KeylessOutcomeRevisionResult,
  SendGuardState,
  SubmissionAttemptArmBlockReason,
  SubmissionAttemptArmResult,
  SubmissionOutcomeResolutionResult,
} from "./application-authority-repository-types";

import { selectEffectiveSendOutcomes } from "./job-store/sends/send-outcome-selection";

export interface SendGuardCollectionScope {
  ids?: readonly string[];
  idempotencyKeys?: readonly string[];
  preflightIds?: readonly string[];
  jobIds?: readonly string[];
  status?: string;
}

/** Optional indexed narrowing for reads and targeted mutations. */
export interface SendGuardReadScope {
  id?: string;
  idempotencyKey?: string;
  preflightId?: string;
  jobId?: string;
  status?: string;
  collections?: Partial<Record<keyof SendGuardState, SendGuardCollectionScope>>;
}

export interface SendGuardStateStore {
  read(scope?: SendGuardReadScope): SendGuardState;
  mutate<T>(
    operation: (state: SendGuardState) => T,
    scope?: SendGuardReadScope,
  ): T;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function replaceById<T extends { id: string }>(values: T[], next: T): void {
  const index = values.findIndex((value) => value.id === next.id);
  if (index === -1) {
    values.push(next);
  } else {
    values[index] = next;
  }
}

function matchesPreflightLineage(
  preflight: SubmissionPreflightRecord,
  value: Pick<
    SubmissionPreflightRecord,
    | "idempotencyKey"
    | "runId"
    | "jobId"
    | "resultId"
    | "applicationRecordId"
    | "authorityEnvelopeId"
    | "authorityRevision"
  >,
): boolean {
  return (
    preflight.idempotencyKey === value.idempotencyKey &&
    preflight.runId === value.runId &&
    preflight.jobId === value.jobId &&
    preflight.resultId === value.resultId &&
    preflight.applicationRecordId === value.applicationRecordId &&
    preflight.authorityEnvelopeId === value.authorityEnvelopeId &&
    preflight.authorityRevision === value.authorityRevision
  );
}

function matchesDecisionPolicyIdentity(
  expected: SubmissionPreflightRecord["decisionPolicy"],
  actual: SubmissionPreflightRecord["decisionPolicy"],
): boolean {
  if (expected === null || actual === null) {
    return expected === actual;
  }
  return (
    expected.version === actual.version &&
    expected.revision === actual.revision &&
    expected.digest === actual.digest
  );
}

function matchesExactPreflight(
  expected: SubmissionPreflightRecord,
  actual: SubmissionPreflightRecord,
): boolean {
  return (
    expected.id === actual.id &&
    expected.idempotencyKey === actual.idempotencyKey &&
    expected.runId === actual.runId &&
    expected.jobId === actual.jobId &&
    expected.resultId === actual.resultId &&
    expected.applicationRecordId === actual.applicationRecordId &&
    expected.campaignId === actual.campaignId &&
    expected.origin === actual.origin &&
    expected.authorityEnvelopeId === actual.authorityEnvelopeId &&
    expected.authorityRevision === actual.authorityRevision &&
    matchesDecisionPolicyIdentity(
      expected.decisionPolicy,
      actual.decisionPolicy,
    ) &&
    expected.resumeSha256 === actual.resumeSha256 &&
    expected.remainingRunCapacityBefore === actual.remainingRunCapacityBefore &&
    expected.createdAt === actual.createdAt &&
    expected.formObservation.id === actual.formObservation.id &&
    expected.formObservation.revision === actual.formObservation.revision &&
    expected.formObservation.digest === actual.formObservation.digest &&
    expected.answers.revision === actual.answers.revision &&
    expected.answers.digest === actual.answers.digest &&
    expected.finalControl.signature === actual.finalControl.signature &&
    expected.finalControl.ref === actual.finalControl.ref
  );
}

/**
 * Canonicalize an origin for the transactional allowlist comparison. The
 * preflight schema already requires its stored origin to be canonical, while
 * envelope origins intentionally accept the broader user-editable form. A
 * failed parse is a deny rather than an exception so malformed persisted
 * authority data cannot widen the final-action gate.
 */
function matchesMarkerLineage(
  marker: SubmissionArmedMarker,
  preflight: SubmissionPreflightRecord,
): boolean {
  return (
    marker.idempotencyKey === preflight.idempotencyKey &&
    marker.preflightId === preflight.id &&
    marker.runId === preflight.runId &&
    marker.jobId === preflight.jobId &&
    marker.resultId === preflight.resultId &&
    marker.applicationRecordId === preflight.applicationRecordId &&
    marker.authorityEnvelopeId === preflight.authorityEnvelopeId &&
    marker.authorityRevision === preflight.authorityRevision
  );
}

function matchesIdempotencyLineage(
  idempotency: SubmissionIdempotencyRecord,
  preflight: SubmissionPreflightRecord,
): boolean {
  return (
    idempotency.preflightId === preflight.id &&
    matchesPreflightLineage(preflight, idempotency)
  );
}

function hasAuthoritySubmissionLifecycle(
  state: SendGuardState,
  authorityEnvelopeId: string,
): boolean {
  return (
    state.submissionPreflights.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    ) ||
    state.submissionExecutionGrants.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    ) ||
    state.submissionIdempotencyRecords.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    ) ||
    state.submissionArmedMarkers.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    ) ||
    state.submissionOutcomeRecords.some(
      (value) => value.authorityEnvelopeId === authorityEnvelopeId,
    )
  );
}

function findActiveAuthorityConflict(
  state: SendGuardState,
  exceptId: string | null = null,
): ApplicationAuthorityEnvelope | null {
  return (
    state.applicationAuthorityEnvelopes.find(
      (value) => value.status === "active" && value.id !== exceptId,
    ) ?? null
  );
}

/**
 * Revoke only the children that are still capable of authorizing work. A
 * consumed grant, armed attempt, or terminal idempotency record remains
 * immutable history; the active/available states are the only revocable
 * capabilities and match the standalone envelope revocation semantics.
 */
function revokeAuthorityChildren(
  state: SendGuardState,
  authorityEnvelopeId: string,
  revokedAt: string,
): void {
  // Build and schema-validate every child before assigning either collection.
  // This preserves the same all-or-nothing behavior in the in-memory store as
  // the SQLite BEGIN IMMEDIATE wrapper when a timestamp or persisted record is
  // malformed.
  const nextGrants = state.submissionExecutionGrants.map((grant) =>
    grant.authorityEnvelopeId === authorityEnvelopeId &&
    grant.status === "active"
      ? SubmissionExecutionGrantSchema.parse({
          ...grant,
          status: "revoked",
          revokedAt,
        })
      : grant,
  );
  const nextIdempotencyRecords = state.submissionIdempotencyRecords.map(
    (idempotency) =>
      idempotency.authorityEnvelopeId === authorityEnvelopeId &&
      idempotency.status === "available"
        ? SubmissionIdempotencyRecordSchema.parse({
            ...idempotency,
            status: "revoked",
            revision: idempotency.revision + 1,
            updatedAt: revokedAt,
            revokedAt,
          })
        : idempotency,
  );
  state.submissionExecutionGrants = nextGrants;
  state.submissionIdempotencyRecords = nextIdempotencyRecords;
}

function parseAuthorityReplacementInput(input: {
  currentId: string;
  expectedRevision: number;
  replacement: ApplicationAuthorityEnvelope;
  revokedAt: string;
}): {
  currentId: string;
  expectedRevision: number;
  replacement: ApplicationAuthorityEnvelope;
  revokedAt: string;
} {
  const currentId = NonEmptyStringSchema.parse(input.currentId);
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) {
    throw new TypeError(
      "Application authority replacement expectedRevision must be a positive integer.",
    );
  }
  const revokedAt = IsoDateTimeSchema.parse(input.revokedAt);
  const replacement = ApplicationAuthorityEnvelopeSchema.parse(
    structuredClone(input.replacement),
  );
  if (replacement.id === currentId) {
    throw new Error(
      "Application authority replacement must use a distinct envelope id.",
    );
  }
  if (
    replacement.status !== "active" ||
    replacement.revision !== 1 ||
    replacement.revokedAt !== null
  ) {
    throw new Error(
      "Application authority replacement must be a new active envelope at revision 1.",
    );
  }
  return {
    currentId,
    expectedRevision: input.expectedRevision,
    replacement,
    revokedAt,
  };
}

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

function matchesOutcomeLineage(
  idempotency: SubmissionIdempotencyRecord,
  outcome: SubmissionOutcomeRecord,
): boolean {
  return (
    idempotency.idempotencyKey === outcome.idempotencyKey &&
    idempotency.preflightId === outcome.preflightId &&
    idempotency.runId === outcome.runId &&
    idempotency.jobId === outcome.jobId &&
    idempotency.resultId === outcome.resultId &&
    idempotency.applicationRecordId === outcome.applicationRecordId &&
    idempotency.authorityEnvelopeId === outcome.authorityEnvelopeId &&
    idempotency.authorityRevision === outcome.authorityRevision
  );
}

function sortById<T extends { id: string }>(values: readonly T[]): T[] {
  return [...values].sort((left, right) => left.id.localeCompare(right.id));
}

// History is publicly sorted by ID. Keep each listed receipt's relative
// append order for revision ties without adding fields to the strict DTO.
const appendOrder = new WeakMap<object, number>();

export function submissionOutcomeOrder(record: object): number | undefined {
  return appendOrder.get(record);
}

export function createApplicationAuthorityRepositoryMethods(
  store: SendGuardStateStore,
  projectRevisedOutcome?: (
    state: SendGuardState,
    previousOutcome: SubmissionOutcomeRecord,
    outcome: SubmissionOutcomeRecord,
    updatedAt: string,
  ) => void,
  hasRowOnlyOutcome?: (previousOutcome: SubmissionOutcomeRecord) => boolean,
): ApplicationAuthorityRepository {
  return {
    async listApplicationAuthorityEnvelopes(options) {
      await Promise.resolve();
      return structuredClone(
        sortById(
          store
            .read(options)
            .applicationAuthorityEnvelopes.filter(
              (value) =>
                (options?.id === undefined || value.id === options.id) &&
                (options?.status === undefined ||
                  value.status === options.status),
            ),
        ),
      );
    },
    async getApplicationAuthorityEnvelope(id) {
      await Promise.resolve();
      return structuredClone(
        store
          .read({ id })
          .applicationAuthorityEnvelopes.find((value) => value.id === id) ??
          null,
      );
    },
    async commitApplicationAuthorityEnvelope(input) {
      await Promise.resolve();
      const envelope = ApplicationAuthorityEnvelopeSchema.parse(
        structuredClone(input.envelope),
      );
      return structuredClone(
        store.mutate((state) => {
          const current =
            state.applicationAuthorityEnvelopes.find(
              (value) => value.id === envelope.id,
            ) ?? null;
          if (input.expectedRevision === null) {
            if (current) {
              return { status: "stale" as const, current };
            }
            // Terminal envelopes are created only by their dedicated
            // lifecycle transitions. Allowing a caller to seed a revoked or
            // expired envelope would make a non-authority write look like a
            // legitimate revocation history entry.
            if (envelope.revision !== 1 || envelope.status !== "active") {
              return { status: "stale" as const, current: null };
            }
            const activeConflict = findActiveAuthorityConflict(state);
            if (activeConflict) {
              return { status: "stale" as const, current: activeConflict };
            }
          } else {
            if (!current) {
              return { status: "missing" as const, current: null };
            }
            if (
              current.revision !== input.expectedRevision ||
              envelope.revision !== input.expectedRevision + 1
            ) {
              return { status: "stale" as const, current };
            }
            // Revisions that have already been used by a preflight or any
            // downstream lifecycle record must move through the dedicated
            // revoke/expiry path. A generic replacement cannot safely
            // propagate a status/revision change to those children.
            if (
              current.status !== "active" ||
              envelope.status !== "active" ||
              hasAuthoritySubmissionLifecycle(state, envelope.id)
            ) {
              return { status: "stale" as const, current };
            }
            const activeConflict = findActiveAuthorityConflict(
              state,
              current.id,
            );
            if (activeConflict) {
              return { status: "stale" as const, current: activeConflict };
            }
          }
          replaceById(state.applicationAuthorityEnvelopes, envelope);
          return { status: "applied" as const, envelope };
        }),
      );
    },
    async replaceApplicationAuthorityEnvelope(input) {
      await Promise.resolve();
      const parsedInput = parseAuthorityReplacementInput(input);
      return structuredClone(
        store.mutate((state) => {
          const current =
            state.applicationAuthorityEnvelopes.find(
              (value) => value.id === parsedInput.currentId,
            ) ?? null;
          if (current === null) {
            return { status: "missing" as const, current: null };
          }
          if (
            current.status !== "active" ||
            current.revision !== parsedInput.expectedRevision
          ) {
            return { status: "stale" as const, current };
          }

          const existingReplacement =
            state.applicationAuthorityEnvelopes.find(
              (value) => value.id === parsedInput.replacement.id,
            ) ?? null;
          if (existingReplacement !== null) {
            return {
              status: "conflict" as const,
              current: existingReplacement,
            };
          }

          // A duplicate active envelope indicates a pre-existing invariant
          // violation. Refuse to rotate rather than silently choosing which
          // authority should survive.
          const activeConflict = findActiveAuthorityConflict(state, current.id);
          if (activeConflict !== null) {
            return { status: "conflict" as const, current: activeConflict };
          }

          const revoked = ApplicationAuthorityEnvelopeSchema.parse({
            ...current,
            status: "revoked",
            revision: current.revision + 1,
            revokedAt: parsedInput.revokedAt,
          });
          revokeAuthorityChildren(state, current.id, parsedInput.revokedAt);
          replaceById(state.applicationAuthorityEnvelopes, revoked);
          replaceById(
            state.applicationAuthorityEnvelopes,
            parsedInput.replacement,
          );
          return {
            status: "applied" as const,
            previous: revoked,
            envelope: parsedInput.replacement,
          };
        }),
      );
    },
    async revokeApplicationAuthorityEnvelope(input) {
      await Promise.resolve();
      return structuredClone(
        store.mutate((state) => {
          const current =
            state.applicationAuthorityEnvelopes.find(
              (value) => value.id === input.id,
            ) ?? null;
          if (!current) {
            return { status: "missing" as const, current: null };
          }
          if (
            current.revision !== input.expectedRevision ||
            current.status !== "active"
          ) {
            return { status: "stale" as const, current };
          }
          const envelope = ApplicationAuthorityEnvelopeSchema.parse({
            ...current,
            status: "revoked",
            revision: current.revision + 1,
            revokedAt: input.revokedAt,
          });
          revokeAuthorityChildren(state, envelope.id, input.revokedAt);
          replaceById(state.applicationAuthorityEnvelopes, envelope);
          return { status: "applied" as const, envelope };
        }),
      );
    },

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

    async listSubmissionExecutionGrants(options) {
      await Promise.resolve();
      return structuredClone(
        sortById(
          store
            .read(options)
            .submissionExecutionGrants.filter(
              (value) =>
                (options?.id === undefined || value.id === options.id) &&
                (options?.preflightId === undefined ||
                  value.preflightId === options.preflightId) &&
                (options?.idempotencyKey === undefined ||
                  value.idempotencyKey === options.idempotencyKey) &&
                (options?.status === undefined ||
                  value.status === options.status),
            ),
        ),
      );
    },
    async getSubmissionExecutionGrant(id) {
      await Promise.resolve();
      return structuredClone(
        store
          .read({ id })
          .submissionExecutionGrants.find((value) => value.id === id) ?? null,
      );
    },
    async commitSubmissionExecutionGrant(input) {
      await Promise.resolve();
      const grant = SubmissionExecutionGrantSchema.parse(
        structuredClone(input),
      );
      return structuredClone(
        store.mutate(
          (state) => {
            const preflight = state.submissionPreflights.find(
              (value) => value.id === grant.preflightId,
            );
            if (!preflight || !matchesPreflightLineage(preflight, grant)) {
              return { status: "missing_preflight" as const };
            }
            const current =
              state.submissionExecutionGrants.find(
                (value) =>
                  value.id === grant.id ||
                  value.preflightId === grant.preflightId ||
                  value.idempotencyKey === grant.idempotencyKey,
              ) ?? null;
            if (current) {
              return sameValue(current, grant)
                ? { status: "duplicate" as const, grant: current }
                : { status: "conflict" as const, current };
            }
            state.submissionExecutionGrants.push(grant);
            return { status: "created" as const, grant };
          },
          {
            collections: {
              submissionPreflights: {
                ids: [grant.preflightId],
              },
              submissionExecutionGrants: {
                ids: [grant.id],
                preflightIds: [grant.preflightId],
                idempotencyKeys: [grant.idempotencyKey],
              },
            },
          },
        ),
      );
    },
    async revokeSubmissionExecutionGrant(input) {
      await Promise.resolve();
      return structuredClone(
        store.mutate(
          (state) => {
            const current =
              state.submissionExecutionGrants.find(
                (value) => value.id === input.id,
              ) ?? null;
            if (!current) {
              return { status: "missing" as const, grant: null };
            }
            if (current.status !== "active") {
              return { status: "stale" as const, grant: current };
            }
            const grant = SubmissionExecutionGrantSchema.parse({
              ...current,
              status: "revoked",
              revokedAt: input.revokedAt,
            });
            replaceById(state.submissionExecutionGrants, grant);
            return { status: "revoked" as const, grant };
          },
          {
            collections: {
              submissionExecutionGrants: {
                ids: [input.id],
              },
            },
          },
        ),
      );
    },
    async expireSubmissionExecutionGrants(now) {
      await Promise.resolve();
      return store.mutate(
        (state) => {
          let count = 0;
          state.submissionExecutionGrants = state.submissionExecutionGrants.map(
            (current): SubmissionExecutionGrant => {
              if (
                current.status === "active" &&
                Date.parse(current.expiresAt) <= Date.parse(now)
              ) {
                count += 1;
                return SubmissionExecutionGrantSchema.parse({
                  ...current,
                  status: "expired",
                });
              }
              return current;
            },
          );
          return count;
        },
        {
          collections: {
            submissionExecutionGrants: {
              status: "active",
            },
          },
        },
      );
    },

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
