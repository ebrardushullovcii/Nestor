import type { Collection } from "./send-guard-tables";
import type { SendGuardReadScope } from "../../../application-authority/send-guard-scope";
export function buildWhereClause(
  key: Collection,
  columns: readonly string[],
  scope?: SendGuardReadScope,
): { where: string; params: string[]; exactIds?: readonly string[] } | null {
  if (!scope) return null;
  const collectionScope = scope.collections?.[key];
  if (collectionScope) {
    const keyClauses: string[] = [];
    const params: string[] = [];
    if (collectionScope.ids?.length) {
      for (const id of collectionScope.ids) {
        keyClauses.push("id = ?");
        params.push(id);
      }
    }
    if (collectionScope.idempotencyKeys?.length) {
      if (columns.includes("idempotency_key")) {
        for (const value of collectionScope.idempotencyKeys) {
          keyClauses.push("idempotency_key = ?");
          params.push(value);
        }
      } else if (key === "submissionOutcomeRecords") {
        for (const value of collectionScope.idempotencyKeys) {
          keyClauses.push(
            "(json_valid(value) AND CASE WHEN json_valid(value) THEN json_extract(value, '$.idempotencyKey') END = ?)",
          );
          params.push(value);
        }
      } else {
        return null;
      }
    }
    if (collectionScope.preflightIds?.length) {
      if (columns.includes("preflight_id")) {
        for (const value of collectionScope.preflightIds) {
          keyClauses.push("preflight_id = ?");
          params.push(value);
        }
      } else {
        return null;
      }
    }
    if (collectionScope.jobIds?.length) {
      if (key === "submissionOutcomeRecords") {
        for (const value of collectionScope.jobIds) {
          keyClauses.push("job_id = ?");
          params.push(value);
        }
      } else {
        return null;
      }
    }
    const conditions: string[] = [];
    if (keyClauses.length > 0) {
      conditions.push(
        keyClauses.length === 1
          ? keyClauses[0]!
          : `(${keyClauses.join(" OR ")})`,
      );
    }
    if (collectionScope.status !== undefined) {
      if (key === "applicationAuthorityEnvelopes") {
        if (collectionScope.status === "active") {
          conditions.push("status = 'active'");
        } else {
          conditions.push("status = ?");
          params.push(collectionScope.status);
        }
      } else if (
        key === "submissionExecutionGrants" &&
        collectionScope.status === "active"
      ) {
        conditions.push(
          "json_valid(value) AND json_extract(value, '$.status') = 'active'",
        );
      } else if (
        key === "submissionIdempotencyRecords" &&
        collectionScope.status === "armed"
      ) {
        conditions.push(
          "json_valid(value) AND json_extract(value, '$.status') = 'armed'",
        );
      } else if (conditions.length === 0) {
        return null;
      }
    }
    if (conditions.length === 0) return null;
    return {
      where: conditions.join(" AND "),
      params,
      ...(collectionScope.ids?.length && collectionScope.status === undefined
        ? { exactIds: collectionScope.ids }
        : {}),
    };
  }

  if (scope.id !== undefined) {
    return {
      where: "id = ?",
      params: [scope.id],
      exactIds: [scope.id],
    };
  }
  if (scope.idempotencyKey !== undefined) {
    if (columns.includes("idempotency_key")) {
      return {
        where: "idempotency_key = ?",
        params: [scope.idempotencyKey],
      };
    }
    if (key === "submissionOutcomeRecords") {
      return {
        where:
          "json_valid(value) AND CASE WHEN json_valid(value) THEN json_extract(value, '$.idempotencyKey') END = ?",
        params: [scope.idempotencyKey],
      };
    }
  }
  if (scope.preflightId !== undefined && columns.includes("preflight_id")) {
    return { where: "preflight_id = ?", params: [scope.preflightId] };
  }
  if (scope.jobId !== undefined && key === "submissionOutcomeRecords") {
    return { where: "job_id = ?", params: [scope.jobId] };
  }
  if (scope.status !== undefined) {
    if (key === "applicationAuthorityEnvelopes") {
      return scope.status === "active"
        ? { where: "status = 'active'", params: [] }
        : { where: "status = ?", params: [scope.status] };
    }
    if (key === "submissionExecutionGrants" && scope.status === "active") {
      return {
        where:
          "json_valid(value) AND json_extract(value, '$.status') = 'active'",
        params: [],
      };
    }
    if (key === "submissionIdempotencyRecords" && scope.status === "armed") {
      return {
        where:
          "json_valid(value) AND json_extract(value, '$.status') = 'armed'",
        params: [],
      };
    }
  }
  return null;
}
