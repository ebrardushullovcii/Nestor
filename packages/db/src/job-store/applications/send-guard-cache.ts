import { jobStageValues } from "@nestor/contracts";

import type { JobStore } from "../shared/store";

import type { Collection, Row } from "./send-guard-tables";
export interface SendGuardCacheOptions {
  /** Maximum cached validated records per collection. */
  maxEntriesPerCollection?: number;
  /** Maximum estimated UTF-16 bytes cached per collection. */
  maxBytesPerCollection?: number;
}
export function sendGuardCache(
  store: JobStore,
  options?: SendGuardCacheOptions,
) {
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

  return { validated, deleteEntry, touchEntry, putEntry, ensureCanonical };
}
export type SendGuardCache = ReturnType<typeof sendGuardCache>;

export const DEFAULT_MAX_VALIDATED_ENTRIES_PER_COLLECTION = 4_096;

export const DEFAULT_MAX_VALIDATED_BYTES_PER_COLLECTION = 16 * 1024 * 1024;

export function deepFreeze<T>(value: T): T {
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

export function entryBytes(
  id: string,
  raw: string,
  canonical?: string,
): number {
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

export function normalizeBudget(
  value: number | undefined,
  fallback: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

export type ValidatedRow = Row<Collection>;

export type ValidatedEntry = {
  raw: string;
  value: ValidatedRow;
  canonical?: string;
  bytes: number;
};

export type CollectionCache = {
  entries: Map<string, ValidatedEntry>;
  bytes: number;
};

export type ValidatedCaches = Record<Collection, CollectionCache>;

export function clearCache(cache: CollectionCache): void {
  cache.entries.clear();
  cache.bytes = 0;
}

function clearAllCaches(caches: ValidatedCaches): void {
  for (const key of Object.keys(caches) as Collection[]) {
    clearCache(caches[key]);
  }
}

export function subscribeResetCache(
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
