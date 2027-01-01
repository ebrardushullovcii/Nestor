import type { ListingCard } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";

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
export const MAX_HEAVY_CARD_CACHE_BYTES = 160 * 1024 * 1024;

const heavyCardCaches = new WeakMap<JobStore, HeavyCardCache>();

export function heavyCardCacheFor(store: JobStore): HeavyCardCache {
  let cache = heavyCardCaches.get(store);
  if (!cache) {
    cache = { bySearch: new Map(), totalBytes: 0 };
    heavyCardCaches.set(store, cache);
  }
  return cache;
}

export function isOffloadableFeedCard(card: ListingCard): boolean {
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

export function estimateHeavyCardBytes(card: ListingCard): number {
  return (
    (card.listingText ? card.listingText.length : 0) +
    (card.providerFacts ? 2048 : 0)
  );
}

export function setHeavyCard(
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

export function getHeavyCard(
  cache: HeavyCardCache,
  searchId: string,
  sourceId: string,
  url: string,
): HeavyCardPayload | undefined {
  return cache.bySearch.get(searchId)?.get(sourceId)?.get(url);
}

export function deleteHeavyCard(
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

export function clearHeavySource(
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

export function copyHeavySource(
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

export function flushHeavySource(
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

export function serializeQueuedCard(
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
