import {
  JobDiscoveryTargetSchema,
  type IndexPageLog,
  type JobDiscoveryTarget,
  type ListingCard,
  type SourceNavigationProgress,
  JobSearchSourceQuerySchema,
  type JobSearchSourceQuery,
  type JobSearchSourcePage,
  type JobSearchSourceRow,
  type JobSearchProgress,
  type JobSearchStatus,
} from "@nestor/contracts";
import { sanitizeRecordedUrl, traceSafe } from "@nestor/core/run-trace";

import type { JobStore } from "../shared/store";

export const SEARCH_SOURCES_SCHEMA = `
CREATE TABLE IF NOT EXISTS search_sources (
  id INTEGER PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  label TEXT NOT NULL COLLATE NOCASE,
  url TEXT NOT NULL,
  state TEXT NOT NULL,
  lane TEXT,
  phase TEXT,
  cards INTEGER NOT NULL DEFAULT 0,
  related INTEGER NOT NULL DEFAULT 0,
  unrelated INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL DEFAULT 0,
  failed_reads INTEGER NOT NULL DEFAULT 0,
  full_reads INTEGER,
  partial_reads INTEGER,
  found INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  merged INTEGER,
  hidden INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  UNIQUE(search_id, source_id)
);
CREATE INDEX IF NOT EXISTS search_sources_page ON search_sources(search_id, id);
CREATE INDEX IF NOT EXISTS search_sources_state ON search_sources(search_id, state, phase, id);
CREATE INDEX IF NOT EXISTS search_sources_label ON search_sources(search_id, label, id);
CREATE TABLE IF NOT EXISTS search_source_queue (
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  target_json TEXT NOT NULL,
  full INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  failure TEXT,
  PRIMARY KEY(search_id, source_id)
);
CREATE INDEX IF NOT EXISTS search_source_history ON search_source_queue(source_id);
CREATE TABLE IF NOT EXISTS search_listing_queue (
  id INTEGER PRIMARY KEY,
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  card_json TEXT NOT NULL,
  leased INTEGER NOT NULL DEFAULT 0,
  completed_as TEXT,
  browser_read INTEGER NOT NULL DEFAULT 0,
  UNIQUE(search_id, source_id, url)
);
CREATE INDEX IF NOT EXISTS search_listing_queue_source ON search_listing_queue(search_id, source_id, id);
CREATE INDEX IF NOT EXISTS search_listing_queue_open ON search_listing_queue(search_id, source_id, leased, id) WHERE completed_as IS NULL;
CREATE TABLE IF NOT EXISTS search_source_pages (
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  url TEXT NOT NULL,
  links_json TEXT NOT NULL,
  PRIMARY KEY(search_id, source_id, url)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS search_source_navigation (
  search_id TEXT NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  start_url TEXT NOT NULL,
  progress_json TEXT NOT NULL,
  PRIMARY KEY(search_id, source_id, start_url)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS search_sources_finished AFTER UPDATE OF state ON searches
WHEN NEW.state IN ('stopped', 'failed') BEGIN
  UPDATE search_sources SET state = 'stopped', phase = NULL WHERE search_id = NEW.id AND state IN ('waiting', 'searching');
END;
`;
const COLUMNS = `source_id AS sourceId, label, url, state, lane, phase, cards, related, unrelated, seen,
 failed_reads AS failedReads, full_reads AS fullReads, partial_reads AS partialReads, found, added, merged, hidden, message`;

const unfinished = "state IN ('partial', 'failed', 'stopped')";
const outcomeConditions = {
  added: "added > 0",
  no_additions: "added = 0",
  unfinished,
};

function withMergedCount(row: JobSearchSourceRow): JobSearchSourceRow {
  if (row.merged != null) return row;
  // Older searches stored this count only in the app-generated result note.
  const count = row.message?.match(
    /\. Persisted: \d+ read; \d+ added(?:; \d+ hidden)?; (\d+) already saved\/merged\./u,
  )?.[1];
  return count === undefined ? row : { ...row, merged: Number(count) };
}
/**
 * Reserved key in `search_source_navigation` storing durable HTTP 429
 * continuation state (host retry time + pending URLs) without altering the
 * released table schema. Real navigation checkpoints always key on http(s) URLs.
 */
const RATE_LIMIT_CONTINUATION_KEY = "nestor:rate_limit_continuation";
interface StoredRateLimitContinuation {
  pacingHost: string;
  retryAt: number;
  urls: string[];
}
export interface PendingRateLimitContinuation {
  searchId: string;
  sourceId: string;
  target: JobDiscoveryTarget;
  pacingHost: string;
  retryAt: number;
  urls: string[];
}
type CardOutcome =
  | "related"
  | "related_full"
  | "unrelated"
  | "seen"
  | "removed"
  | "related_removed"
  | "outside_window";

