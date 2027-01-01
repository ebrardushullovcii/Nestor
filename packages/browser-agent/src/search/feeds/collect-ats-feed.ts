import {
  alreadySeen,
  trackPages,
  undatedPagesStop,
} from "../paging/page-window";
import type { ListingCard, SourceInventory } from "@nestor/contracts";
import { UndatedPaginationCheckpointError } from "../paging/undated-pages";
import {
  type Data,
  object,
  string,
  readFailure,
  PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
  type PublicListInput,
} from "./feed-values";
import { type Address, type Adapter, uniqueNonEmpty } from "./ats-adapter";
import { boardOf } from "./ats-boards";
import { publicationDate } from "../shared/posting-dates";
import { fingerprint } from "../shared/job-identity";

export async function collectAtsFeed(
  input: PublicListInput,
): Promise<SourceInventory | null> {
  const board = boardOf(input.source.url);
  if (!board || board.detail) return null;
  const fallback = board.adapter.fallback;
  if (!fallback) return collectAtsList(input, board, board.adapter, []);
  try {
    return await collectAtsList(input, board, board.adapter, []);
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof UndatedPaginationCheckpointError) throw error;
    // Nothing was collected from the paginated list; its older list is the
    // same provider's public inventory, read in full instead.
    return collectAtsList(input, board, fallback, [
      `The provider's paginated job list ${board.adapter.listUrl(board)} could not be read (${readFailure(error)}); its unpaginated list ${fallback.listUrl(board)} was read instead.`,
    ]);
  }
}

/** One read of a hiring system list: what it has listed so far and how it stands. */
export class ListRead {
  readonly cards = new Map<string, ListingCard>();
  readonly seenInRun = new Set<string>();
  readonly tracker: ReturnType<typeof trackPages>;
  pagesRead = 0;
  total: number | null = null;
  stoppedAtBoundary = false;
  stopNote: string | null = null;
  cutShort = false;
  company: string | undefined;
  readonly issues = new Set<string>();
  readonly employerNotes: string[] = [];
  // Listings an earlier page already returned; visible, never counted twice.
  readonly repeated = new Set<string>();
  previous: Data | null = null;

  constructor(
    readonly input: PublicListInput,
    readonly board: Address,
    readonly adapter: Adapter,
    readonly leadingNotes: readonly string[],
  ) {
    this.tracker = trackPages(input, adapter.listsOnlyActiveOpenings);
  }
}

/** The employer's name from its own public record, when the list does not carry it. */
export async function readEmployerName(list: ListRead, rows: unknown[]) {
  if (list.adapter.employer && list.company === undefined && rows.length) {
    const employerUrl = list.adapter.employer.url(list.board);
    try {
      const page = await list.input.readPage(employerUrl, {
        signal: list.input.signal,
      });
      list.pagesRead++;
      list.company = list.adapter.employer
        .name(object(JSON.parse(page.html)))
        .trim();
    } catch (error) {
      list.input.signal?.throwIfAborted();
      list.company = "";
      list.employerNotes.push(
        `The provider's employer record ${employerUrl} could not be read (${readFailure(error)}), so the employer name was not read from it.`,
      );
    }
  }
}

/** Keeps the total the provider reports, and says so when it changes. */
export function noteTotal(
  list: ListRead,
  input: { data: Data; offset: number; rows: readonly unknown[] },
) {
  const { data, offset, rows } = input;
  const reported = list.adapter.total(data, offset, rows);
  if (reported !== undefined) {
    if (reported !== null && list.total !== null && reported !== list.total)
      list.issues.add(
        reported < list.total
          ? `The reported total shrank during pagination (${list.total}, then ${reported}).`
          : `The reported total grew during pagination (${list.total}, then ${reported}).`,
      );
    list.total = reported === null ? null : Math.max(list.total ?? 0, reported);
  }
}

