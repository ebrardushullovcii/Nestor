import {
  APPLICATION_NOT_SENT_BY_PERSON,
  ApplicationAuthorityEnvelopeSchema,
  ApprovedApplicationAnswerSnapshotSchema,
  SubmissionArmedMarkerSchema,
  SubmissionExecutionGrantSchema,
  SubmissionIdempotencyRecordSchema,
  SubmissionOutcomeRecordSchema,
  SubmissionPreflightRecordSchema,
  jobStageValues,
  submissionExecutionGrantStatusValues,
  submissionIdempotencyStatusValues,
} from "@nestor/contracts";

import { createApplicationAnswerSnapshotRepositoryMethods } from "../../application-answer-snapshot-repository";
import type { ApplicationAnswerSnapshotRepository } from "../../application-answer-snapshot-repository-types";
import {
  createApplicationAuthorityRepositoryMethods,
  type SendGuardReadScope,
} from "../../application-authority-repository";
import type {
  ApplicationAuthorityRepository,
  SendGuardState,
} from "../../application-authority-repository-types";
import { finalizeConfirmedSubmissionProjection } from "./confirmed-submission-details";
import { isOwnApplicationAttemptLineage } from "../sends/application-send-review";

import { confirmedSendTimestampMs } from "../sends/sent-postings";
import type { JobStore } from "../shared/store";
import { invalidateEmployerFits } from "../fit/employer-fits";

// SQLite extracts the first occurrence of a key, JSON.parse the last.
// Removing all scope keys a second time changes the JSON only if a key
// occurred twice, including escaped names. Nested fields are untouched.
const scopePaths =
  "'$.id','$.status','$.idempotencyKey','$.preflightId','$.jobId'";
function duplicateScope(value: string) {
  return `CASE WHEN json_valid(${value}) THEN
    json_remove(${value},${scopePaths}) <> json_remove(${value},${scopePaths},${scopePaths})
    END`;
}

// Keep unscopable rows in a small exception index, including rows already
// present on upgrade. CASE keeps index creation safe on damaged databases.
function malformedStatus(statuses: readonly string[]) {
  return `CASE WHEN json_valid(value) THEN json_extract(value, '$.status') IN ('${statuses.join("','")}') END IS NOT 1`;
}
const malformedScope: Partial<Record<Collection, string>> = {
  submissionExecutionGrants: malformedStatus(
    submissionExecutionGrantStatusValues,
  ),
  submissionIdempotencyRecords: malformedStatus(
    submissionIdempotencyStatusValues,
  ),
  submissionOutcomeRecords:
    "CASE WHEN json_valid(value) THEN json_type(value, '$.idempotencyKey') = 'text' AND length(trim(json_extract(value, '$.idempotencyKey'))) > 0 END IS NOT 1",
};

function scopeException(key: Collection) {
  const malformed = malformedScope[key];
  const duplicate = duplicateScope("value");
  return malformed ? `(${malformed} OR ${duplicate})` : duplicate;
}

function scopeSchema(table: string, key: Collection) {
  return `
DROP INDEX IF EXISTS ${table}_malformed;
CREATE INDEX IF NOT EXISTS ${table}_malformed_v2 ON ${table}(id) WHERE ${scopeException(key)};
CREATE TRIGGER IF NOT EXISTS ${table}_scope_insert BEFORE INSERT ON ${table}
  WHEN ${duplicateScope("NEW.value")}
  BEGIN SELECT RAISE(ABORT, 'Duplicate send scope key'); END;
CREATE TRIGGER IF NOT EXISTS ${table}_scope_update BEFORE UPDATE OF value ON ${table}
  WHEN ${duplicateScope("NEW.value")}
  BEGIN SELECT RAISE(ABORT, 'Duplicate send scope key'); END;
`;
}

