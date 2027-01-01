import type {
  IndexPageLog,
  JobDiscoveryTarget,
  SourceNavigationProgress,
} from "@nestor/contracts";
import { sanitizeRecordedUrl, traceSafe } from "@nestor/core/run-trace";
import type { JobStore } from "../../shared/store";

/**
 * Reserved key in `search_source_navigation` storing durable HTTP 429
 * continuation state (host retry time + pending URLs) without altering the
 * released table schema. Real navigation checkpoints always key on http(s) URLs.
 */
export const RATE_LIMIT_CONTINUATION_KEY = "nestor:rate_limit_continuation";

// A completed walk leaves observations only. An archived directory is
// available if encountered again, but never queues itself for another visit.
export type StoredNavigation = SourceNavigationProgress & {
  historyOnly?: true;
};

export function completedHistory(
  startUrl: string,
  progress: StoredNavigation,
): StoredNavigation | null {
  if (progress.historyOnly) return progress;
  const visits = [
    ...new Set([
      ...(progress.priorCoverage?.visitedUrls ?? []),
      ...progress.visitedUrls,
      progress.currentUrl,
    ]),
  ];
  // Keep exact observed addresses. A stripped or redacted URL may no longer
  // lead to the same results, and the key itself can be a signed directory.
  const safe = traceSafe([...visits, startUrl]) as string[];
  const publicAddress = (address: string, i: number) =>
    safe[i] === address &&
    sanitizeRecordedUrl(address) === URL.parse(address)?.href;
  if (!publicAddress(startUrl, visits.length)) return null;
  const visitedUrls = visits.filter(publicAddress);
  // A visit only to the configured entry adds no information and should
  // not switch an ordinary HTTP refresh to the browser.
  if (!visitedUrls.some((url) => url !== startUrl)) return null;
  return {
    historyOnly: true,
    savedAt: progress.savedAt,
    currentUrl: startUrl,
    collected: 0,
    visitedUrls: [],
    stepCount: 0,
    priorCoverage: {
      savedAt: progress.savedAt,
      currentUrl: visitedUrls.includes(progress.currentUrl)
        ? progress.currentUrl
        : visitedUrls.at(-1)!,
      visitedUrls,
      collected: progress.collected,
      ...(progress.outcome ? { pagesRead: progress.outcome.pagesRead } : {}),
      notes: [],
      indexPages: [],
      unreadPages: [],
    },
  };
}

/** Where each site's search stands: pages read and folders still to open. */
export function createSourceNavigation(store: JobStore) {
  const { sql } = store;

  const navigationRows = (searchId: string, sourceId: string) =>
    sql(
      `SELECT start_url,progress_json FROM search_source_navigation
       WHERE search_id=? AND source_id=? AND start_url<>?`,
    ).all(searchId, sourceId, RATE_LIMIT_CONTINUATION_KEY) as {
      start_url: string;
      progress_json: string;
    }[];

  function saveNavigation(
    searchId: string,
    sourceId: string,
    startUrl: string,
    progress: SourceNavigationProgress,
  ): void {
    sql(`INSERT INTO search_source_navigation(search_id, source_id, start_url, progress_json)
        VALUES (?, ?, ?, ?) ON CONFLICT(search_id, source_id, start_url) DO UPDATE SET progress_json=excluded.progress_json`).run(
      searchId,
      sourceId,
      startUrl,
      JSON.stringify(progress),
    );
  }

  /**
   * The index pages this search has finished on one source. A restarted
   * process reads it back, so those pages are not fetched again.
   */
  function pageLog(
    searchId: string,
    sourceId: string,
  ): IndexPageLog & { readonly restored: number } {
    const pages = new Map(
      (
        sql(
          "SELECT url, links_json FROM search_source_pages WHERE search_id=? AND source_id=?",
        ).all(searchId, sourceId) as { url: string; links_json: string }[]
      ).map((row) => [row.url, JSON.parse(row.links_json) as string[]]),
    );
    const restored = pages.size;
    const insert =
      sql(`INSERT INTO search_source_pages(search_id, source_id, url, links_json)
        VALUES (?, ?, ?, ?) ON CONFLICT(search_id, source_id, url) DO UPDATE SET links_json=excluded.links_json`);
    return {
      restored,
      urls: () => pages.keys(),
      links: (url) => pages.get(url) ?? null,
      record(url, finalUrl, links) {
        const value = [...new Set(links)];
        store.transaction(() => {
          for (const address of new Set([url, finalUrl])) {
            pages.set(address, value);
            insert.run(searchId, sourceId, address, JSON.stringify(value));
          }
        });
      },
    };
  }

  function directories(searchId: string, target: JobDiscoveryTarget) {
    return sql(
      `SELECT start_url AS url, json_extract(progress_json,'$.outcome.complete') AS complete
         FROM search_source_navigation WHERE search_id=? AND source_id=? AND start_url NOT IN (?,?)
           AND json_extract(progress_json,'$.historyOnly') IS NULL`,
    ).all(
      searchId,
      target.id,
      target.startingUrl,
      RATE_LIMIT_CONTINUATION_KEY,
    ) as {
      url: string;
      complete: number | null;
    }[];
  }

  return {
    navigationRows,
    saveNavigation,
    pageLog,
    directories,
    /** Where a browser collection that started at startUrl had got to. */
    navigation(
      searchId: string,
      sourceId: string,
      startUrl: string,
    ): SourceNavigationProgress | null {
      const row = sql(
        `SELECT n.progress_json, q.completed FROM search_source_navigation n
         LEFT JOIN search_source_queue q USING(search_id, source_id)
         WHERE n.search_id=? AND n.source_id=? AND n.start_url=?`,
      ).get(searchId, sourceId, startUrl) as
        | { progress_json: string; completed: number | null }
        | undefined;
      if (!row) return null;
      const { historyOnly, ...progress } = JSON.parse(
        row.progress_json,
      ) as StoredNavigation;
      return historyOnly && row.completed ? null : progress;
    },
    hasUnfinishedDirectory(
      searchId: string,
      target: JobDiscoveryTarget,
    ): boolean {
      return directories(searchId, target).some((row) => !row.complete);
    },
  };
}
