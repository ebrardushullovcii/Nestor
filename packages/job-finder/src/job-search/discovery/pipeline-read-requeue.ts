import type { ListingCard, ReadListingResult } from "@nestor/contracts";
import { traceEvent } from "@nestor/core/run-trace";
import type {
  ListingReadQueue,
  NoteMissingSource,
  PipelineInput,
} from "./pipeline-context";
import { type SourceWork } from "../run/source-work";

/** One deferred requeue pass in the same run after unrelated hosts advance. */
const MAX_RATE_LIMIT_REQUEUE_PASSES = 1;
const DEFAULT_RATE_LIMIT_CONTINUATION_MS = 60_000;
function formatRetryWait(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds % 3_600 === 0) return `${seconds / 3_600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  if (seconds > 3_600) {
    const hours = Math.floor(seconds / 3_600);
    const minutes = Math.ceil((seconds % 3_600) / 60);
    return `${hours}h ${minutes}m`;
  }
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

const fullReadUrlsOf = (result: ReadListingResult) => {
  const full = new Set<string>();
  for (const job of result.jobs) {
    if (job.facts?.fullListingRead !== true) continue;
    full.add(`${job.sourceId}\n${job.url}`);
    if (job.listingCardEvidence)
      full.add(`${job.sourceId}\n${job.listingCardEvidence.url}`);
    for (const alt of job.alternateUrls ?? [])
      full.add(`${job.sourceId}\n${alt}`);
  }
  return full;
};

export function createPipelineReadRequeue(
  input: Pick<PipelineInput, "sources" | "onPersistentRateLimit">,
  noteMissingSource: NoteMissingSource,
) {
  const { sources } = input;
  const rateLimitRequeueAttempts = new Map<string, number>();
  const deferredRateLimited = new Map<
    string,
    { card: ListingCard; lane: "http" | "browser" }
  >();
  /**
   * Set aside HTTP 429 rate-limited cards for a later pass in the same run
   * instead of dropping them as terminal failures or blocking unrelated hosts.
   * Cards that remain rate-limited after the deferred pass settle cleanly while
   * staying unacknowledged in the durable queue.
   */
  const splitRateLimited = (
    cards: readonly ListingCard[],
    result: ReadListingResult,
    lane: "http" | "browser",
  ) => {
    const fullReads = fullReadUrlsOf(result);
    const failuresByUrl = new Map(
      result.failures.map((failure) => [failure.url, failure]),
    );
    const requeuedUrls = new Set<string>();
    const persistedRateLimits = new Map<
      string,
      { pacingHost: string; retryAfterMs: number }
    >();
    const settledFailures: ReadListingResult["failures"] = [];
    for (const card of cards) {
      const key = `${card.sourceId}\n${card.url}`;
      const failure = fullReads.has(key)
        ? undefined
        : failuresByUrl.get(card.url);
      if (!failure?.rateLimited) continue;
      const attempts = rateLimitRequeueAttempts.get(key) ?? 0;
      if (attempts < MAX_RATE_LIMIT_REQUEUE_PASSES) {
        requeuedUrls.add(card.url);
        deferredRateLimited.set(key, { card, lane });
      } else {
        persistRateLimit(card, failure, persistedRateLimits);
      }
    }
    for (const failure of result.failures) {
      if (requeuedUrls.has(failure.url)) continue;
      if (failure.rateLimited) {
        const meta = persistedRateLimits.get(failure.url);
        const pacingHost =
          meta?.pacingHost ??
          failure.pacingHost ??
          URL.parse(failure.url)?.hostname ??
          "host";
        const retryAfterMs =
          meta?.retryAfterMs ??
          Math.max(
            0,
            failure.retryAfterMs ?? DEFAULT_RATE_LIMIT_CONTINUATION_MS,
          );
        const reason = input.onPersistentRateLimit
          ? `Host ${pacingHost} remained rate-limited after in-run requeue; scheduled for durable continuation after ${formatRetryWait(retryAfterMs)} (or manual Keep reading) (${failure.reason})`
          : `Host ${pacingHost} remained rate-limited after in-run requeue; unacknowledged listing kept for Keep reading (${failure.reason})`;
        settledFailures.push({ ...failure, reason });
      } else {
        settledFailures.push(failure);
      }
    }
    return {
      requeuedUrls,
      settledFailures,
    };
  };

  function persistRateLimit(
    card: ListingCard,
    failure: ReadListingResult["failures"][number],
    persistedRateLimits: Map<
      string,
      { pacingHost: string; retryAfterMs: number }
    >,
  ) {
    const source = sources.get(card.sourceId);
    const retryAfterMs = Math.max(
      0,
      failure.retryAfterMs ?? DEFAULT_RATE_LIMIT_CONTINUATION_MS,
    );
    const pacingHost =
      failure.pacingHost ??
      URL.parse(card.url)?.hostname ??
      (source ? URL.parse(source.target.startingUrl)?.hostname : undefined) ??
      "host";
    persistedRateLimits.set(card.url, { pacingHost, retryAfterMs });
    if (source) {
      input.onPersistentRateLimit?.({
        source,
        url: card.url,
        pacingHost,
        retryAfterMs,
        retryAt: Date.now() + retryAfterMs,
      });
    } else {
      noteMissingSource("rate_limit_continuation", card.sourceId, 1, {
        cards: [card],
      });
    }
  }
  return {
    splitRateLimited,
    deferredRateLimited,
    rateLimitRequeueAttempts,
    requeue: (reads: RequeueReads) =>
      requeueReads(
        { deferredRateLimited, rateLimitRequeueAttempts },
        sources,
        noteMissingSource,
        reads,
      ),
  };
}

type RequeueReads = {
  queueReads: ListingReadQueue;
  readRelated: (cards: readonly ListingCard[]) => Promise<void>;
  readInBrowser: (source: SourceWork, cards: readonly ListingCard[]) => void;
};
function requeueReads(
  state: {
    deferredRateLimited: Map<
      string,
      { card: ListingCard; lane: "http" | "browser" }
    >;
    rateLimitRequeueAttempts: Map<string, number>;
  },
  sources: PipelineInput["sources"],
  noteMissingSource: NoteMissingSource,
  reads: RequeueReads,
) {
  const { deferredRateLimited, rateLimitRequeueAttempts } = state;
  const { queueReads, readRelated, readInBrowser } = reads;
  const pending = [...deferredRateLimited.entries()];
  deferredRateLimited.clear();
  const httpCards: ListingCard[] = [];
  const browserBySource = new Map<string, ListingCard[]>();
  for (const [key, entry] of pending) {
    rateLimitRequeueAttempts.set(
      key,
      (rateLimitRequeueAttempts.get(key) ?? 0) + 1,
    );
    if (entry.lane === "browser") {
      const group = browserBySource.get(entry.card.sourceId) ?? [];
      group.push(entry.card);
      browserBySource.set(entry.card.sourceId, group);
    } else {
      httpCards.push(entry.card);
    }
  }
  traceEvent("search_rate_limit_requeued", {
    kind: "site_http_429",
    httpCount: httpCards.length,
    browserCount: [...browserBySource.values()].reduce(
      (sum, group) => sum + group.length,
      0,
    ),
  });
  if (httpCards.length) queueReads(httpCards, readRelated);
  for (const [sourceId, group] of browserBySource) {
    const source = sources.get(sourceId);
    if (source) readInBrowser(source, group);
    else
      noteMissingSource("requeue_browser_rate_limit", sourceId, group.length, {
        cards: group,
      });
  }
}