/**
 * What the send guards decide from: who may send what (authorities), each
 * send's preflight, grant, once-only key, armed marker and outcome, and the
 * saved answers a send was approved against. One row per record, its JSON in
 * `value`; the other columns are copies the unique indexes hold to. Rows are
 * never deleted, preflights, markers, outcomes and approved answers never
 * change, and the rest change only through the guards' own transitions.
 */
const SEND_GUARD_TABLES = `
CREATE TABLE IF NOT EXISTS send_authorities(id TEXT PRIMARY KEY,status TEXT NOT NULL,value TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS send_authorities_one_active ON send_authorities(status) WHERE status='active';
CREATE TABLE IF NOT EXISTS send_preflights(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS send_grants(id TEXT PRIMARY KEY,preflight_id TEXT NOT NULL UNIQUE,idempotency_key TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS send_grants_active ON send_grants(id) WHERE json_valid(value) AND json_extract(value, '$.status') = 'active';
CREATE TABLE IF NOT EXISTS send_keys(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,preflight_id TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS send_keys_armed ON send_keys(id) WHERE json_valid(value) AND json_extract(value, '$.status') = 'armed';
CREATE TABLE IF NOT EXISTS send_markers(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,preflight_id TEXT NOT NULL UNIQUE,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS send_outcomes(id TEXT PRIMARY KEY,job_id TEXT NOT NULL,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS send_outcomes_by_job ON send_outcomes(job_id,id);
CREATE INDEX IF NOT EXISTS send_outcomes_by_idem ON send_outcomes(CASE WHEN json_valid(value) THEN json_extract(value, '$.idempotencyKey') END) WHERE json_valid(value);
CREATE TABLE IF NOT EXISTS answer_approvals(id TEXT PRIMARY KEY,profile_id TEXT NOT NULL,revision INTEGER NOT NULL,value TEXT NOT NULL,UNIQUE(profile_id,revision));
`;

type Collection = keyof SendGuardState;
type Row<K extends Collection> = NonNullable<SendGuardState[K]>[number];

interface Table<K extends Collection> {
  name: string;
  parse(value: unknown): Row<K>;
  /** The indexed copies, in the table's column order after `id`. */
  keys(value: Row<K>): (string | number)[];
  columns: readonly string[];
  /** Written once and never changed. */
  once?: true;
}

const table = <K extends Collection>(spec: Table<K>) => spec;

const TABLES: { [K in Collection]-?: Table<K> } = {
  applicationAuthorityEnvelopes: table({
    name: "send_authorities",
    parse: (value) => ApplicationAuthorityEnvelopeSchema.parse(value),
    keys: (value) => [value.status],
    columns: ["status"],
  }),
  submissionPreflights: table({
    name: "send_preflights",
    once: true,
    parse: (value) => SubmissionPreflightRecordSchema.parse(value),
    keys: (value) => [value.idempotencyKey],
    columns: ["idempotency_key"],
  }),
  submissionExecutionGrants: table({
    name: "send_grants",
    parse: (value) => SubmissionExecutionGrantSchema.parse(value),
    keys: (value) => [value.preflightId, value.idempotencyKey],
    columns: ["preflight_id", "idempotency_key"],
  }),
  submissionIdempotencyRecords: table({
    name: "send_keys",
    parse: (value) => SubmissionIdempotencyRecordSchema.parse(value),
    keys: (value) => [value.idempotencyKey, value.preflightId],
    columns: ["idempotency_key", "preflight_id"],
  }),
  submissionArmedMarkers: table({
    name: "send_markers",
    once: true,
    parse: (value) => SubmissionArmedMarkerSchema.parse(value),
    keys: (value) => [value.idempotencyKey, value.preflightId],
    columns: ["idempotency_key", "preflight_id"],
  }),
  submissionOutcomeRecords: table({
    name: "send_outcomes",
    once: true,
    parse: (value) => SubmissionOutcomeRecordSchema.parse(value),
    keys: (value) => [value.jobId],
    columns: ["job_id"],
  }),
  applicationAnswerSnapshots: table({
    name: "answer_approvals",
    once: true,
    parse: (value) => ApprovedApplicationAnswerSnapshotSchema.parse(value),
    keys: (value) => [value.profileId, value.revision],
    columns: ["profile_id", "revision"],
  }),
};

