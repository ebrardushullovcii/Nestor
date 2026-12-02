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
} from "@nestor/contracts";
import type { JobStore } from "./job-store";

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
export function createSearchSourcesStore(store: JobStore) {
  const { sql } = store;
  /** Drops a source's queued cards and where its collection had got to. */
  const clearProgress = (searchId: string, sourceId: string): void => {
    for (const table of [
      "search_listing_queue",
      "search_source_pages",
      "search_source_navigation",
    ])
      sql(`DELETE FROM ${table} WHERE search_id=? AND source_id=?`).run(
        searchId,
        sourceId,
      );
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
      if (!keepProgress) clearProgress(searchId, sourceId);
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
        // Retire continuation markers whose pending cards already settled or
        // whose source was taken over by the latest search (after copyProgress).
        sql(
          `DELETE FROM search_source_navigation
           WHERE start_url = ? AND search_id <> ?
             AND (
               NOT EXISTS (
                 SELECT 1 FROM search_listing_queue q
                 WHERE q.search_id = search_source_navigation.search_id
                   AND q.source_id = search_source_navigation.source_id
                   AND q.completed_as IS NULL
               )
               OR EXISTS (
                 SELECT 1 FROM search_source_queue newer
                 WHERE newer.search_id = ?
                   AND newer.source_id = search_source_navigation.source_id
               )
             )`,
        ).run(RATE_LIMIT_CONTINUATION_KEY, latestSearchId, latestSearchId);
        const activeContinuations = sql(
          `SELECT search_id, source_id FROM search_source_navigation
           WHERE start_url = ? AND search_id <> ?`,
        ).all(RATE_LIMIT_CONTINUATION_KEY, latestSearchId) as {
          search_id: string;
          source_id: string;
        }[];
        const protectedSources = new Set(
          activeContinuations.map(
            (row) => `${row.search_id}\n${row.source_id}`,
          ),
        );
        for (const table of [
          "search_listing_queue",
          "search_source_pages",
          "search_source_navigation",
        ]) {
          if (protectedSources.size === 0) {
            sql(
              `DELETE FROM ${table} WHERE search_id IN (
                SELECT id FROM searches WHERE id<>? AND state<>'running'
              )`,
            ).run(latestSearchId);
          } else {
            const pairs = sql(
              `SELECT DISTINCT t.search_id, t.source_id FROM ${table} t
               JOIN searches s ON s.id = t.search_id
               WHERE s.id <> ? AND s.state <> 'running'`,
            ).all(latestSearchId) as {
              search_id: string;
              source_id: string;
            }[];
            const del = sql(
              `DELETE FROM ${table} WHERE search_id=? AND source_id=?`,
            );
            for (const pair of pairs) {
              if (!protectedSources.has(`${pair.search_id}\n${pair.source_id}`))
                del.run(pair.search_id, pair.source_id);
            }
          }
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
      const acknowledge = sql(
        `UPDATE search_listing_queue SET leased=0, completed_as=?, card_json='{}'
         WHERE search_id=? AND source_id=? AND url=? AND completed_as IS NULL`,
      );
      for (const { card, outcome } of cards)
        acknowledge.run(outcome, searchId, card.sourceId, card.url);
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
    /** Where a browser collection that started at startUrl had got to. */
    navigation(
      searchId: string,
      sourceId: string,
      startUrl: string,
    ): SourceNavigationProgress | null {
      const row = sql(
        "SELECT progress_json FROM search_source_navigation WHERE search_id=? AND source_id=? AND start_url=?",
      ).get(searchId, sourceId, startUrl) as
        | { progress_json: string }
        | undefined;
      return row
        ? (JSON.parse(row.progress_json) as SourceNavigationProgress)
        : null;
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
    cardQueue(searchId: string) {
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
      return {
        push(cards: readonly ListingCard[]): void {
          store.transaction(() => {
            for (const card of cards) {
              const inserted =
                sql(`INSERT INTO search_listing_queue(search_id,source_id,url,card_json)
              VALUES (?,?,?,?) ON CONFLICT(search_id,source_id,url) DO NOTHING`).run(
                  searchId,
                  card.sourceId,
                  card.url,
                  JSON.stringify(card),
                );
              if (Number(inserted.changes) > 0)
                pending.set(
                  card.sourceId,
                  (pending.get(card.sourceId) ?? 0) + 1,
                );
            }
          });
        },
        counts(): [string, number][] {
          return [...pending];
        },
        take(sourceId: string, size: number): ListingCard[] {
          return store.transaction(() => {
            const rows = sql(
              "SELECT id, card_json FROM search_listing_queue WHERE search_id=? AND source_id=? AND leased=0 AND completed_as IS NULL ORDER BY id LIMIT ?",
            ).all(searchId, sourceId, size) as {
              id: number;
              card_json: string;
            }[];
            for (const row of rows)
              sql("UPDATE search_listing_queue SET leased=1 WHERE id=?").run(
                row.id,
              );
            const left = (pending.get(sourceId) ?? 0) - rows.length;
            if (left > 0) pending.set(sourceId, left);
            else pending.delete(sourceId);
            return rows.map((row) => JSON.parse(row.card_json) as ListingCard);
          });
        },
        complete(): void {
          // Screening and deferred detail reads acknowledge each card, as
          // finishing a screening wave alone does not complete its reads.
        },
        drop(sourceId: string, urls: readonly string[]): string[] {
          return store.transaction(() => {
            const removed = urls.filter(
              (url) =>
                Number(
                  sql(
                    "DELETE FROM search_listing_queue WHERE search_id=? AND source_id=? AND url=? AND leased=0 AND completed_as IS NULL",
                  ).run(searchId, sourceId, url).changes,
                ) > 0,
            );
            const left = (pending.get(sourceId) ?? 0) - removed.length;
            if (left > 0) pending.set(sourceId, left);
            else pending.delete(sourceId);
            return removed;
          });
        },
      };
    },
    put(searchId: string, row: JobSearchSourceRow): void {
      store.transaction(() => {
        sql(`INSERT INTO search_sources(search_id, source_id, label, url, state, lane, phase, cards, related, unrelated, seen, failed_reads, full_reads, partial_reads, found, added, merged, hidden, message)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(search_id,source_id) DO UPDATE SET label=excluded.label, url=excluded.url, state=excluded.state, lane=excluded.lane, phase=excluded.phase,
        cards=excluded.cards, related=excluded.related, unrelated=excluded.unrelated, seen=excluded.seen, failed_reads=excluded.failed_reads,
        full_reads=excluded.full_reads, partial_reads=excluded.partial_reads,
        found=excluded.found, added=excluded.added, merged=excluded.merged, hidden=excluded.hidden, message=excluded.message`).run(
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
      });
    },
    list(input: JobSearchSourceQuery): JobSearchSourcePage {
      const q = JobSearchSourceQuerySchema.parse(input);
      const searchId = q.searchId ?? store.searches.latest()?.id ?? "";
      const pattern = `%${q.text.replace(/[\\%_]/gu, "\\$&")}%`;
      const where = `search_id = ? AND (? IS NULL OR state = ?) AND (label LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\')`;
      const args = [searchId, q.state, q.state, pattern, pattern];
      const total = (
        sql(`SELECT count(*) AS n FROM search_sources WHERE ${where}`).get(
          ...args,
        ) as { n: number }
      ).n;
      const records = sql(
        `SELECT id, ${COLUMNS} FROM search_sources WHERE ${where} AND id > ? ORDER BY id LIMIT ?`,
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
      };
    },
    /** Only unfinished sites; completed and person-blocked sites require no automatic retry. */
    unfinishedIds(searchId: string): string[] {
      return (
        sql(
          "SELECT source_id FROM search_sources WHERE search_id = ? AND state IN ('partial', 'failed', 'stopped') ORDER BY id",
        ).all(searchId) as { source_id: string }[]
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
      const progress = {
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
      }
      return { sources, progress };
    },
  };
}
