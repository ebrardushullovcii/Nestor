import type { SendGuardState } from "../../../application-authority-repository-types";
import type { JobStore } from "../../shared/store";
import {
  TABLES,
  scopeException,
  type Collection,
  type Row,
} from "./send-guard-tables";
import {
  type SendGuardCache,
  clearCache,
  deepFreeze,
  entryBytes,
} from "./send-guard-cache";
import { buildWhereClause } from "./send-guard-where";
import type { SendGuardReadScope } from "../../../application-authority/send-guard-scope";

export function sendGuardLoader(store: JobStore, cache: SendGuardCache) {
  const { sql } = store;
  const { validated, deleteEntry, touchEntry, putEntry, ensureCanonical } =
    cache;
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

  return lazyState;
}
