import {
  alreadySeen,
  trackPages,
  undatedPagesStop,
} from "../paging/page-window";
import type {
  IndexPageLog,
  ListingCard,
  SourceInventory,
} from "@nestor/contracts";
import { UndatedPaginationCheckpointError } from "../paging/undated-pages";
import type { PublicListInput } from "./feed-values";
import { collectAtsFeed } from "./collect-ats-feed";
import { feedRowUrl } from "./board-rule";
import { publicBoardFeed } from "./public-boards";
import { readBoardList } from "./board-list";
import { readFeedEmployer, hostedPageEvidence } from "./feed-employer";
import { feedCards } from "./feed-cards";
import { object, string } from "./feed-values";

type PublicFeedInput = PublicListInput & { pageLog?: IndexPageLog };

type PublicBoard = NonNullable<ReturnType<typeof publicBoardFeed>>;

export async function collectPublicFeed(
  input: PublicFeedInput,
): Promise<SourceInventory | null> {
  const ats = await collectAtsFeed(input);
  if (ats) return ats;
  const feed = publicBoardFeed(input.source.url);
  return feed ? readPublicFeed(input, feed) : null;
}

/** One read of a public board: what it has listed so far and how it stands. */
export class FeedRead {
  readonly cards = new Map<string, ListingCard>();
  readonly seenInRun = new Set<string>();
  readonly tracker: ReturnType<typeof trackPages>;
  employer: Awaited<ReturnType<typeof readFeedEmployer>> | undefined;
  hostedPages: Awaited<ReturnType<typeof hostedPageEvidence>> | undefined;
  pagesRead = 0;
  resumed = false;
  readonly feedNotes: string[] = [];
  incomplete: string | null = null;
  cutShort = false;
  stoppedAtBoundary = false;
  stopNote: string | null = null;

  constructor(
    readonly input: PublicFeedInput,
    readonly feed: PublicBoard,
  ) {
    this.tracker = trackPages(input, feed.listsOnlyActiveOpenings);
  }
}

/** Who the employer is, read once, and what its hosted pages answer. */
export async function readEmployer(read: FeedRead, rows: readonly unknown[]) {
  if (rows.length && !read.employer) {
    read.employer = await readFeedEmployer(
      read.input,
      read.input.source.url,
      read.feed.metadata,
    );
    read.pagesRead++;
    const sample = rows
      .map(object)
      .filter((row) => row.isListed !== false)
      .map((row) => ({
        url: feedRowUrl(row),
        id:
          typeof row.id === "string" || typeof row.id === "number"
            ? String(row.id)
            : "",
      }))
      .find(({ url }) => /^https?:/u.test(url));
    if (read.employer.unavailable && sample) {
      read.hostedPages = await hostedPageEvidence(
        read.input,
        read.employer.unavailable,
        read.feed,
        sample,
      );
      read.pagesRead += read.hostedPages.embedded ? 2 : 1;
      if (read.hostedPages.embedded)
        read.employer = {
          ...read.employer,
          company: read.hostedPages.embedded.company,
        };
    }
  }
}

/** This page's rows as cards, pointing at an address a person can open. */
export async function pageCardsOf(read: FeedRead, rows: readonly unknown[]) {
  const embed = read.hostedPages?.embedded ? read.feed.embedded : undefined;
  const pageCards = read.employer
    ? (
        await feedCards(
          rows,
          read.input.source,
          read.employer,
          read.feed,
          read.input.signal,
        )
      ).map((card) => {
        if (!read.hostedPages) return card;
        const text = `${card.text}\n${read.hostedPages.card(card.url)}`;
        if (!embed) return { ...card, text };
        // The hosted page answers 404; the embed page is the posting a
        // person can open. Saved jobs still match by the provider's id.
        const url = embed.url(card.url);
        const facts = card.providerFacts?.facts;
        const posting = facts?.employerPosting;
        return {
          ...card,
          url,
          text,
          ...(card.providerFacts
            ? {
                providerFacts: {
                  ...card.providerFacts,
                  applyUrl: embed.url(card.providerFacts.applyUrl ?? card.url),
                  facts: {
                    ...facts,
                    ...(posting && typeof posting === "object"
                      ? { employerPosting: { ...posting, pageUrl: url } }
                      : {}),
                  },
                },
              }
            : {}),
        };
      })
    : [];
  return pageCards;
}