/** This page's rows as cards, and which of them are new in this read. */
export function pageCardsOf(
  list: ListRead,
  rows: readonly unknown[],
  data: Data,
) {
  const observedAt = new Date().toISOString();
  const pageCardMap = new Map<string, ListingCard>();
  const freshUrls = new Set<string>();
  for (const value of rows) {
    const row = object(value);
    let facts: ReturnType<Adapter["card"]>;
    let title: string;
    try {
      facts = list.adapter.card(data, row, list.board, list.input.source.label);
      title = facts.title ?? (string(row.title) || string(row.name));
      const url = new URL(facts.url);
      if (
        !title.trim() ||
        !list.adapter.match(url)?.detail ||
        url.origin !== new URL(list.board.board).origin
      )
        throw new Error("Invalid listing title or URL.");
    } catch {
      list.issues.add("A malformed listing was skipped.");
      continue;
    }
    const previousCard =
        pageCardMap.get(facts.url) ?? list.cards.get(facts.url),
      location =
        previousCard?.locationHint &&
        previousCard.locationHint !== facts.location
          ? uniqueNonEmpty([
              ...previousCard.locationHint.split("; "),
              ...facts.location.split("; "),
            ]).join("; ")
          : facts.location;
    const postedAt = publicationDate(facts.postedAtText);
    const employer = facts.company || list.company;
    const card: ListingCard = {
      url: facts.url,
      title,
      text: [title, location, facts.extra].filter(Boolean).join("\n"),
      cardFingerprint: fingerprint(title.trim().toLowerCase()),
      sourceId: list.input.source.id,
      sourceLabel: list.input.source.label,
      locationHint: location,
      ...(employer ? { companyHint: employer } : {}),
      ...(facts.id ? { sourceJobId: facts.id } : {}),
      ...(postedAt
        ? { postedAt }
        : facts.postedAtText
          ? {
              postedAtText: facts.postedAtText,
              postedAtObservedAt: observedAt,
            }
          : {}),
      ...(list.adapter.listsOnlyActiveOpenings
        ? { listsOnlyActiveOpenings: true }
        : {}),
    };
    pageCardMap.set(card.url, card);
    if (!list.seenInRun.has(card.url)) {
      list.seenInRun.add(card.url);
      freshUrls.add(card.url);
    } else if (!freshUrls.has(card.url)) list.repeated.add(card.url);
  }
  const pageCards = [...pageCardMap.values()];
  const freshRaw = pageCards.filter((card) => freshUrls.has(card.url));
  return { pageCards, freshRaw };
}