// A completed walk leaves observations only. An archived directory is
// available if encountered again, but never queues itself for another visit.
type StoredNavigation = SourceNavigationProgress & { historyOnly?: true };

function completedHistory(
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

const CARD_PUSH_BATCH_SIZE = 25;
const CARD_PUSH_BATCH_PLACEHOLDERS = Array.from(
  { length: CARD_PUSH_BATCH_SIZE },
  () => "(?,?,?,?)",
).join(",");
const INSERT_QUEUED_CARD_SQL = `INSERT INTO search_listing_queue(search_id,source_id,url,card_json)
  VALUES (?,?,?,?) ON CONFLICT(search_id,source_id,url) DO NOTHING`;
const INSERT_QUEUED_CARD_BATCH_SQL = `INSERT INTO search_listing_queue(search_id,source_id,url,card_json)
  VALUES ${CARD_PUSH_BATCH_PLACEHOLDERS} ON CONFLICT(search_id,source_id,url) DO NOTHING RETURNING source_id, url`;

interface HeavyCardPayload {
  listingText?: string;
  providerFacts?: ListingCard["providerFacts"];
  bytes: number;
}

interface HeavyCardCache {
  bySearch: Map<string, Map<string, Map<string, HeavyCardPayload>>>;
  totalBytes: number;
}

// Keep bulky, re-readable feed bodies (listingText + providerFacts) in memory
// during an active run instead of writing tens of megabytes of short-lived
// SQLite overflow pages on every push() tick. Non-feed/browser cards stay
// inline in SQLite, and settle(..., keepProgress=true) materializes any
// remaining unacknowledged payloads to disk for cross-restart continuation.
const MAX_HEAVY_CARD_CACHE_BYTES = 160 * 1024 * 1024;
const heavyCardCaches = new WeakMap<JobStore, HeavyCardCache>();

function heavyCardCacheFor(store: JobStore): HeavyCardCache {
  let cache = heavyCardCaches.get(store);
  if (!cache) {
    cache = { bySearch: new Map(), totalBytes: 0 };
    heavyCardCaches.set(store, cache);
  }
  return cache;
}

function isOffloadableFeedCard(card: ListingCard): boolean {
  if (card.listingPage !== undefined || card.browserExtracted === true) {
    return false;
  }
  if (card.listingText === undefined && card.providerFacts === undefined) {
    return false;
  }
  const atsProvider = card.providerFacts?.facts?.atsProvider;
  if (typeof atsProvider === "string" && atsProvider.length > 0) {
    return true;
  }
  return (
    card.providerFacts === undefined &&
    typeof card.listingText === "string" &&
    card.listingText.length >= 512
  );
}

function estimateHeavyCardBytes(card: ListingCard): number {
  return (
    (card.listingText ? card.listingText.length : 0) +
    (card.providerFacts ? 2048 : 0)
  );
}

function setHeavyCard(
  cache: HeavyCardCache,
  searchId: string,
  sourceId: string,
  url: string,
  card: ListingCard,
  bytes: number,
): void {
  let bySource = cache.bySearch.get(searchId);
  if (!bySource) {
    bySource = new Map();
    cache.bySearch.set(searchId, bySource);
  }
  let byUrl = bySource.get(sourceId);
  if (!byUrl) {
    byUrl = new Map();
    bySource.set(sourceId, byUrl);
  }
  const previous = byUrl.get(url);
  if (previous) cache.totalBytes -= previous.bytes;
  byUrl.set(url, {
    ...(card.listingText !== undefined
      ? { listingText: card.listingText }
      : {}),
    ...(card.providerFacts !== undefined
      ? { providerFacts: card.providerFacts }
      : {}),
    bytes,
  });
  cache.totalBytes += bytes;
}

function getHeavyCard(
  cache: HeavyCardCache,
  searchId: string,
  sourceId: string,
  url: string,
): HeavyCardPayload | undefined {
  return cache.bySearch.get(searchId)?.get(sourceId)?.get(url);
}

function deleteHeavyCard(
  cache: HeavyCardCache,
  searchId: string,
  sourceId: string,
  url: string,
): void {
  const bySource = cache.bySearch.get(searchId);
  const byUrl = bySource?.get(sourceId);
  const entry = byUrl?.get(url);
  if (!entry || !byUrl || !bySource) return;
  byUrl.delete(url);
  cache.totalBytes -= entry.bytes;
  if (byUrl.size === 0) {
    bySource.delete(sourceId);
    if (bySource.size === 0) cache.bySearch.delete(searchId);
  }
}

function clearHeavySource(
  cache: HeavyCardCache,
  searchId: string,
  sourceId: string,
): void {
  const bySource = cache.bySearch.get(searchId);
  const byUrl = bySource?.get(sourceId);
  if (!byUrl || !bySource) return;
  for (const entry of byUrl.values()) cache.totalBytes -= entry.bytes;
  bySource.delete(sourceId);
  if (bySource.size === 0) cache.bySearch.delete(searchId);
}

function copyHeavySource(
  cache: HeavyCardCache,
  fromSearchId: string,
  toSearchId: string,
  sourceId: string,
  allowedUrls?: ReadonlySet<string>,
): void {
  const fromUrls = cache.bySearch.get(fromSearchId)?.get(sourceId);
  if (!fromUrls || fromUrls.size === 0) return;
  let toSources = cache.bySearch.get(toSearchId);
  if (!toSources) {
    toSources = new Map();
    cache.bySearch.set(toSearchId, toSources);
  }
  let toUrls = toSources.get(sourceId);
  if (!toUrls) {
    toUrls = new Map();
    toSources.set(sourceId, toUrls);
  }
  for (const [url, payload] of fromUrls) {
    if (allowedUrls && !allowedUrls.has(url)) continue;
    const prev = toUrls.get(url);
    if (prev) cache.totalBytes -= prev.bytes;
    toUrls.set(url, payload);
    cache.totalBytes += payload.bytes;
  }
  if (toUrls.size === 0) {
    toSources.delete(sourceId);
    if (toSources.size === 0) cache.bySearch.delete(toSearchId);
  }
}

function flushHeavySource(
  cache: HeavyCardCache,
  store: JobStore,
  searchId: string,
  sourceId: string,
): void {
  const byUrl = cache.bySearch.get(searchId)?.get(sourceId);
  if (!byUrl || byUrl.size === 0) return;
  const { sql } = store;
  store.transaction(() => {
    const rows = sql(
      `SELECT url, card_json FROM search_listing_queue
       WHERE search_id=? AND source_id=? AND completed_as IS NULL`,
    ).all(searchId, sourceId) as { url: string; card_json: string }[];
    const update = sql(
      `UPDATE search_listing_queue SET card_json=?
       WHERE search_id=? AND source_id=? AND url=? AND completed_as IS NULL`,
    );
    for (const row of rows) {
      const heavy = byUrl.get(row.url);
      if (!heavy) continue;
      const parsed = JSON.parse(row.card_json) as ListingCard & {
        nested?: boolean;
      };
      if (parsed.listingText === undefined && heavy.listingText !== undefined) {
        parsed.listingText = heavy.listingText;
      }
      if (
        parsed.providerFacts === undefined &&
        heavy.providerFacts !== undefined
      ) {
        parsed.providerFacts = heavy.providerFacts;
      }
      update.run(JSON.stringify(parsed), searchId, sourceId, row.url);
    }
  });
  clearHeavySource(cache, searchId, sourceId);
}

function serializeQueuedCard(
  card: ListingCard,
  nested: boolean | undefined,
  omitHeavy: boolean,
): string {
  if (!omitHeavy) {
    return JSON.stringify(nested === undefined ? card : { ...card, nested });
  }
  const { listingText, providerFacts, listingPage, ...thin } = card;
  void listingText;
  void providerFacts;
  void listingPage;
  return JSON.stringify(nested === undefined ? thin : { ...thin, nested });
}

export function createSearchSourcesStore(store: JobStore) {
  const { sql } = store;
  const heavyCache = heavyCardCacheFor(store);
  const navigationRows = (searchId: string, sourceId: string) =>
    sql(
      `SELECT start_url,progress_json FROM search_source_navigation
       WHERE search_id=? AND source_id=? AND start_url<>?`,
    ).all(searchId, sourceId, RATE_LIMIT_CONTINUATION_KEY) as {
      start_url: string;
      progress_json: string;
    }[];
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
  return {
    get(searchId: string, sourceId: string): JobSearchSourceRow | null {
      const row = sql(
        `SELECT ${COLUMNS} FROM search_sources WHERE search_id=? AND source_id=?`,
      ).get(searchId, sourceId) as JobSearchSourceRow | undefined;
      return row ? withMergedCount(row) : null;
    },
    plan(searchId: string, target: JobDiscoveryTarget, full: boolean): void {
      sql(`INSERT INTO search_source_queue(search_id, source_id, target_json, full)
        VALUES (?, ?, ?, ?) ON CONFLICT(search_id, source_id) DO UPDATE SET
        target_json=excluded.target_json, full=excluded.full, completed=0`).run(
        searchId,
        target.id,
        JSON.stringify(target),
        Number(full),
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
          if (history)
            this.saveNavigation(searchId, sourceId, start_url, history);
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
    clearProgress,
    clearCollection,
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
        this.copyProgress(from, to, target.id);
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
      const pages = this.pageLog(from, target.id);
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
          if (history) this.saveNavigation(to, target.id, startUrl, history);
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
        this.saveNavigation(to, target.id, startUrl, {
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
    copyProgress(from: string, to: string, sourceId: string): void {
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
    },
    scheduleRateLimitContinuation(input: {
      searchId: string;
      sourceId: string;
      pacingHost: string;
      retryAt: number;
      urls: readonly string[];
    }): {
      pacingHost: string;
      retryAt: number;
      remainingCount: number;
    } | null {
      if (!input.urls.length) return null;
      let persisted: {
        pacingHost: string;
        retryAt: number;
        remainingCount: number;
      } | null = null;
      store.transaction(() => {
        const existingRow = sql(
          `SELECT progress_json FROM search_source_navigation
           WHERE search_id=? AND source_id=? AND start_url=?`,
        ).get(input.searchId, input.sourceId, RATE_LIMIT_CONTINUATION_KEY) as
          | { progress_json: string }
          | undefined;
        let existing: StoredRateLimitContinuation | null = null;
        if (existingRow) {
          try {
            existing = JSON.parse(
              existingRow.progress_json,
            ) as StoredRateLimitContinuation;
          } catch {
            existing = null;
          }
        }
        const merged: StoredRateLimitContinuation = {
          pacingHost: input.pacingHost,
          retryAt: existing
            ? Math.max(existing.retryAt, input.retryAt)
            : input.retryAt,
          urls: [...new Set([...(existing?.urls ?? []), ...input.urls])],
        };
        sql(
          `INSERT INTO search_source_navigation(search_id, source_id, start_url, progress_json)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(search_id, source_id, start_url)
           DO UPDATE SET progress_json=excluded.progress_json`,
        ).run(
          input.searchId,
          input.sourceId,
          RATE_LIMIT_CONTINUATION_KEY,
          JSON.stringify(merged),
        );
        persisted = {
          pacingHost: merged.pacingHost,
          retryAt: merged.retryAt,
          remainingCount: merged.urls.length,
        };
      });
      return persisted;
    },
    clearRateLimitContinuation(searchId: string, sourceId: string): void {
      sql(
        `DELETE FROM search_source_navigation
         WHERE search_id=? AND source_id=? AND start_url=?`,
      ).run(searchId, sourceId, RATE_LIMIT_CONTINUATION_KEY);
    },
    pendingRateLimitContinuations(): PendingRateLimitContinuation[] {
      const rows = sql(
        `SELECT n.search_id, n.source_id, n.progress_json, q.target_json
         FROM search_source_navigation n
         JOIN search_source_queue q
           ON q.search_id = n.search_id AND q.source_id = n.source_id
         JOIN search_sources s
           ON s.search_id = n.search_id AND s.source_id = n.source_id
         WHERE n.start_url = ?
           AND s.state = 'partial'
           AND EXISTS (
             SELECT 1 FROM search_listing_queue lq
             WHERE lq.search_id = n.search_id
               AND lq.source_id = n.source_id
               AND lq.completed_as IS NULL
           )`,
      ).all(RATE_LIMIT_CONTINUATION_KEY) as {
        search_id: string;
        source_id: string;
        progress_json: string;
        target_json: string;
      }[];
      const items: PendingRateLimitContinuation[] = [];
      for (const row of rows) {
        try {
          const record = JSON.parse(
            row.progress_json,
          ) as StoredRateLimitContinuation;
          if (
            !record ||
            typeof record.retryAt !== "number" ||
            !Number.isFinite(record.retryAt) ||
            !Array.isArray(record.urls)
          )
            continue;
          items.push({
            searchId: row.search_id,
            sourceId: row.source_id,
            target: JobDiscoveryTargetSchema.parse(JSON.parse(row.target_json)),
            pacingHost: record.pacingHost,
            retryAt: record.retryAt,
            urls: record.urls,
          });
        } catch {
          // Ignore malformed continuation rows.
        }
      }
      return items.sort((a, b) => a.retryAt - b.retryAt);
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
          else this.clearRateLimitContinuation(row.search_id, row.source_id);
        }
      });
    },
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
     * Plans every failed source for another attempt, as a resume does.
     * Already-settled partial and needs_you sources stay settled so restart
     * does not redo them; they remain available for explicit keepReading.
     * Returns how many were settled before.
     */
    retryFailed(searchId: string): number {
      return Number(
        sql(`UPDATE search_source_queue SET completed=0
        WHERE search_id=? AND completed=1 AND failure IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM search_sources
            WHERE search_sources.search_id = search_source_queue.search_id
              AND search_sources.source_id = search_source_queue.source_id
              AND search_sources.state = 'failed'
          )`).run(searchId).changes,
      );
    },
    planned(searchId: string): boolean {
      return Boolean(
        sql("SELECT 1 FROM search_source_queue WHERE search_id=? LIMIT 1").get(
          searchId,
        ),
      );
    },
    pending(searchId: string): { target: JobDiscoveryTarget; full: boolean }[] {
      const rows = sql(
        "SELECT target_json, full FROM search_source_queue WHERE search_id=? AND completed=0 ORDER BY rowid",
      ).all(searchId) as { target_json: string; full: number }[];
      return rows.map((row) => ({
        target: JobDiscoveryTargetSchema.parse(JSON.parse(row.target_json)),
        full: Boolean(row.full),
      }));
    },
    /** Restore distinct sightings even after a completed site's queue was cleared. */
    knownSightings(searchId: string): number[] {
      return (
        sql(
          "SELECT id FROM jobs WHERE last_seen_by=? AND found_by IS NOT ?",
        ).all(searchId, searchId) as { id: number }[]
      ).map((row) => row.id);
    },
    /** Known cards can skip saveFoundJobs. Keep their sighting after the
     * source queue is cleared, without touching the original found_by. */
    recordKnownSightings(searchId: string, ids: readonly number[]): void {
      if (!ids.length) return;
      sql(`UPDATE jobs SET last_seen_by = ?, seen_at = max(seen_at, ?)
           WHERE id IN (SELECT value FROM json_each(?)) AND last_seen_by IS NOT ?`).run(
        searchId,
        Date.now(),
        JSON.stringify(ids),
        searchId,
      );
    },
    cardUrls(searchId: string, sourceId: string): string[] {
      return (
        sql(
          "SELECT url FROM search_listing_queue WHERE search_id=? AND source_id=? ORDER BY id",
        ).all(searchId, sourceId) as { url: string }[]
      ).map((row) => row.url);
    },
    cardOutcomes(searchId: string, sourceId: string) {
      return sql(
        `SELECT completed_as AS outcome, count(*) AS total FROM search_listing_queue
         WHERE search_id=? AND source_id=? AND completed_as IS NOT NULL GROUP BY completed_as`,
      ).all(searchId, sourceId) as { outcome: CardOutcome; total: number }[];
    },
    deferredBrowserUrls(searchId: string, sourceId: string): string[] {
      const rows = sql(
        `SELECT url FROM search_listing_queue
         WHERE search_id=? AND source_id=? AND completed_as IS NULL AND browser_read=1`,
      ).all(searchId, sourceId) as { url: string }[];
      return rows.map((row) => row.url);
    },
    deferBrowserReads(searchId: string, cards: readonly ListingCard[]): void {
      const defer = sql(
        `UPDATE search_listing_queue SET browser_read=1
         WHERE search_id=? AND source_id=? AND url=? AND completed_as IS NULL`,
      );
      store.transaction(() => {
        for (const card of cards) defer.run(searchId, card.sourceId, card.url);
      });
    },
    acknowledgeCards(
      searchId: string,
      cards: readonly { card: ListingCard; outcome: CardOutcome }[],
    ): void {
      if (!cards.length) return;
      const acknowledge = sql(
        `UPDATE search_listing_queue SET leased=0, completed_as=?, card_json='{}'
         WHERE search_id=? AND source_id=? AND url=? AND completed_as IS NULL`,
      );
      for (const { card, outcome } of cards) {
        acknowledge.run(outcome, searchId, card.sourceId, card.url);
        deleteHeavyCard(heavyCache, searchId, card.sourceId, card.url);
      }
    },
    /**
     * The index pages this search has finished on one source. A restarted
     * process reads it back, so those pages are not fetched again.
     */
    pageLog(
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
    },
    directories(searchId: string, target: JobDiscoveryTarget) {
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
    },
    hasUnfinishedDirectory(
      searchId: string,
      target: JobDiscoveryTarget,
    ): boolean {
      return this.directories(searchId, target).some((row) => !row.complete);
    },
    restoredCards(searchId: string, sourceId: string) {
      return sql(
        `SELECT url, completed_as IS NULL AS pending, json_extract(card_json,'$.nested') AS nested
         FROM search_listing_queue WHERE search_id=? AND source_id=? ORDER BY id`,
      ).all(searchId, sourceId) as {
        url: string;
        pending: number;
        nested: number | null;
      }[];
    },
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
    saveNavigation(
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
    },
    cardQueue(searchId: string, isNested?: (card: ListingCard) => boolean) {
      if (heavyCache.bySearch.size > 16) {
        const live = new Set(
          (sql("SELECT id FROM searches").all() as { id: string }[]).map(
            (row) => row.id,
          ),
        );
        for (const cachedId of [...heavyCache.bySearch.keys()]) {
          if (cachedId === searchId || live.has(cachedId)) continue;
          const bySource = heavyCache.bySearch.get(cachedId);
          if (bySource) {
            for (const byUrl of bySource.values()) {
              for (const entry of byUrl.values()) {
                heavyCache.totalBytes -= entry.bytes;
              }
            }
            heavyCache.bySearch.delete(cachedId);
          }
        }
      }
      // A new process owns no old in-flight wave. Completed addresses stay
      // until source settlement so re-collection cannot enqueue them again.
      sql(
        "UPDATE search_listing_queue SET leased=0 WHERE search_id=? AND leased<>0",
      ).run(searchId);
      const pending = new Map(
        (
          sql(
            "SELECT source_id, count(*) AS n FROM search_listing_queue WHERE search_id=? AND completed_as IS NULL GROUP BY source_id ORDER BY min(id)",
          ).all(searchId) as { source_id: string; n: number }[]
        ).map((row) => [row.source_id, row.n]),
      );
      const insertOne = sql(INSERT_QUEUED_CARD_SQL);
      const insertBatch = sql(INSERT_QUEUED_CARD_BATCH_SQL);
      const leaseBatch = sql(
        `UPDATE search_listing_queue SET leased=1
         WHERE id IN (
           SELECT id FROM search_listing_queue
           WHERE search_id=? AND source_id=? AND leased=0 AND completed_as IS NULL
           ORDER BY id LIMIT ?
         )
         RETURNING id, url, card_json`,
      );
      // -1 reserves restored rows while a fresh inventory is in flight.
      // New arrivals (0) still stream, and leased reads (1) stay untouched.
      // A restart releases both reservations and leases above.
      const reserve = (sourceId: string, hold: boolean) => {
        const count = Number(
          sql(
            "UPDATE search_listing_queue SET leased=? WHERE search_id=? AND source_id=? AND leased=? AND completed_as IS NULL",
          ).run(hold ? -1 : 0, searchId, sourceId, hold ? 0 : -1).changes,
        );
        const left = (pending.get(sourceId) ?? 0) + (hold ? -count : count);
        if (left > 0) pending.set(sourceId, left);
        else pending.delete(sourceId);
      };
      const pushSingle = (card: ListingCard): void => {
        const nested = isNested ? isNested(card) : undefined;
        const estBytes = isOffloadableFeedCard(card)
          ? estimateHeavyCardBytes(card)
          : 0;
        const omitHeavy =
          estBytes > 0 &&
          heavyCache.totalBytes + estBytes <= MAX_HEAVY_CARD_CACHE_BYTES;
        const inserted = insertOne.run(
          searchId,
          card.sourceId,
          card.url,
          serializeQueuedCard(card, nested, omitHeavy),
        );
        if (Number(inserted.changes) > 0) {
          pending.set(card.sourceId, (pending.get(card.sourceId) ?? 0) + 1);
          if (omitHeavy) {
            setHeavyCard(
              heavyCache,
              searchId,
              card.sourceId,
              card.url,
              card,
              estBytes,
            );
          }
        }
      };
      return {
        // A settled source can be retried while other sites or Fit are
        // still running. Its failed reads are leased by the previous attempt.
        reopen(sourceId: string) {
          sql(
            "UPDATE search_listing_queue SET leased=0 WHERE search_id=? AND source_id=? AND leased<>0 AND completed_as IS NULL",
          ).run(searchId, sourceId);
          // The site may also have been edited since restart, invalidating
          // queued listings that were counted when this queue was created.
          const { count } = sql(
            "SELECT count(*) AS count FROM search_listing_queue WHERE search_id=? AND source_id=? AND completed_as IS NULL",
          ).get(searchId, sourceId) as { count: number };
          if (count) pending.set(sourceId, count);
          else pending.delete(sourceId);
        },
        hold: (sourceId: string) => reserve(sourceId, true),
        release: (sourceId: string) => reserve(sourceId, false),
        push(cards: readonly ListingCard[]): void {
          if (cards.length === 0) return;
          if (cards.length === 1) {
            pushSingle(cards[0]!);
            return;
          }
          store.transaction(() => {
            let offset = 0;
            while (offset + CARD_PUSH_BATCH_SIZE <= cards.length) {
              const params = new Array<string>(CARD_PUSH_BATCH_SIZE * 4);
              const offloaded = new Map<
                string,
                { card: ListingCard; bytes: number }
              >();
              let plannedBytes = heavyCache.totalBytes;
              for (let j = 0; j < CARD_PUSH_BATCH_SIZE; j++) {
                const card = cards[offset + j]!;
                const nested = isNested ? isNested(card) : undefined;
                const estBytes = isOffloadableFeedCard(card)
                  ? estimateHeavyCardBytes(card)
                  : 0;
                const omitHeavy =
                  estBytes > 0 &&
                  plannedBytes + estBytes <= MAX_HEAVY_CARD_CACHE_BYTES;
                if (omitHeavy) {
                  const key = `${card.sourceId}\0${card.url}`;
                  if (!offloaded.has(key)) {
                    offloaded.set(key, { card, bytes: estBytes });
                    plannedBytes += estBytes;
                  }
                }
                const base = j * 4;
                params[base] = searchId;
                params[base + 1] = card.sourceId;
                params[base + 2] = card.url;
                params[base + 3] = serializeQueuedCard(card, nested, omitHeavy);
              }
              const inserted = insertBatch.all(...params) as {
                source_id: string;
                url: string;
              }[];
              for (const row of inserted) {
                pending.set(
                  row.source_id,
                  (pending.get(row.source_id) ?? 0) + 1,
                );
                const heavy = offloaded.get(`${row.source_id}\0${row.url}`);
                if (heavy) {
                  setHeavyCard(
                    heavyCache,
                    searchId,
                    row.source_id,
                    row.url,
                    heavy.card,
                    heavy.bytes,
                  );
                }
              }
              offset += CARD_PUSH_BATCH_SIZE;
            }
            for (; offset < cards.length; offset++) {
              pushSingle(cards[offset]!);
            }
          });
        },
        counts(): [string, number][] {
          return [...pending];
        },
        take(sourceId: string, size: number): ListingCard[] {
          if (size <= 0) return [];
          const rows = leaseBatch.all(searchId, sourceId, size) as {
            id: number;
            url: string;
            card_json: string;
          }[];
          if (rows.length > 1) rows.sort((a, b) => a.id - b.id);
          const left = (pending.get(sourceId) ?? 0) - rows.length;
          if (left > 0) pending.set(sourceId, left);
          else pending.delete(sourceId);
          return rows.map((row) => {
            const card = JSON.parse(row.card_json) as ListingCard & {
              nested?: boolean;
            };
            delete card.nested;
            const heavy = getHeavyCard(heavyCache, searchId, sourceId, row.url);
            if (heavy) {
              if (
                card.listingText === undefined &&
                heavy.listingText !== undefined
              ) {
                card.listingText = heavy.listingText;
              }
              if (
                card.providerFacts === undefined &&
                heavy.providerFacts !== undefined
              ) {
                card.providerFacts = heavy.providerFacts;
              }
            }
            return card;
          });
        },
        complete(): void {
          // Screening and deferred detail reads acknowledge each card, as
          // finishing a screening wave alone does not complete its reads.
        },
        drop(sourceId: string, urls: readonly string[]): string[] {
          if (!urls.length) return [];
          return store.transaction(() => {
            const remove = sql(
              "DELETE FROM search_listing_queue WHERE search_id=? AND source_id=? AND url=? AND leased<=0 AND completed_as IS NULL RETURNING leased",
            );
            let left = pending.get(sourceId) ?? 0;
            const removed = urls.filter((url) => {
              const row = remove.get(searchId, sourceId, url) as
                | { leased: number }
                | undefined;
              if (row) {
                if (row.leased === 0) left--;
                deleteHeavyCard(heavyCache, searchId, sourceId, url);
              }
              return Boolean(row);
            });
            if (left > 0) pending.set(sourceId, left);
            else pending.delete(sourceId);
            return removed;
          });
        },
      };
    },
    put(searchId: string, row: JobSearchSourceRow): void {
      sql(`INSERT INTO search_sources(search_id, source_id, label, url, state, lane, phase, cards, related, unrelated, seen, failed_reads, full_reads, partial_reads, found, added, merged, hidden, message)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(search_id,source_id) DO UPDATE SET label=excluded.label, url=excluded.url, state=excluded.state, lane=excluded.lane, phase=excluded.phase,
        cards=excluded.cards, related=excluded.related, unrelated=excluded.unrelated, seen=excluded.seen, failed_reads=excluded.failed_reads,
        full_reads=excluded.full_reads, partial_reads=excluded.partial_reads,
        found=excluded.found, added=excluded.added, merged=excluded.merged, hidden=excluded.hidden, message=excluded.message
        WHERE label IS NOT excluded.label OR url IS NOT excluded.url OR state IS NOT excluded.state OR lane IS NOT excluded.lane OR phase IS NOT excluded.phase
          OR cards IS NOT excluded.cards OR related IS NOT excluded.related OR unrelated IS NOT excluded.unrelated OR seen IS NOT excluded.seen
          OR failed_reads IS NOT excluded.failed_reads OR full_reads IS NOT excluded.full_reads OR partial_reads IS NOT excluded.partial_reads
          OR found IS NOT excluded.found OR added IS NOT excluded.added OR merged IS NOT excluded.merged OR hidden IS NOT excluded.hidden
          OR message IS NOT excluded.message`).run(
        searchId,
        row.sourceId,
        row.label,
        row.url,
        row.state,
        row.lane,
        row.phase,
        row.cards,
        row.related,
        row.unrelated,
        row.seen,
        row.failedReads,
        row.fullReads ?? null,
        row.partialReads ?? null,
        row.found,
        row.added,
        row.merged ?? null,
        row.hidden,
        row.message,
      );
    },
    list(input: JobSearchSourceQuery): JobSearchSourcePage {
      const q = JobSearchSourceQuerySchema.parse(input);
      const searchId = q.searchId ?? store.searches.latest()?.id ?? "";
      const pattern = `%${q.text.replace(/[\\%_]/gu, "\\$&")}%`;
      const where = `search_id = ? AND (? IS NULL OR state = ?) AND (label LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\')`;
      const args = [searchId, q.state, q.state, pattern, pattern];
      const overview = sql(
        `SELECT COUNT(*) AS sites, COALESCE(SUM(added), 0) AS newJobs,
          COUNT(*) FILTER (WHERE ${outcomeConditions.added}) AS addingSites,
          COUNT(*) FILTER (WHERE ${unfinished}) AS unfinishedSites,
          COUNT(*) FILTER (WHERE added = 0 AND (seen > 0 OR merged > 0)) AS seenWithoutAdditions
         FROM search_sources WHERE ${where}`,
      ).get(...args) as NonNullable<JobSearchSourcePage["overview"]>;
      const condition = q.outcome ? outcomeConditions[q.outcome] : "1";
      const total =
        q.outcome === "added"
          ? overview.addingSites
          : q.outcome === "no_additions"
            ? overview.sites - overview.addingSites
            : q.outcome === "unfinished"
              ? overview.unfinishedSites
              : overview.sites;
      const records = sql(
        `SELECT id, ${COLUMNS} FROM search_sources WHERE ${where} AND ${condition} AND id > ? ORDER BY id LIMIT ?`,
      ).all(...args, q.after, q.limit + 1) as (JobSearchSourceRow & {
        id: number;
      })[];
      const visible = records.slice(0, q.limit);
      return {
        rows: visible.map(({ id, ...row }) => {
          void id;
          return withMergedCount(row);
        }),
        nextCursor: records.length > q.limit ? visible.at(-1)!.id : null,
        total,
        overview,
      };
    },
    /** Only unfinished sites; completed and person-blocked sites require no automatic retry. */
    unfinishedIds(searchId: string): string[] {
      return (
        sql(
          `SELECT source_id FROM (
             SELECT source_id, 0 AS grp, id AS ord
             FROM search_sources
             WHERE search_id = ? AND ${unfinished}
             UNION ALL
             SELECT q.source_id, 1 AS grp, q.rowid AS ord
             FROM search_source_queue q
             WHERE q.search_id = ? AND q.completed = 0
               AND NOT EXISTS (
                 SELECT 1 FROM search_sources s
                 WHERE s.search_id = q.search_id AND s.source_id = q.source_id
               )
           ) ORDER BY grp, ord`,
        ).all(searchId, searchId) as { source_id: string }[]
      ).map((row) => row.source_id);
    },
    compact(searchId: string): {
      sources: JobSearchSourceRow[];
      progress: JobSearchProgress;
    } {
      const sources = sql(
        `SELECT ${COLUMNS} FROM search_sources WHERE search_id = ? AND state = 'searching' ORDER BY id LIMIT 3`,
      ).all(searchId) as JobSearchSourceRow[];
      const rows = sql(
        `SELECT state, phase, count(*) AS n FROM search_sources WHERE search_id = ? GROUP BY state, phase`,
      ).all(searchId) as { state: string; phase: string | null; n: number }[];
      let stopped = 0;
      const progress: JobSearchProgress = {
        httpQueued: 0,
        httpActive: 0,
        browserQueued: 0,
        browserActive: 0,
        processing: 0,
        fitQueued: 0,
        fitActive: 0,
        needsYou: 0,
        failed: 0,
        partial: 0,
      };
      for (const row of rows) {
        if (row.state === "waiting") {
          if (row.phase === "browser") progress.browserQueued += row.n;
          else progress.httpQueued += row.n;
        }
        if (row.state === "searching") {
          if (row.phase === "http") progress.httpActive += row.n;
          else if (row.phase === "browser") progress.browserActive += row.n;
          else progress.processing += row.n;
        }
        if (row.state === "needs_you") progress.needsYou += row.n;
        if (row.state === "failed") progress.failed += row.n;
        if (row.state === "partial") progress.partial += row.n;
        if (row.state === "stopped") stopped += row.n;
      }
      if (stopped > 0) progress.stopped = stopped;
      return { sources, progress };
    },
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