export const SEND_GUARDS_SCHEMA =
  SEND_GUARD_TABLES +
  (Object.keys(TABLES) as Collection[])
    .map((key) => scopeSchema(TABLES[key].name, key))
    .join("");

export type SendGuards = ApplicationAuthorityRepository &
  ApplicationAnswerSnapshotRepository;

const DEFAULT_MAX_VALIDATED_ENTRIES_PER_COLLECTION = 4_096;
const DEFAULT_MAX_VALIDATED_BYTES_PER_COLLECTION = 16 * 1024 * 1024;

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      deepFreeze(value[index]);
    }
  } else {
    for (const property of Object.values(value)) {
      deepFreeze(property);
    }
  }
  return value;
}

function utf16Bytes(value: string): number {
  return value.length * 2;
}

function entryBytes(id: string, raw: string, canonical?: string): number {
  return (
    utf16Bytes(id) +
    utf16Bytes(raw) +
    (canonical !== undefined && canonical !== raw ? utf16Bytes(canonical) : 0)
  );
}

function isResetChange(change: {
  cause: string;
  ids: readonly number[] | null;
  stages: readonly string[];
}): boolean {
  return (
    change.cause === "application" &&
    change.ids === null &&
    jobStageValues.every((stage) => change.stages.includes(stage))
  );
}

