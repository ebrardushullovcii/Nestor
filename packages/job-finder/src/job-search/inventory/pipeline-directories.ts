import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
} from "@nestor/ai-providers";
import type { ListingCard, SourceInventory } from "@nestor/contracts";
import { lookupKnownPostingsInStore } from "../known-postings/known-postings";
import type {
  AcceptCards,
  FinishRead,
  ListingReadQueue,
  NoteMissingSource,
  PipelineInput,
  PipelineStore,
} from "../discovery/pipeline-context";
import { sourceSettings, type SourceWork } from "../run/source-work";

/**
 * Compare index addresses while keeping real pagination, cursor and filter
 * query parameters distinct and stripping fragments plus `utm_*` tracking.
 * When a read redirected (`requestedUrl` supplied and different from `url`),
 * any query parameter added or modified by the redirect is excluded from the
 * key while parameters preserved from `requestedUrl` remain distinct.
 */
function indexUrlKey(url: string, requestedUrl?: string): string {
  const parsed = URL.parse(url);
  if (!parsed) return url;
  parsed.hash = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/u, "");
  for (const key of [...new Set(parsed.searchParams.keys())]) {
    if (key.toLowerCase().startsWith("utm_")) {
      parsed.searchParams.delete(key);
    }
  }
  if (requestedUrl !== undefined && requestedUrl !== url) {
    const requested = URL.parse(requestedUrl);
    if (requested) {
      requested.hash = "";
      requested.pathname = requested.pathname.replace(/\/+$/u, "");
      if (parsed.href !== requested.href) {
        stripRedirectParams(parsed, requested);
      }
    }
  }
  return parsed.href;
}

function stripRedirectParams(parsed: URL, requested: URL) {
  for (const key of [...new Set(parsed.searchParams.keys())]) {
    const finalValues = parsed.searchParams.getAll(key);
    const requestedValues = requested.searchParams.getAll(key);
    const unchanged =
      requestedValues.length === finalValues.length &&
      finalValues.every((value, i) => value === requestedValues[i]);
    if (!unchanged) {
      parsed.searchParams.delete(key);
    }
  }
}

export function createPipelineDirectories(
  input: Pick<
    PipelineInput,
    | "deps"
    | "signal"
    | "context"
    | "settings"
    | "sources"
    | "browser"
    | "settled"
    | "needsAccess"
  >,
  queueReads: ListingReadQueue,
  effects: {
    finishRead: FinishRead;
    noteMissingSource: NoteMissingSource;
    accept: AcceptCards;
  },
) {
  const { signal, sources } = input;
  const { finishRead, noteMissingSource, accept } = effects;
  const pendingDirectories = new WeakMap<SourceWork, number>();
  type IndexRead = { waiting: ListingCard[]; completed: boolean | null };
  const indexesInRun = new Map<string, IndexRead>();
  const queueIndex = (card: ListingCard, url: string) => {
    const address = indexUrlKey(url, card.url);
    const exactAddress = indexUrlKey(url);
    const key = `${card.sourceId}\n${address}`;
    const existing =
      indexesInRun.get(key) ??
      indexesInRun.get(`${card.sourceId}\n${exactAddress}`);
    if (existing) {
      if (existing.completed !== null)
        finishRead([card], { jobs: [], failures: [] }, existing.completed);
      else existing.waiting.push(card);
      return;
    }
    const index: IndexRead = {
      waiting: [card],
      completed: null,
    };
    indexesInRun.set(key, index);
    const source = sources.get(card.sourceId);
    if (!source) {
      const waiting = index.waiting.splice(0);
      index.completed = false;
      noteMissingSource("queue_index", card.sourceId, waiting.length, {
        cards: waiting,
        indexUrl: url,
      });
      return;
    }
    queueReads([card], async () => {
      const complete = (completed: boolean) => {
        index.completed = completed;
        finishRead(
          index.waiting.splice(0),
          { jobs: [], failures: [] },
          completed,
        );
      };
      const matches = (page: string) => {
        const pageKey = indexUrlKey(page);
        return pageKey === exactAddress || pageKey === address;
      };
      // The root already has its own collection task. A browser checkpoint's
      // visited URLs only prove that pages were opened, so use completed work.
      const navigation = source.navigation?.read(url);
      if (
        matches(source.target.startingUrl) ||
        navigation?.outcome?.complete ||
        (!navigation &&
          ([...source.indexPages].some(matches) ||
            [...(source.pageLog?.urls() ?? [])].some(matches)))
      ) {
        complete(true);
        return;
      }
      // As at the root, a familiar HTTP page cannot resolve unread work
      // inside a browser-only filter, drawer or pagination stream.
      if (navigation) {
        input.browser(
          source,
          (browserSignal) =>
            collectIndex(
              source,
              url,
              { lane: "browser", laneSignal: browserSignal },
              complete,
            ),
          "collect",
        );
        return;
      }
      await collectIndex(
        source,
        url,
        { lane: "http", laneSignal: signal },
        complete,
      );
    });
  };
  const collectIndex = createIndexCollector(input, accept);
  const restoreDirectories = (
    source: SourceWork,
    directories: ReturnType<PipelineStore["directories"]>,
  ) => {
    const id = source.target.id;
    // Restore directories by their observed address. Their redirect cards
    // may have disappeared, aged out or already passed through screening.
    for (const { url, complete } of directories) {
      if (complete) continue;
      const key = `${id}\n${indexUrlKey(url)}`;
      if (indexesInRun.get(key)?.completed === null) continue;
      const index: IndexRead = { waiting: [], completed: null };
      indexesInRun.set(key, index);
      pendingDirectories.set(source, (pendingDirectories.get(source) ?? 0) + 1);
      input.browser(source, async (browserSignal) => {
        try {
          await collectIndex(
            source,
            url,
            { lane: "browser", laneSignal: browserSignal },
            (completed) => {
              index.completed = completed;
              if (index.waiting.length)
                finishRead(
                  index.waiting.splice(0),
                  { jobs: [], failures: [] },
                  completed,
                );
            },
          );
        } finally {
          pendingDirectories.set(source, pendingDirectories.get(source)! - 1);
        }
        input.settled(source);
      });
    }
  };
  const clearDirectories = (id: string) => {
    // An index that failed during the previous attempt is still queued.
    // Only the durable page log and navigation can prove completion now.
    for (const key of indexesInRun.keys())
      if (key.startsWith(`${id}\n`)) indexesInRun.delete(key);
  };
  return {
    queueIndex,
    restoreDirectories,
    clearDirectories,
    hasPendingDirectories: (source: SourceWork) =>
      Boolean(pendingDirectories.get(source)),
  };
}

