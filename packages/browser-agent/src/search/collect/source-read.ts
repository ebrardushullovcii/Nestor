import {
  createPaginationWindowTracker,
  type PaginationProgressFact,
} from "../pagination-exhaustion";
import type {
  IndexPageLog,
  ListingCard,
  ListingSearchReader,
  SourceInventory,
} from "@nestor/contracts";
import type { readInventoryHtml } from "../listing-html";
import { listsOnlyActiveOpeningsForUrl } from "../public-board-feed";

/** What one source read is asked to do. */
export interface CollectSourceInput extends ListingSearchReader {
  source: { id: string; label: string; url: string };
  onPage?: (cards: ListingCard[]) => Promise<void> | void;
  navigateFallback?: (url?: string) => Promise<SourceInventory>;
  /** Opt-in permits the browser agent to attempt a sign-in or verification wall. */
  browserAccessAuthorized?: boolean;
  lane?: "http" | "browser";
  /** Index page addresses this search has read on the site; pages read here are added. */
  indexPages?: Set<string>;
  /** Pages in indexPages are not read again: their cards are already collected. */
  skipReadIndexPages?: boolean;
  /**
   * Pages this search finished on the site, kept across restarts. A logged
   * page is not read again; the pages it led to are read instead.
   */
  pageLog?: IndexPageLog;
  /** Active postedWithin cutoff timestamp (ms since epoch), or null for any age. */
  postedWithinCutoffMs?: number | null;
  /** Number of days represented by postedWithinCutoffMs (7 or 30), for notes. */
  postedWithinDays?: number | null;
  /** Quick searches may stop chronological feeds after consecutive all-seen pages. */
  depth?: "quick" | "thorough";
  /** Already-saved listing URLs in the job store (for Quick already-seen exhaustion). */
  knownUrls?: (
    urls: readonly string[],
  ) => readonly string[] | Promise<readonly string[]>;
  /** Already-screened listing URLs for the current goals (for Quick already-seen exhaustion). */
  seenUrls?: (
    cards: readonly ListingCard[],
  ) => readonly string[] | Promise<readonly string[]>;
  /** Model-led selection among multiple category directories on a hub page. */
  selectDirectories?: (
    directories: readonly { url: string; label: string }[],
  ) => Promise<readonly string[] | null>;
  /** Model-led continuation checkpoint for undated paginated feeds (ADR 0079: no hardcoded cap). */
  decideUndatedPagination?: (input: {
    progress: PaginationProgressFact;
    latestPageCards: readonly { title: string; location?: string }[];
    currentUrl: string;
    nextUrls: readonly string[];
  }) => Promise<{ continue: boolean; reason: string } | null>;
}

export type StreamPage = { url: string; streamKey: string };

/** One read of a source: the pages still to open and what the read ones held. */
export class SourceRead {
  readonly queue: StreamPage[];
  readonly visited = new Set<string>();
  readonly cards = new Map<string, ListingCard>();
  readonly notes: string[] = [];
  readonly trackers = new Map<
    string,
    ReturnType<typeof createPaginationWindowTracker>
  >();
  /**
   * Pages that showed no listing and did not say they have none. Such a page
   * is finished only when the rest of the source was read without it. When
   * it was not, the browser has to read this very page, and a page in the log
   * is never read again.
   */
  readonly bare: Array<() => void> = [];
  readonly sourceListsOnlyActiveOpenings: boolean;
  /** Pages are followed in site order, so each stream can stop at its boundary. */
  readonly sequential: boolean;
  sawActiveOpeningsFeed: boolean;
  complete = true;
  recognized = false;
  emptyConfirmed = false;
  needsAccess = false;
  alreadyRead = 0;
  feedOutsideWindow = 0;
  stoppedAtBoundary = false;
  /** A page finished earlier in this search: its cards are accepted. */
  resumed = false;

  constructor(readonly input: CollectSourceInput) {
    this.queue = [{ url: input.source.url, streamKey: input.source.url }];
    this.sourceListsOnlyActiveOpenings = listsOnlyActiveOpeningsForUrl(
      input.source.url,
    );
    this.sawActiveOpeningsFeed = this.sourceListsOnlyActiveOpenings;
    this.sequential =
      (typeof input.postedWithinCutoffMs === "number" &&
        Number.isFinite(input.postedWithinCutoffMs)) ||
      input.depth === "quick" ||
      Boolean(input.decideUndatedPagination);
  }
}