function normalizeBudget(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

type ValidatedRow = Row<Collection>;
type ValidatedEntry = {
  raw: string;
  value: ValidatedRow;
  canonical?: string;
  bytes: number;
};
type CollectionCache = {
  entries: Map<string, ValidatedEntry>;
  bytes: number;
};
type ValidatedCaches = Record<Collection, CollectionCache>;

function clearCache(cache: CollectionCache): void {
  cache.entries.clear();
  cache.bytes = 0;
}

function clearAllCaches(caches: ValidatedCaches): void {
  for (const key of Object.keys(caches) as Collection[]) {
    clearCache(caches[key]);
  }
}

function subscribeResetCache(
  store: JobStore,
  cacheRef: WeakRef<ValidatedCaches>,
): void {
  const unsubscribeReset = store.onChange((change) => {
    const current = cacheRef.deref();
    if (!current) {
      unsubscribeReset();
      return;
    }
    if (isResetChange(change)) {
      clearAllCaches(current);
    }
  });
}

/**
 * The send guards over the job store. Each collection is read when the
 * guard first asks for it, every row checked against its schema, so a
 * changed or damaged row stops the guard instead of passing it. A change
 * runs in one immediate transaction and writes only the rows it changed.
 */
export function createSendGuards(
  store: JobStore,
  options?: {
    /** Maximum cached validated records per collection. */
    maxEntriesPerCollection?: number;
    /** Maximum estimated UTF-16 bytes cached per collection. */
    maxBytesPerCollection?: number;
  },
): SendGuards {
  const { sql } = store;
  const maxEntries = normalizeBudget(
    options?.maxEntriesPerCollection,
    DEFAULT_MAX_VALIDATED_ENTRIES_PER_COLLECTION,
  );
  const maxBytes = normalizeBudget(
    options?.maxBytesPerCollection,
    DEFAULT_MAX_VALIDATED_BYTES_PER_COLLECTION,
  );

  // Cache validation only. The live query still determines membership, order
  // and malformed/duplicate scope errors, including after a rollback.
  const validated: ValidatedCaches = {
    applicationAuthorityEnvelopes: { entries: new Map(), bytes: 0 },
    submissionPreflights: { entries: new Map(), bytes: 0 },
    submissionExecutionGrants: { entries: new Map(), bytes: 0 },
    submissionIdempotencyRecords: { entries: new Map(), bytes: 0 },
    submissionArmedMarkers: { entries: new Map(), bytes: 0 },
    submissionOutcomeRecords: { entries: new Map(), bytes: 0 },
    applicationAnswerSnapshots: { entries: new Map(), bytes: 0 },
  };

  function deleteEntry(cache: CollectionCache, id: string): void {
    const existing = cache.entries.get(id);
    if (!existing) return;
    cache.entries.delete(id);
    cache.bytes -= existing.bytes;
  }

  function evictToBudget(cache: CollectionCache): void {
    while (cache.entries.size > maxEntries || cache.bytes > maxBytes) {
      const oldest = cache.entries.keys().next();
      if (oldest.done) break;
      deleteEntry(cache, oldest.value);
    }
  }

  function touchEntry(
    cache: CollectionCache,
    id: string,
    entry: ValidatedEntry,
  ): void {
    cache.entries.delete(id);
    cache.entries.set(id, entry);
  }

  function putEntry(
    cache: CollectionCache,
    id: string,
    entry: ValidatedEntry,
  ): boolean {
    deleteEntry(cache, id);
    if (maxEntries === 0 || entry.bytes > maxBytes) {
      return false;
    }
    cache.entries.set(id, entry);
    cache.bytes += entry.bytes;
    evictToBudget(cache);
    return true;
  }

  function ensureCanonical(
    cache: CollectionCache,
    id: string,
    entry: ValidatedEntry,
    isCached: boolean,
  ): string {
    if (entry.canonical === undefined) {
      const canonical = JSON.stringify(entry.value);
      entry.canonical = canonical === entry.raw ? entry.raw : canonical;
      if (entry.canonical !== entry.raw) {
        const nextBytes = entryBytes(id, entry.raw, entry.canonical);
        const delta = nextBytes - entry.bytes;
        if (isCached && cache.entries.get(id) === entry) {
          if (nextBytes > maxBytes) {
            deleteEntry(cache, id);
            entry.bytes = nextBytes;
          } else {
            entry.bytes = nextBytes;
            cache.bytes += delta;
            evictToBudget(cache);
          }
        } else {
          entry.bytes = nextBytes;
        }
      }
    }
    return entry.canonical;
  }

  subscribeResetCache(store, new WeakRef(validated));

  function buildWhereClause(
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

  function load<K extends Collection>(
    key: K,
    scope: SendGuardReadScope | undefined,
    captureBefore: boolean,
    onCachedMiss?: (collection: Collection, id: string) => void,
  ): { items: Row<K>[]; before: Map<string, string> } {
    const spec = TABLES[key];
    const clause = buildWhereClause(key, spec.columns, scope);
    const order = key === "submissionOutcomeRecords" ? "rowid" : "id";
    // Validate unscopable rows in the same snapshot, even on point lookups.
    // NULL sorts them first and avoids a full rowid-order scan of outcomes.
    const malformed = scopeException(key);
    const query = sql(
      `SELECT id,value,${order} AS ordinal FROM ${spec.name}${clause ? ` WHERE ${clause.where}` : ""}
       UNION ALL SELECT id,value,NULL FROM ${spec.name} WHERE ${malformed}
       ORDER BY ordinal`,
    );
    const rawRows = (
      clause ? query.all(...clause.params) : query.all()
    ) as Array<{
      id: unknown;
      value: unknown;
      ordinal: string | number | null;
    }>;
    if (rawRows.length > 0 && rawRows[0]!.ordinal === null) {
      throw new Error("A send record has an invalid or ambiguous scope.");
    }
    const items: Row<K>[] = [];
    const before = new Map<string, string>();
    const cache = validated[key];
    // Prune deleted/missing IDs before filling the cache on full reads so dead
    // entries never displace live rows from the LRU budget.
    if (clause === null && cache.entries.size > 0) {
      if (rawRows.length === 0) {
        clearCache(cache);
      } else {
        const liveIds = new Set<string>();
        for (const row of rawRows) {
          if (row.ordinal === null) {
            throw new Error("A send record has an invalid or ambiguous scope.");
          }
          if (typeof row.id === "string") liveIds.add(row.id);
        }
        for (const id of cache.entries.keys()) {
          if (!liveIds.has(id)) deleteEntry(cache, id);
        }
      }
    }
    // Outside mutate(), avoid writing uncommitted external-transaction misses
    // into the cache so rolled-back SQL rows never stay pinned in memory.
    const allowCacheWrite = captureBefore || !store.db.isTransaction;
    for (const row of rawRows) {
      if (row.ordinal === null)
        throw new Error("A send record has an invalid or ambiguous scope.");
      if (typeof row.id !== "string" || typeof row.value !== "string")
        throw new Error("A send record must have a text id and value.");
      let entry = cache.entries.get(row.id);
      let isCached = false;
      if (entry && entry.raw === row.value) {
        touchEntry(cache, row.id, entry);
        isCached = true;
      } else {
        if (entry && allowCacheWrite) {
          deleteEntry(cache, row.id);
        }
        const value = deepFreeze(spec.parse(JSON.parse(row.value)));
        if (value.id !== row.id)
          throw new Error("A send record's id does not match its row.");
        entry = {
          raw: row.value,
          value,
          bytes: entryBytes(row.id, row.value),
        };
        if (allowCacheWrite) {
          isCached = putEntry(cache, row.id, entry);
          if (isCached) {
            onCachedMiss?.(key, row.id);
          }
        }
      }
      // Repository getters clone their results; cached values are deeply frozen
      // so accidental plain-read mutations fail loudly. Mutations get their own
      // mutable working copies and the schema-normalized baseline for write().
      const rowValue = entry.value as Row<K>;
      if (captureBefore) {
        before.set(row.id, ensureCanonical(cache, row.id, entry, isCached));
        items.push(structuredClone(rowValue));
      } else {
        items.push(rowValue);
      }
    }
    if (clause?.exactIds && cache.entries.size > 0) {
      if (rawRows.length === 0) {
        for (const id of clause.exactIds) deleteEntry(cache, id);
      } else if (clause.exactIds.length === 1) {
        const targetId = clause.exactIds[0]!;
        if (!rawRows.some((row) => row.id === targetId)) {
          deleteEntry(cache, targetId);
        }
      } else {
        const returnedIds = new Set(
          rawRows
            .map((row) => row.id)
            .filter((id): id is string => typeof id === "string"),
        );
        for (const id of clause.exactIds) {
          if (!returnedIds.has(id)) deleteEntry(cache, id);
        }
      }
    }
    return { items, before };
  }

  /** The state with each collection loaded on first use. */
  function lazyState(
    loaded: Map<Collection, Map<string, string>> | null,
    scope?: SendGuardReadScope,
    onCachedMiss?: (collection: Collection, id: string) => void,
  ) {
    const values = new Map<Collection, unknown[]>();
    const state = {} as SendGuardState;
    for (const key of Object.keys(TABLES) as Collection[]) {
      const read = () => {
        if (!values.has(key)) {
          const { items, before } = load(
            key,
            scope,
            loaded !== null,
            onCachedMiss,
          );
          loaded?.set(key, before);
          values.set(key, items);
        }
        return values.get(key)!;
      };
      Object.defineProperty(state, key, {
        enumerable: true,
        get: read,
        set(next: unknown[]) {
          read();
          values.set(key, next);
        },
      });
    }
    return state;
  }

  function write(
    key: Collection,
    before: Map<string, string>,
    after: readonly { id: string }[],
  ): Array<{ value: ValidatedRow; json: string }> {
    // Each table parses and keys only its own rows.
    const spec = TABLES[key] as unknown as Omit<
      Table<Collection>,
      "parse" | "keys"
    > & {
      parse(value: unknown): ValidatedRow;
      keys(value: ValidatedRow): (string | number)[];
    };
    const ids = new Set<string>();
    for (const value of after) {
      if (ids.has(value.id)) throw new Error("Two send records share an id.");
      ids.add(value.id);
    }
    for (const id of before.keys())
      if (!ids.has(id))
        throw new Error("Send records are kept; none may be removed.");
    const changed: Array<{
      value: ValidatedRow;
      json: string;
    }> = [];
    for (const rawValue of after) {
      const initialJson = JSON.stringify(rawValue);
      if (before.get(rawValue.id) === initialJson) continue;
      const parsed = spec.parse(rawValue);
      const parsedJson = JSON.stringify(parsed);
      if (before.get(parsed.id) === parsedJson) continue;
      if (spec.once && before.has(parsed.id))
        throw new Error("A send record written once may not change.");
      changed.push({ value: parsed, json: parsedJson });
    }
    if (changed.length === 0) return changed;
    // The one active authority is a unique index: the row leaving that
    // status is written before the row taking it.
    changed.sort(
      (left, right) =>
        Number("status" in left.value && left.value.status === "active") -
        Number("status" in right.value && right.value.status === "active"),
    );
    const columns = ["id", ...spec.columns, "value"];
    const upsert = sql(
      `INSERT INTO ${spec.name}(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})
      ON CONFLICT(id) DO UPDATE SET ${columns
        .slice(1)
        .map((column) => `${column}=excluded.${column}`)
        .join(",")}`,
    );
    for (const { value, json } of changed)
      upsert.run(value.id, ...spec.keys(value), json);
    return changed;
  }

  const stateStore = {
    read: (scope?: SendGuardReadScope) => lazyState(null, scope),
    mutate<T>(
      operation: (state: SendGuardState) => T,
      scope?: SendGuardReadScope,
    ): T {
      const touched = new Map<Collection, Set<string>>();
      const written = new Map<
        Collection,
        Array<{ value: ValidatedRow; json: string }>
      >();
      const outerTransaction = store.db.isTransaction;
      const markTouched = (key: Collection, id: string) => {
        let ids = touched.get(key);
        if (!ids) {
          ids = new Set();
          touched.set(key, ids);
        }
        ids.add(id);
      };
      const prunePending = () => {
        for (const [key, ids] of touched) {
          const cache = validated[key];
          for (const id of ids) deleteEntry(cache, id);
        }
        for (const [key, rows] of written) {
          const cache = validated[key];
          for (const { value } of rows) deleteEntry(cache, value.id);
        }
      };
      try {
        const result = store.transaction(() => {
          const loaded = new Map<Collection, Map<string, string>>();
          const state = lazyState(loaded, scope, markTouched);
          const outcome = operation(state);
          for (const [key, before] of loaded) {
            const changed = write(key, before, state[key] ?? []);
            if (changed.length > 0) written.set(key, changed);
          }
          return outcome;
        });
        if (outerTransaction) {
          prunePending();
        } else {
          for (const [key, rows] of written) {
            const cache = validated[key];
            for (const { value, json } of rows) {
              putEntry(cache, value.id, {
                raw: json,
                value: deepFreeze(structuredClone(value)),
                canonical: json,
                bytes: entryBytes(value.id, json, json),
              });
            }
          }
        }
        return result;
      } catch (error) {
        prunePending();
        throw error;
      }
    },
  };
  return {
    ...createApplicationAuthorityRepositoryMethods(
      stateStore,
      (state, previous, outcome, updatedAt) => {
        // Verification may finish while the form is handed off, before the
        // agent returns. A confirmation settles that attempt even when a
        // sibling uncertain call is the one displayed on the application.
        // Use the job index, retaining exact text identity for legacy IDs.
        // A stop ends browser work, not a send already in flight. Only
        // settle a stopped row still pointing at the receipt being resolved.
        const candidate =
          sql(`SELECT id, job_id, attempt, state, submission_outcome_id,
            CASE WHEN json_valid(submission_outcome_json)
              THEN json_extract(submission_outcome_json, '$.id') END AS json_outcome_id
          FROM applications
          WHERE job_id = ? AND CAST(job_id AS TEXT) = ? AND 'application_' || id = ?
            AND (
              ((submission_outcome_id = ?
                OR (submission_outcome_id IS NULL AND json_valid(submission_outcome_json)
                  AND json_extract(submission_outcome_json, '$.id') = ?))
                AND (state IN ('submitted', 'uncertain', 'failed')
                  OR (state = 'stopped' AND submitted_at IS NULL AND ? = 'outcome_uncertain')))
              OR (state IN ('stopped', 'failed', 'uncertain') AND submitted_at IS NULL
                AND ? = 'submitted' AND ? = 'application_run_' || id)
              OR (state = 'needs_you' AND posting_closed = 0 AND submitted_at IS NULL
                AND ? = 'submitted' AND ? = 'application_run_' || id
                AND ? = 'application_' || id || '_attempt_' || attempt)
            )`).get(
            outcome.jobId,
            outcome.jobId,
            outcome.applicationRecordId,
            previous.id,
            previous.id,
            previous.outcome,
            outcome.outcome,
            outcome.runId,
            outcome.outcome,
            outcome.runId,
            outcome.resultId,
          ) as
            | {
                id: number;
                job_id: number;
                attempt: number;
                state: string;
                submission_outcome_id: string | null;
                json_outcome_id: string | null;
              }
            | undefined;
        const matchedByOutcomeId =
          candidate !== undefined &&
          (candidate.submission_outcome_id === previous.id ||
            (candidate.submission_outcome_id === null &&
              candidate.json_outcome_id === previous.id));
        const application =
          candidate &&
          (matchedByOutcomeId ||
            candidate.state === "needs_you" ||
            isOwnApplicationAttemptLineage(
              {
                id: candidate.id,
                jobId: candidate.job_id,
                attempt: candidate.attempt,
              },
              outcome,
            ))
            ? candidate
            : undefined;
        if (!application) {
          // An older key can be settled or undone while the application
          // retains a separate receipt. Refresh the projected list and badge.
          const historical = sql(`SELECT job_id FROM applications
            WHERE job_id=? AND 'application_' || id=? AND state IN ('stopped','failed','uncertain')`).get(
            outcome.jobId,
            outcome.applicationRecordId,
          );
          if (historical)
            store.notify({
              cause: "application",
              deliveryChanged: true,
              stages: ["shortlisted", "resume", "applied"],
              ids: [Number(historical.job_id)],
              searchId: null,
            });
          return;
        }
        const otherConfirmation = state.submissionIdempotencyRecords.find(
          (key) =>
            key.applicationRecordId === outcome.applicationRecordId &&
            key.jobId === outcome.jobId &&
            key.idempotencyKey !== outcome.idempotencyKey &&
            key.outcome === "submitted",
        );
        const receipt =
          outcome.outcome === "submitted" || !otherConfirmation
            ? outcome
            : (state.submissionOutcomeRecords.find(
                ({ id }) => id === otherConfirmation.outcomeId,
              ) ?? outcome);
        const operatorNotSent =
          receipt.outcome === "not_submitted" &&
          receipt.evidence.some(
            (entry) => entry.kind === "operator_confirmation",
          );
        const hasReceiptCheck = receipt.evidence.some(
          (entry) => entry.receiptCheck !== undefined,
        );
        const stateAfter =
          receipt.outcome === "submitted"
            ? "submitted"
            : application.state === "stopped" || operatorNotSent
              ? "stopped"
              : receipt.outcome === "outcome_uncertain"
                ? "uncertain"
                : "failed";
        const sameCallHistory =
          stateAfter === "submitted"
            ? state.submissionOutcomeRecords.filter(
                (record) =>
                  record.jobId === receipt.jobId &&
                  record.idempotencyKey === receipt.idempotencyKey,
              )
            : [];
        const confirmedMs =
          stateAfter === "submitted"
            ? confirmedSendTimestampMs(receipt, sameCallHistory)
            : Number.NaN;
        const submittedAtMs =
          stateAfter === "submitted"
            ? Number.isFinite(confirmedMs)
              ? confirmedMs
              : Date.parse(receipt.verifiedAt ?? receipt.attemptedAt)
            : null;
        const fallbackNotSentError =
          receipt.outcome === "not_submitted" &&
          (stateAfter === "failed" || stateAfter === "stopped")
            ? operatorNotSent
              ? APPLICATION_NOT_SENT_BY_PERSON
              : (receipt.evidence
                  .map((entry) => entry.summary.trim())
                  .find(Boolean) ??
                receipt.browserAction?.detail?.trim() ??
                null)
            : null;
        const replaceError =
          operatorNotSent ||
          (receipt.outcome === "not_submitted" && hasReceiptCheck);
        sql(`UPDATE applications SET state = ?, submitted_at = ?, updated_at = ?,
          disposition = CASE WHEN state = 'needs_you' OR ? THEN NULL ELSE disposition END,
          error = CASE
            WHEN state = 'needs_you' OR ? THEN NULL
            WHEN ? IS NOT NULL AND (? = 1 OR error IS NULL OR trim(error) = '') THEN ?
            ELSE error
          END,
          posting_closed = CASE WHEN ? THEN 0 ELSE posting_closed END,
          submission_outcome_id = ?, submission_outcome_json = ? WHERE id = ?`).run(
          stateAfter,
          submittedAtMs,
          Date.parse(updatedAt),
          Number(stateAfter === "submitted" || operatorNotSent),
          Number(stateAfter === "submitted"),
          fallbackNotSentError,
          Number(replaceError),
          fallbackNotSentError,
          Number(stateAfter === "submitted"),
          receipt.id,
          JSON.stringify(receipt),
          application.id,
        );
        if (hasReceiptCheck) {
          sql(
            "DELETE FROM application_receipt_checks WHERE application_id = ? AND attempt = ?",
          ).run(application.id, application.attempt);
        }
        if (stateAfter === "submitted") {
          finalizeConfirmedSubmissionProjection({
            store,
            jobId: application.job_id,
            applicationId: application.id,
            fallbackAttempt: application.attempt,
            receipt,
            submittedAtMs: submittedAtMs ?? Date.parse(updatedAt),
          });
        }
        const jobRow = sql("SELECT company FROM jobs WHERE id = ?").get(
          application.job_id,
        ) as { company: string } | undefined;
        if (jobRow?.company) {
          invalidateEmployerFits(store, jobRow.company, application.id);
        }
        store.notify({
          cause: "application",
          deliveryChanged: true,
          stages: ["shortlisted", "resume", "applied"],
          ids: [application.job_id],
          searchId: null,
        });
      },
      (previous) =>
        Boolean(
          sql(`SELECT 1 FROM applications
            WHERE job_id = ? AND CAST(job_id AS TEXT) = ? AND 'application_' || id = ?
              AND (submission_outcome_id = ?
                OR (submission_outcome_id IS NULL AND json_valid(submission_outcome_json)
                  AND json_extract(submission_outcome_json, '$.id') = ?))`).get(
            previous.jobId,
            previous.jobId,
            previous.applicationRecordId,
            previous.id,
            previous.id,
          ),
        ),
    ),
    ...createApplicationAnswerSnapshotRepositoryMethods(stateStore),
  };
}
