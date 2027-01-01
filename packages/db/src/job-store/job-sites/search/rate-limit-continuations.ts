import {
  JobDiscoveryTargetSchema,
  type JobDiscoveryTarget,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { RATE_LIMIT_CONTINUATION_KEY } from "./source-navigation";

interface StoredRateLimitContinuation {
  pacingHost: string;
  retryAt: number;
  urls: string[];
}

/** @public Named in the store's own type. */
export interface PendingRateLimitContinuation {
  searchId: string;
  sourceId: string;
  target: JobDiscoveryTarget;
  pacingHost: string;
  retryAt: number;
  urls: string[];
}

/** Sites that asked us to wait, and when to go on. */
export function createRateLimitContinuations(store: JobStore) {
  const { sql } = store;

  function clearRateLimitContinuation(
    searchId: string,
    sourceId: string,
  ): void {
    sql(
      `DELETE FROM search_source_navigation
         WHERE search_id=? AND source_id=? AND start_url=?`,
    ).run(searchId, sourceId, RATE_LIMIT_CONTINUATION_KEY);
  }

  return {
    clearRateLimitContinuation,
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
  };
}
