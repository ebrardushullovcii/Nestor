import {
  type JobDiscoveryTarget,
  JobSearchSourceQuerySchema,
  type JobSearchSourceQuery,
  type JobSearchSourcePage,
  type JobSearchSourceRow,
  type JobSearchProgress,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";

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

/** The list of sites in one search. */
export function createSourceRows(store: JobStore) {
  const { sql } = store;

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
    planned(searchId: string): boolean {
      return Boolean(
        sql("SELECT 1 FROM search_source_queue WHERE search_id=? LIMIT 1").get(
          searchId,
        ),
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
