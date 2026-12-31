import {
  SubmissionExecutionGrantSchema,
  type SubmissionExecutionGrant,
} from "@nestor/contracts";
import type { ApplicationAuthorityRepository } from "../application-authority-repository-types";
import type { SendGuardStateStore } from "./send-guard-scope";
import {
  sameValue,
  replaceById,
  matchesPreflightLineage,
  sortById,
} from "./lineage";

/** One-time permission to press send. */
export function createExecutionGrantMethods(
  store: SendGuardStateStore,
): Pick<
  ApplicationAuthorityRepository,
  | "listSubmissionExecutionGrants"
  | "getSubmissionExecutionGrant"
  | "commitSubmissionExecutionGrant"
  | "revokeSubmissionExecutionGrant"
  | "expireSubmissionExecutionGrants"
> {
  return {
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
  };
}
