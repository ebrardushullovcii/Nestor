import type { JobDiscoveryTarget } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { carryProgress } from "./carry-progress";
import type { heavyCardCacheFor } from "./heavy-cards";
import {
  clearHeavySource,
  copyHeavySource,
  flushHeavySource,
} from "./heavy-cards";
import type { createSourceNavigation } from "./source-navigation";
import {
  RATE_LIMIT_CONTINUATION_KEY,
  type StoredNavigation,
  completedHistory,
} from "./source-navigation";
import type { createRateLimitContinuations } from "./rate-limit-continuations";

/** A site's progress across searches: carried over, finished or cleared. */
export function createSourceProgress(
  store: JobStore,
  {
    heavyCache,
    navigationRows,
    saveNavigation,
    pageLog,
    clearRateLimitContinuation,
  }: {
    heavyCache: ReturnType<typeof heavyCardCacheFor>;
    navigationRows: ReturnType<typeof createSourceNavigation>["navigationRows"];
    saveNavigation: ReturnType<typeof createSourceNavigation>["saveNavigation"];
    pageLog: ReturnType<typeof createSourceNavigation>["pageLog"];
    clearRateLimitContinuation: ReturnType<
      typeof createRateLimitContinuations
    >["clearRateLimitContinuation"];
  },
) {
  const { sql } = store;

  const clearCollection = (searchId: string, sourceId: string): void => {
    for (const table of ["search_source_pages", "search_source_navigation"])
      sql(`DELETE FROM ${table} WHERE search_id=? AND source_id=?`).run(
        searchId,
        sourceId,
      );
  };

  /** Drops a source's queued cards and where its collection had got to. */
  const clearProgress = (searchId: string, sourceId: string): void => {
    clearCollection(searchId, sourceId);
    sql(
      "DELETE FROM search_listing_queue WHERE search_id=? AND source_id=?",
    ).run(searchId, sourceId);
    clearHeavySource(heavyCache, searchId, sourceId);
  };

  function copyProgress(from: string, to: string, sourceId: string): void {
    // Editing a site's address keeps its id. Its previous cards and cursors
    // only belong to the address the original search used.
    const sameAddress = sql(
      `SELECT 1 FROM search_source_queue AS previous
         JOIN search_source_queue AS next ON next.source_id=previous.source_id
         WHERE previous.search_id=? AND next.search_id=? AND previous.source_id=?
           AND json_extract(previous.target_json, '$.startingUrl') =
               json_extract(next.target_json, '$.startingUrl')`,
    ).get(from, to, sourceId);
    if (!sameAddress) return;
    sql(
      `INSERT INTO search_listing_queue (search_id, source_id, url, card_json, completed_as, browser_read)
         SELECT ?, source_id, url, card_json, completed_as, browser_read FROM search_listing_queue
         WHERE search_id=? AND source_id=?`,
    ).run(to, from, sourceId);
    copyHeavySource(heavyCache, from, to, sourceId);
    sql(
      `INSERT INTO search_source_pages (search_id, source_id, url, links_json)
         SELECT ?, source_id, url, links_json FROM search_source_pages WHERE search_id=? AND source_id=?`,
    ).run(to, from, sourceId);
    sql(
      `INSERT INTO search_source_navigation (search_id, source_id, start_url, progress_json)
         SELECT ?, source_id, start_url, progress_json FROM search_source_navigation
         WHERE search_id=? AND source_id=? AND start_url<>?`,
    ).run(to, from, sourceId, RATE_LIMIT_CONTINUATION_KEY);
  }

  return {
    clearCollection,
    clearProgress,
    copyProgress,
    /** Why the source's last attempt in this search failed, if it did. */
    failure(searchId: string, sourceId: string): string | null {
      return (
        (
          sql(
            "SELECT failure FROM search_source_queue WHERE search_id=? AND source_id=?",
          ).get(searchId, sourceId) as { failure: string | null } | undefined
        )?.failure ?? null
      );
    },
    /**
     * Acknowledges a source's result for this run. Unfinished sources
     * (partial, needs_you, failed) keep their queued cards and progress so
     * explicit continuation (keepReading) or failed-source retry can pick up
     * where they left off.
     */
    settle(
      searchId: string,
      sourceId: string,
      failure: string | null = null,
      keepProgress = failure !== null,
    ): boolean {
      if (!keepProgress) {
        const rows = navigationRows(searchId, sourceId);
        clearProgress(searchId, sourceId);
        for (const { start_url, progress_json } of rows) {
          const history = completedHistory(
            start_url,
            JSON.parse(progress_json) as StoredNavigation,
          );
          if (history) saveNavigation(searchId, sourceId, start_url, history);
        }
      } else {
        flushHeavySource(heavyCache, store, searchId, sourceId);
      }
      return (
        Number(
          sql(`UPDATE search_source_queue SET completed=1, failure=?
        WHERE search_id=? AND source_id=? AND completed=0`).run(
            failure,
            searchId,
            sourceId,
          ).changes,
        ) > 0
      );
    },
    carryProgress(
      to: string,
      target: JobDiscoveryTarget,
      continuing = false,
    ): void {
      carryProgress(
        store,
        { heavyCache, navigationRows, saveNavigation, pageLog, copyProgress },
        { to, target, continuing },
      );
    },
    pruneRetiredProgress(latestSearchId: string): void {
      store.transaction(() => {
        // Drive indexed deletes from the entries just planned. An unrelated
        // search should never walk every queued listing in the database.
        const previous = sql(
          `SELECT q.search_id, q.source_id,
             json_extract(q.target_json,'$.startingUrl') =
             json_extract(next.target_json,'$.startingUrl') AS same_address
           FROM search_source_queue next
           JOIN search_source_queue q ON q.source_id=next.source_id AND q.rowid<next.rowid
           JOIN searches s ON s.id=q.search_id
           WHERE next.search_id=? AND s.state<>'running'`,
        ).all(latestSearchId) as {
          search_id: string;
          source_id: string;
          same_address: number;
        }[];
        for (const row of previous) {
          if (row.same_address) clearProgress(row.search_id, row.source_id);
          else clearRateLimitContinuation(row.search_id, row.source_id);
        }
      });
    },
  };
}