/** What the whole read amounts to. */
export function listInventory(list: ListRead): SourceInventory {
  if (list.total === null)
    list.issues.add(
      "The provider did not report a total; this page cannot prove complete coverage.",
    );
  const outsideWindowCount = list.tracker.outsideWindowCount;
  const complete =
    list.issues.size === 0 &&
    list.total !== null &&
    (!list.adapter.catalog || list.seenInRun.size === list.total) &&
    (list.stoppedAtBoundary ||
      (list.seenInRun.size > 0 && list.seenInRun.size >= list.total));
  return {
    cards: [...list.cards.values()],
    lane: "http",
    provider: list.adapter.provider,
    pagesRead: list.pagesRead,
    complete,
    requiresBrowser: !complete,
    ...(list.cutShort ? { cutShort: true } : {}),
    ...(outsideWindowCount > 0 ? { outsideWindowCount } : {}),
    ...(list.stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
    ...(list.adapter.listsOnlyActiveOpenings
      ? { listsOnlyActiveOpenings: true }
      : {}),
    notes: [
      ...list.leadingNotes,
      `${list.cards.size} distinct listings collected from ${list.pagesRead} public provider pages${list.total !== null ? `; ${list.total} reported by the site` : ""}; ${complete ? (list.stoppedAtBoundary ? "pagination stopped early" : "all reported listings covered") : "coverage incomplete"}.`,
      ...(list.stopNote ? [list.stopNote] : []),
      ...(list.repeated.size
        ? [
            `${list.repeated.size} listing${list.repeated.size === 1 ? "" : "s"} appeared again on a later provider page and ${list.repeated.size === 1 ? "was" : "were"} counted once.`,
          ]
        : []),
      ...list.issues,
      ...list.employerNotes,
    ],
  };
}

async function collectAtsList(
  input: PublicListInput,
  board: Address,
  adapter: Adapter,
  leadingNotes: readonly string[],
): Promise<SourceInventory> {
  const list = new ListRead(input, board, adapter, leadingNotes);

  for (let offset = 0; ; ) {
    list.input.signal?.throwIfAborted();
    const jsonQuery = list.adapter.query?.(offset, list.previous);
    if (jsonQuery === null) {
      if (list.total !== null && offset < list.total)
        list.issues.add(
          `The provider offered no further page after ${offset} of ${list.total} reported listings.`,
        );
      break;
    }
    let data: Data;
    let rows: unknown[];
    try {
      const endpoint = list.adapter.listUrl(list.board, offset);
      const page = await list.input.readPage(endpoint, {
        signal: list.input.signal,
        idleTimeoutMs: PUBLIC_ATS_FEED_IDLE_TIMEOUT_MS,
        ...(jsonQuery ? { jsonQuery } : {}),
      });
      if (list.adapter.identifiesByEndpoint && page.finalUrl !== endpoint)
        throw new Error("The public catalog redirected to another page.");
      const parsed: unknown = JSON.parse(page.html);
      const rawRows =
        list.adapter.rows === null ? parsed : object(parsed)[list.adapter.rows];
      if (!Array.isArray(rawRows))
        throw new Error(
          "The public provider feed did not return its listings.",
        );
      data = list.adapter.rows === null ? {} : object(parsed);
      rows = rawRows as unknown[];
    } catch (error) {
      list.input.signal?.throwIfAborted();
      // A first page that fails leaves nothing to keep: the caller reads the
      // source another way. A later page keeps every listing already read.
      if (!list.pagesRead) throw error;
      list.issues.add(
        `Provider page ${list.pagesRead + 1} could not be read (${readFailure(error)}); the listings from the ${list.pagesRead} page${list.pagesRead === 1 ? "" : "s"} already read are kept.`,
      );
      list.cutShort = true;
      break;
    }
    list.pagesRead++;
    list.previous = data;
    await readEmployerName(list, rows);
    noteTotal(list, { data, offset, rows });
    const { pageCards, freshRaw } = pageCardsOf(list, rows, data);
    const evaluation = list.tracker.evaluatePage(
      pageCards,
      await alreadySeen(list.input, pageCards),
    );
    const keepUrls = new Set(evaluation.keepCards.map((card) => card.url));
    const freshInWindow = freshRaw.filter((card) => keepUrls.has(card.url));
    for (const card of evaluation.keepCards) list.cards.set(card.url, card);
    if (freshInWindow.length) await list.input.onPage?.(freshInWindow);
    offset += rows.length;
    if (evaluation.stopReason) {
      list.stoppedAtBoundary = true;
      list.stopNote = evaluation.stopNote;
      break;
    }
    const morePagesRemain =
      list.total !== null &&
      offset < list.total &&
      rows.length > 0 &&
      freshRaw.length > 0;
    const undatedStop = morePagesRemain
      ? await undatedPagesStop(
          list.input,
          evaluation,
          pageCards,
          list.adapter.listUrl(list.board),
          [`${list.adapter.listUrl(list.board)}#offset=${offset}`],
        )
      : null;
    if (undatedStop) {
      list.stoppedAtBoundary = true;
      list.stopNote = undatedStop.reason;
      break;
    }
    if (
      list.total === null ||
      offset >= list.total ||
      !rows.length ||
      !freshRaw.length
    )
      break;
  }
  return listInventory(list);
}