export function trackerFor(
  run: SourceRead,
  streamKey: string,
  activeOpenings = false,
) {
  let tracker = run.trackers.get(streamKey);
  if (!tracker) {
    tracker = createPaginationWindowTracker({
      ...(run.input.postedWithinCutoffMs !== undefined
        ? { postedWithinCutoffMs: run.input.postedWithinCutoffMs }
        : {}),
      ...(run.input.postedWithinDays !== undefined
        ? { postedWithinDays: run.input.postedWithinDays }
        : {}),
      ...(run.input.depth ? { depth: run.input.depth } : {}),
      ...(run.sourceListsOnlyActiveOpenings || activeOpenings
        ? { listsOnlyActiveOpenings: true }
        : {}),
    });
    run.trackers.set(streamKey, tracker);
  }
  return tracker;
}

export function readEarlier(run: SourceRead, url: string): boolean {
  return (
    run.input.skipReadIndexPages === true &&
    run.input.indexPages?.has(url) === true
  );
}

export function follow(
  run: SourceRead,
  links: readonly string[],
  streamKey: string,
  separateStreams = false,
) {
  for (const link of links)
    if (
      !run.visited.has(link) &&
      !run.queue.some((entry) => entry.url === link)
    ) {
      run.queue.push({
        url: link,
        streamKey: separateStreams ? link : streamKey,
      });
    }
}

/** A page this search already finished: the pages it led to are read instead. */
export function finishedEarlier(
  run: SourceRead,
  url: string,
  streamKey: string,
): boolean {
  const links = run.input.pageLog?.links(url);
  if (!links) return false;
  run.recognized = true;
  run.resumed = true;
  run.alreadyRead++;
  follow(run, links, streamKey);
  return true;
}

// Always advance each pagination stream one page at a time so duplicate-loop,
// date-cutoff, and Quick already-seen exhaustion evaluate in true site order,
// while independent directory streams still run concurrently.
export function takeBatch(run: SourceRead): StreamPage[] {
  const maxBatch = run.sequential ? 2 : 4;
  const batch: StreamPage[] = [];
  const seenStreams = new Set<string>();
  for (let i = 0; i < run.queue.length && batch.length < maxBatch; ) {
    const entry = run.queue[i];
    if (!entry) break;
    if (run.visited.has(entry.url)) {
      run.queue.splice(i, 1);
      continue;
    }
    if (seenStreams.has(entry.streamKey)) {
      i++;
      continue;
    }
    seenStreams.add(entry.streamKey);
    run.queue.splice(i, 1);
    batch.push(entry);
  }
  return batch;
}

/** One index page of the source, loaded and parsed. */
export class IndexPage {
  /** False when this page left something for another lane to read. */
  finished = true;
  directories: readonly string[];
  skippedDirectories: ReadonlySet<string> | null = null;
  readonly listsOnlyActiveOpenings: boolean;

  constructor(
    readonly run: SourceRead,
    readonly url: string,
    readonly streamKey: string,
    readonly page: Awaited<ReturnType<ListingSearchReader["readPage"]>>,
    readonly parsed: ReturnType<typeof readInventoryHtml>,
  ) {
    this.directories = parsed.directories;
    this.listsOnlyActiveOpenings =
      run.sourceListsOnlyActiveOpenings ||
      listsOnlyActiveOpeningsForUrl(url) ||
      listsOnlyActiveOpeningsForUrl(page.finalUrl);
  }
}

export function leaveUnfinished(index: IndexPage, note?: string) {
  index.run.complete = false;
  index.finished = false;
  if (note) index.run.notes.push(note);
}

/** Queues the pages this one led to and remembers it as read. */
export function closeIndexPage(
  index: IndexPage,
  links: readonly string[],
  followLinks = true,
) {
  const { run, url, page } = index;
  if (followLinks) follow(run, links, index.streamKey);
  if (!index.finished) return;
  run.input.indexPages?.add(url);
  run.input.indexPages?.add(page.finalUrl);
  run.input.pageLog?.record(url, page.finalUrl, [
    ...index.directories,
    ...links,
  ]);
}

export function markActiveOpenings(index: IndexPage, cards: ListingCard[]) {
  return index.listsOnlyActiveOpenings
    ? cards.map((card) => ({ ...card, listsOnlyActiveOpenings: true }))
    : cards;
}
