import type { JobDiscoveryTarget } from "@nestor/contracts";
import type { JobStore } from "../shared/store";
import type {
  heavyCardCacheFor} from "./heavy-cards";
import {
  clearHeavySource,
  copyHeavySource,
  flushHeavySource,
} from "./heavy-cards";
import type {
  createSourceNavigation} from "./source-navigation";
import {
  RATE_LIMIT_CONTINUATION_KEY,
  type StoredNavigation,
  completedHistory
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
    /** A regular search refreshes the entry page. Only unfinished detail
     * reads become queue rows. Earlier coverage is evidence for navigation,
     * never a reason to skip a page or count a card in the new search. */
    carryProgress(
      to: string,
      target: JobDiscoveryTarget,
      continuing = false,
    ): void {
      const previous = sql(
        `SELECT q.search_id, s.state, s.lane, s.message, s.cards, r.started_at
         FROM search_source_queue q JOIN searches r ON r.id=q.search_id
         LEFT JOIN search_sources s ON s.search_id=q.search_id AND s.source_id=q.source_id
         WHERE q.source_id=? AND q.search_id<>?
           AND json_extract(q.target_json, '$.startingUrl')=?
         ORDER BY q.rowid DESC LIMIT 1`,
      ).get(target.id, to, target.startingUrl) as
        | {
            search_id: string;
            state: string | null;
            lane: string | null;
            message: string | null;
            cards: number | null;
            started_at: number;
          }
        | undefined;
      if (!previous) return;
      const from = previous.search_id;
      if (previous.state === "done") {
        sql(
          `INSERT INTO search_source_navigation(search_id, source_id, start_url, progress_json)
           SELECT ?, source_id, start_url, progress_json FROM search_source_navigation
           WHERE search_id=? AND source_id=? AND json_extract(progress_json,'$.historyOnly')=1`,
        ).run(to, from, target.id);
        return;
      }
      if (continuing) {
        copyProgress(from, to, target.id);
        return;
      }
      const pending = sql(
        `INSERT INTO search_listing_queue(search_id,source_id,url,card_json,browser_read)
         SELECT ?,source_id,url,card_json,browser_read FROM search_listing_queue
         WHERE search_id=? AND source_id=? AND completed_as IS NULL ORDER BY id`,
      ).run(to, from, target.id).changes;
      if (
        Number(pending) > 0 &&
        heavyCache.bySearch.get(from)?.has(target.id)
      ) {
        const copiedUrls = new Set(
          (
            sql(
              `SELECT url FROM search_listing_queue
               WHERE search_id=? AND source_id=? AND completed_as IS NULL`,
            ).all(to, target.id) as { url: string }[]
          ).map((row) => row.url),
        );
        copyHeavySource(heavyCache, from, to, target.id, copiedUrls);
      }
      const pages = pageLog(from, target.id);
      const indexPages = [...pages.urls()].map((url) => ({
        url,
        links: [...pages.links(url)!],
      }));
      const rows = navigationRows(from, target.id);
      const checkpoints = new Map(
        rows.map((row) => [
          row.start_url,
          JSON.parse(row.progress_json) as StoredNavigation,
        ]),
      );
      if (pending && rows.some((row) => row.start_url !== target.startingUrl)) {
        // Older queues did not distinguish root and directory cards. Preserve
        // unknown origins even when a completed directory isn't carried over.
        sql(
          `UPDATE search_listing_queue SET card_json=json_set(card_json,'$.nested',1)
           WHERE search_id=? AND source_id=? AND json_type(card_json,'$.nested') IS NULL`,
        ).run(to, target.id);
      }
      // Older browser walks may only have a report. HTTP page logs also
      // contain deliberate Quick boundaries and cannot establish a browser lane.
      if (
        previous.lane === "browser" &&
        !checkpoints.size &&
        !pending &&
        ((previous.state === "partial" && previous.message) ||
          indexPages.some((page) =>
            page.links.some((link) => !pages.links(link)),
          ))
      ) {
        checkpoints.set(target.startingUrl, {
          currentUrl: target.startingUrl,
          visitedUrls: [],
          stepCount: 0,
          savedAt: new Date(previous.started_at).toISOString(),
          collected: previous.cards ?? 0,
        });
      }
      for (const [startUrl, progress] of checkpoints) {
        if (progress.historyOnly || progress.outcome?.complete) {
          const history = completedHistory(startUrl, progress);
          if (history) saveNavigation(to, target.id, startUrl, history);
          continue;
        }
        const prior = progress.priorCoverage;
        // A failed attempt may have an outcome but no new observations.
        const unchanged =
          prior &&
          !progress.collected &&
          (progress.outcome
            ? progress.outcome.pagesRead === 0
            : !progress.visitedUrls.length && !progress.stepCount);
        const savedAt = unchanged ? prior.savedAt : progress.savedAt;
        saveNavigation(to, target.id, startUrl, {
          currentUrl: startUrl,
          visitedUrls: [],
          stepCount: 0,
          collected: 0,
          savedAt,
          remainingWork: progress.remainingWork ?? [],
          deferredWork: progress.deferredWork ?? [],
          priorCoverage: unchanged
            ? prior
            : {
                savedAt,
                currentUrl: progress.currentUrl,
                visitedUrls: [
                  ...new Set([
                    ...(prior?.visitedUrls ?? []),
                    ...progress.visitedUrls,
                  ]),
                ],
                collected: progress.collected,
                ...(progress.outcome
                  ? { pagesRead: progress.outcome.pagesRead }
                  : {}),
                notes: progress.outcome?.notes.length
                  ? progress.outcome.notes
                  : previous.message
                    ? [previous.message]
                    : (prior?.notes ?? []),
                indexPages: indexPages.length
                  ? indexPages
                  : (prior?.indexPages ?? []),
                unreadPages: progress.unreadPages ?? prior?.unreadPages ?? [],
              },
        });
      }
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
