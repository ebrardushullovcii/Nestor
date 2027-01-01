import type { ListingCard } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import type { heavyCardCacheFor } from "./heavy-cards";
import {
  MAX_HEAVY_CARD_CACHE_BYTES,
  isOffloadableFeedCard,
  estimateHeavyCardBytes,
  setHeavyCard,
  getHeavyCard,
  deleteHeavyCard,
  serializeQueuedCard,
} from "./heavy-cards";

const CARD_PUSH_BATCH_SIZE = 25;

const CARD_PUSH_BATCH_PLACEHOLDERS = Array.from(
  { length: CARD_PUSH_BATCH_SIZE },
  () => "(?,?,?,?)",
).join(",");

const INSERT_QUEUED_CARD_SQL = `INSERT INTO search_listing_queue(search_id,source_id,url,card_json)
  VALUES (?,?,?,?) ON CONFLICT(search_id,source_id,url) DO NOTHING`;

const INSERT_QUEUED_CARD_BATCH_SQL = `INSERT INTO search_listing_queue(search_id,source_id,url,card_json)
  VALUES ${CARD_PUSH_BATCH_PLACEHOLDERS} ON CONFLICT(search_id,source_id,url) DO NOTHING RETURNING source_id, url`;

/** The cards still to be read, saved so a restart goes on from there. */
export function createCardQueue(
  store: JobStore,
  { heavyCache }: { heavyCache: ReturnType<typeof heavyCardCacheFor> },
) {
  const { sql } = store;

  return {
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
  };
}
