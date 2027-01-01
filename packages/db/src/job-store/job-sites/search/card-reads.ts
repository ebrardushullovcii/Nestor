import {
  JobDiscoveryTargetSchema,
  type JobDiscoveryTarget,
  type ListingCard,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import type { heavyCardCacheFor } from "./heavy-cards";
import { deleteHeavyCard } from "./heavy-cards";

type CardOutcome =
  | "related"
  | "related_full"
  | "unrelated"
  | "seen"
  | "removed"
  | "related_removed"
  | "outside_window";

/** The cards a search saw on a site and what became of them. */
export function createCardReads(
  store: JobStore,
  { heavyCache }: { heavyCache: ReturnType<typeof heavyCardCacheFor> },
) {
  const { sql } = store;

  return {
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
  };
}