/** What the whole read amounts to. */
export function feedInventory(read: FeedRead): SourceInventory {
  const outsideWindowCount = read.tracker.outsideWindowCount;
  const complete =
    !read.incomplete &&
    (read.seenInRun.size > 0 || outsideWindowCount > 0 || read.resumed);
  return {
    cards: [...read.cards.values()],
    lane: "http",
    provider: read.feed.provider,
    pagesRead: read.pagesRead,
    complete,
    ...(read.resumed ? { resumed: true } : {}),
    requiresBrowser: !complete,
    ...(read.cutShort ? { cutShort: true } : {}),
    ...(outsideWindowCount > 0 ? { outsideWindowCount } : {}),
    ...(read.stoppedAtBoundary ? { stoppedAtBoundary: true } : {}),
    ...(read.feed.listsOnlyActiveOpenings
      ? { listsOnlyActiveOpenings: true }
      : {}),
    notes: [
      `${read.cards.size} listings collected from the public provider feed; ${complete ? (read.stoppedAtBoundary ? "pagination stopped early" : "all reported listings covered") : (read.incomplete ?? "coverage incomplete: no listings were read")}.`,
      ...(read.stopNote ? [read.stopNote] : []),
      ...read.feedNotes,
      ...(read.hostedPages
        ? [read.hostedPages.note]
        : read.employer?.unavailable
          ? [
              `The provider page ${read.employer.unavailable.url} answered ${read.employer.unavailable.outcome}, so the employer name was not read from it.`,
            ]
          : []),
    ],
  };
}

async function readPublicFeed(
  input: PublicFeedInput,
  feed: PublicBoard,
): Promise<SourceInventory> {
  const read = new FeedRead(input, feed);

  let next: string | null = read.feed.url;
  try {
    while (next) {
      read.input.signal?.throwIfAborted();
      const current: string = next;
      const earlier = read.input.pageLog?.links(current);
      if (earlier) {
        read.resumed = true;
        next = earlier[0] ?? null;
        continue;
      }
      const page = await readBoardList(read.input, current, read.feed);
      read.pagesRead += page.pagesRead;
      if (page.note) read.feedNotes.push(page.note);
      if (page.catalogIssue) {
        read.incomplete = page.catalogIssue;
        read.cutShort = true;
      }
      const payload = page.payload;
      const rows = read.feed.items ? object(payload)[read.feed.items] : payload;
      if (!Array.isArray(rows))
        throw new Error("Provider feed did not return a jobs array.");
      // XML names the employer in each position or the enclosing channel.
      if (
        read.feed.xml &&
        rows.every((row) => string(object(row).company_name))
      ) {
        read.employer = { company: "", companyEvidence: "" };
      }
      await readEmployer(read, rows);
      const pageCards = await pageCardsOf(read, rows);
      const freshRaw = pageCards.filter(
        (card) => !read.seenInRun.has(card.url),
      );
      if (pageCards.length && !freshRaw.length) {
        read.incomplete =
          "The provider returned a page of listings already read.";
        break;
      }
      for (const card of freshRaw) read.seenInRun.add(card.url);
      const evaluation = read.tracker.evaluatePage(
        pageCards,
        await alreadySeen(read.input, pageCards),
      );
      const keepUrls = new Set(evaluation.keepCards.map((card) => card.url));
      const freshCards = freshRaw.filter((card) => keepUrls.has(card.url));
      if (freshCards.length) await read.input.onPage?.(freshCards);
      for (const card of evaluation.keepCards) read.cards.set(card.url, card);
      let nextCursor: string | null = null;
      if (read.feed.pageSize && rows.length === read.feed.pageSize) {
        const pageUrl = new URL(current);
        const offset = Number(pageUrl.searchParams.get("skip"));
        pageUrl.searchParams.set("skip", String(offset + rows.length));
        nextCursor = pageUrl.href;
      }
      // Record the true outgoing cursor even on a boundary stop so a later
      // Thorough pass reusing pageLog continues cleanly past the stopped page.
      if (read.seenInRun.size || read.resumed)
        read.input.pageLog?.record(
          current,
          current,
          nextCursor ? [nextCursor] : [],
        );
      const undatedStop = evaluation.stopReason
        ? null
        : await undatedPagesStop(
            read.input,
            evaluation,
            pageCards,
            current,
            nextCursor ? [nextCursor] : [],
          );
      if (evaluation.stopReason || undatedStop) {
        read.stoppedAtBoundary = true;
        read.stopNote = undatedStop ? undatedStop.reason : evaluation.stopNote;
        next = null;
      } else {
        next = nextCursor;
      }
    }
  } catch (error) {
    read.input.signal?.throwIfAborted();
    if (error instanceof UndatedPaginationCheckpointError) throw error;
    if (!read.seenInRun.size && !read.resumed) throw error;
    read.incomplete =
      (error instanceof Error ? error.message : String(error)) ||
      "The next provider page could not be read.";
    read.cutShort = true;
  }
  return feedInventory(read);
}
