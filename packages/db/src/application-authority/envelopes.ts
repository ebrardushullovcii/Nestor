import {
  ApplicationAuthorityEnvelopeSchema,
  SubmissionExecutionGrantSchema,
  SubmissionIdempotencyRecordSchema,
  IsoDateTimeSchema,
  NonEmptyStringSchema,
  type ApplicationAuthorityEnvelope,
} from "@nestor/contracts";
import type {
  ApplicationAuthorityRepository,
  SendGuardState,
} from "../application-authority-repository-types";
import type { SendGuardStateStore } from "./send-guard-scope";
import {
  replaceById,
  hasAuthoritySubmissionLifecycle,
  sortById,
} from "./lineage";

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

/** What the person allowed to be sent, and taking it back. */
export function createEnvelopeMethods(
  store: SendGuardStateStore,
): Pick<
  ApplicationAuthorityRepository,
  | "listApplicationAuthorityEnvelopes"
  | "getApplicationAuthorityEnvelope"
  | "commitApplicationAuthorityEnvelope"
  | "replaceApplicationAuthorityEnvelope"
  | "revokeApplicationAuthorityEnvelope"
> {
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
  };
}