function createIndexCollector(
  input: Pick<
    PipelineInput,
    "deps" | "signal" | "context" | "settings" | "browser" | "needsAccess"
  >,
  accept: AcceptCards,
) {
  const { deps, signal, context, settings } = input;
  /**
   * Collects the postings of an index a listing read found into its source,
   * by HTTP and then, when the index needs it, in the browser, where the
   * model can save postings from the page's data. The index counts as read
   * once its postings are accepted.
   */
  const collectIndex = async (
    source: SourceWork,
    url: string,
    { lane, laneSignal }: { lane: "http" | "browser"; laneSignal: AbortSignal },
    complete: (completed: boolean) => void,
  ): Promise<void> => {
    let inventory: SourceInventory | null = null;
    let failure: string | null = null;
    try {
      inventory = await deps.engine.collectSource({
        target: { ...source.target, startingUrl: url },
        lane,
        context,
        settings: sourceSettings(settings, source),
        signal: laneSignal,
        indexPages: source.indexPages,
        skipReadIndexPages: true,
        ...(source.pageLog ? { pageLog: source.pageLog } : {}),
        // Checkpoints are keyed by the target's starting URL, including for sub-indexes.
        ...(source.navigation ? { navigation: source.navigation } : {}),
        knownUrls: (urls) => deps.store.findKnownUrls(urls),
        lookupKnownPostings: (queries) =>
          Promise.resolve(lookupKnownPostingsInStore(deps.store, queries)),
        seenUrls: (cards, key) =>
          deps.store.lookupSeenCards(cards, key).map((card) => card.url),
        collectedUrls: (urls) =>
          urls.filter((address) => source.urls.has(address)),
        screeningProgress: () => ({
          screened: source.screened,
          related: source.row.related,
          unrelated: source.row.unrelated,
          seen: source.row.seen,
        }),
        onCards: (cards) => accept(source, cards, true),
        message: () => {},
      });
      await accept(source, inventory.cards, true);
      if (inventory.outsideWindowCount) {
        source.row.outsideWindow =
          (source.row.outsideWindow ?? 0) + inventory.outsideWindowCount;
      }
    } catch (error) {
      signal.throwIfAborted();
      laneSignal.throwIfAborted();
      if (getRejectedModelRequest(error) || getAiProviderAccessFailure(error))
        throw error;
      failure = error instanceof Error ? error.message : String(error);
    }
    settleInventory(source, url, { inventory, failure, lane }, complete);
  };

  function settleInventory(
    source: SourceWork,
    url: string,
    outcome: {
      inventory: SourceInventory | null;
      failure: string | null;
      lane: "http" | "browser";
    },
    complete: (completed: boolean) => void,
  ) {
    const { inventory, failure, lane } = outcome;
    if (lane === "http" && (failure !== null || inventory?.requiresBrowser)) {
      input.browser(
        source,
        (browserSignal) =>
          collectIndex(
            source,
            url,
            { lane: "browser", laneSignal: browserSignal },
            complete,
          ),
        "collect",
      );
      return;
    }
    if (inventory?.needsYou)
      input.needsAccess(
        source,
        `${source.target.label} (${url}): ${inventory.notes.join(" ")}`,
        inventory.blockedBy,
        inventory.needsYou === true,
      );
    else if (failure !== null || !inventory?.complete) {
      const reason =
        `${url}: this index's listings were not all collected. ${failure ?? inventory?.notes.join(" ") ?? ""}`.trim();
      source.row.failedReads++;
      source.failure ??= reason;
      source.readFailures.push(reason);
    }
    complete(
      inventory?.complete === true && !inventory.needsYou && failure === null,
    );
  }
  return collectIndex;
}
