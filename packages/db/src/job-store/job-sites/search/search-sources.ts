import type { JobSearchStatus } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { heavyCardCacheFor } from "./heavy-cards";
import { createSourceNavigation } from "./source-navigation";
import { createCardReads } from "./card-reads";
import { createCardQueue } from "./card-queue";
import { createRateLimitContinuations } from "./rate-limit-continuations";
import { createSourceProgress } from "./source-progress";
import { createSourceRows } from "./search-source-rows";

export function createSearchSourcesStore(store: JobStore) {
  const heavyCache = heavyCardCacheFor(store);
  const { navigationRows, saveNavigation, pageLog, ...navigation } =
    createSourceNavigation(store);
  const { clearRateLimitContinuation, ...continuations } =
    createRateLimitContinuations(store);
  return {
    saveNavigation,
    pageLog,
    ...navigation,
    ...createCardReads(store, { heavyCache }),
    ...createCardQueue(store, { heavyCache }),
    clearRateLimitContinuation,
    ...continuations,
    ...createSourceProgress(store, {
      heavyCache,
      navigationRows,
      saveNavigation,
      pageLog,
      clearRateLimitContinuation,
    }),
    ...createSourceRows(store),
  };
}

/**
 * Persisted search and fit status read directly from SQLite when no live
 * runner exists yet (cold launch or idle command reads), so partial/failed
 * sites and pending/stale fit work remain visible immediately.
 */
export function readPersistedJobSearchStatus(store: JobStore): JobSearchStatus {
  const search = store.searches.latest();
  const compact = search
    ? createSearchSourcesStore(store).compact(search.id)
    : { sources: [], progress: null };
  const fits = store.fitCounts();
  const deferred = store.deferredFitCount();
  return {
    fitRunning: false,
    fitError: fits.checking > 0 ? (search?.error ?? null) : null,
    fitChecking: fits.checking,
    fitRechecking: fits.rechecking,
    ...(deferred > 0 ? { fitDeferred: deferred } : {}),
    search,
    sources: compact.sources,
    progress: compact.progress,
    sourceRevision: 0,
  };
}
