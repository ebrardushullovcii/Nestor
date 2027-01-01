import type { ListingCard } from "@nestor/contracts";
import { blockedByCheck } from "../shared/bot-check";
import { declaredFeedUrls } from "../feeds/declared-feed";
import { postingUrlKey } from "../shared/known-postings";
import type { SourceRead } from "./source-read";
import {
  type StreamPage,
  readEarlier,
  follow,
  finishedEarlier,
  IndexPage,
  leaveUnfinished,
  closeIndexPage,
  markActiveOpenings,
} from "./source-read";
import { readUnlistedPage, readOwnFeed } from "./page-without-cards";
import { acceptCards } from "./accept-cards";
import { listingSignInRequired } from "../html/elements";
import { readInventoryHtml } from "../html/read-inventory";
import { deduplicatePortalUrls } from "../html/vacancy-links";
import { publicBoardFeedUrl } from "../feeds/public-boards";
import { collectPublicFeed } from "../feeds/collect-public-feed";

/** A directory can be a public board with its own feed. Says whether it was. */
async function readDirectoryFeed(
  run: SourceRead,
  url: string,
): Promise<boolean> {
  const { input } = run;
  if (url === input.source.url || input.lane === "browser") return false;
  const feed = await collectPublicFeed({
    ...input,
    source: { ...input.source, url },
  });
  if (!feed) return false;
  run.recognized = true;
  if (feed.resumed) run.resumed = true;
  if (feed.outsideWindowCount) run.feedOutsideWindow += feed.outsideWindowCount;
  if (feed.stoppedAtBoundary) run.stoppedAtBoundary = true;
  if (feed.listsOnlyActiveOpenings) run.sawActiveOpeningsFeed = true;
  for (const card of feed.cards) run.cards.set(postingUrlKey(card.url), card);
  if (!feed.complete) run.complete = false;
  run.notes.push(...feed.notes);
  await input.onPage?.(feed.cards);
  if (feed.complete && !feed.stoppedAtBoundary)
    input.pageLog?.record(url, url, []);
  return true;
}

/**
 * When a hub page exposes multiple category directories, let the model
 * choose relevant ones instead of blindly crawling every unrelated category.
 * Says false when the browser has to choose.
 */
async function chooseDirectories(index: IndexPage): Promise<boolean> {
  const { run, page, parsed } = index;
  const { input } = run;
  if (parsed.directoryEntries.length <= 1) return true;
  if (input.selectDirectories) {
    const chosen = await input.selectDirectories(parsed.directoryEntries);
    if (chosen === null) return true;
    index.directories = chosen;
    const chosenSet = new Set(chosen);
    const skipped = parsed.directories.filter((dir) => !chosenSet.has(dir));
    if (skipped.length > 0) {
      index.skippedDirectories = new Set(skipped);
      run.notes.push(
        `Selected ${chosen.length} of ${parsed.directoryEntries.length} observed directories matching the search goals.`,
      );
    }
    return true;
  }
  if (!input.navigateFallback) return true;
  leaveUnfinished(
    index,
    `Observed ${parsed.directoryEntries.length} category directories at ${page.finalUrl}; browser navigation will choose relevant directories using the person's goals.`,
  );
  return false;
}

/** Says which listings on the page could not be read from its markup. */
function noteUnreadListings(index: IndexPage) {
  const { page, parsed } = index;
  if (parsed.unlinked)
    leaveUnfinished(
      index,
      `${parsed.unlinked} published vacancies at ${page.finalUrl} have no address of their own; browser navigation can read them from the page.`,
    );
  // Cards the reader could see but not read may be the listings.
  // Whatever else it read here does not make the page covered.
  if (parsed.unread)
    leaveUnfinished(
      index,
      `${parsed.unread} linked ${parsed.unread === 1 ? "card" : "cards"} at ${page.finalUrl} could not be read from the page markup; browser navigation can read them from the page.`,
    );
}

/** The page's own cards, without those of directories that were not chosen. */
function pageCardsOf(index: IndexPage): ListingCard[] {
  const { parsed, skippedDirectories } = index;
  return markActiveOpenings(
    index,
    skippedDirectories
      ? parsed.cards.filter((card) => {
          const owners = parsed.cardDirectories.get(card.url);
          if (!owners?.length) return true;
          return owners.some((dir) => !skippedDirectories.has(dir));
        })
      : parsed.cards,
  );
}

/**
 * A rendered browser page (e.g. an infinite-scroll board whose DOM
 * shows only the initial viewport rows) may also declare a same-origin
 * structured job feed carrying the full list and descriptions.
 */
async function addDeclaredFeed(
  index: IndexPage,
  pageCards: ListingCard[],
): Promise<ListingCard[]> {
  const { run, page, url } = index;
  if (
    run.input.lane !== "browser" ||
    pageCards.some((card) => card.listingText) ||
    !declaredFeedUrls(page.html, page.finalUrl).length
  )
    return pageCards;
  const own = await readOwnFeed(run.input, page, url);
  if (!own.feed?.cards.length) return pageCards;
  const byKey = new Map<string, ListingCard>();
  for (const card of pageCards) byKey.set(postingUrlKey(card.url), card);
  const merged: ListingCard[] = [];
  const seenKeys = new Set<string>();
  for (const feedCard of own.feed.cards) {
    const key = postingUrlKey(feedCard.url);
    seenKeys.add(key);
    const domCard = byKey.get(key);
    merged.push({
      ...domCard,
      ...feedCard,
      ...(index.listsOnlyActiveOpenings
        ? { listsOnlyActiveOpenings: true }
        : {}),
      ...(domCard?.text && !feedCard.text.includes(domCard.text)
        ? {
            text: [feedCard.text, domCard.text].filter(Boolean).join("\n"),
          }
        : {}),
    });
  }
  for (const domCard of pageCards) {
    const key = postingUrlKey(domCard.url);
    if (!seenKeys.has(key)) merged.push(domCard);
  }
  return merged;
}

/** Other boards this page points to, each once. */
function findPortals(index: IndexPage): string[] {
  const { url, page, parsed } = index;
  const basePortals = deduplicatePortalUrls(parsed.portals, [
    url,
    page.finalUrl,
  ]);
  const currentFeedKeys = new Set(
    [url, page.finalUrl]
      .map((candidate) => publicBoardFeedUrl(candidate))
      .filter((feedUrl): feedUrl is string => Boolean(feedUrl)),
  );
  const embeddedBoardPortals = parsed.embeddedUrls.filter((candidate) => {
    const feedUrl = publicBoardFeedUrl(candidate);
    return Boolean(feedUrl && !currentFeedKeys.has(feedUrl));
  });
  const seenPortalKeys = new Set<string>();
  const portals: string[] = [];
  for (const candidate of deduplicatePortalUrls(
    [...basePortals, ...embeddedBoardPortals],
    [url, page.finalUrl],
  )) {
    const feedKey = publicBoardFeedUrl(candidate) ?? candidate;
    if (seenPortalKeys.has(feedKey)) continue;
    seenPortalKeys.add(feedKey);
    portals.push(candidate);
  }
  return portals;
}

/** A page without readable cards: an empty list, a way to other boards, or one for the browser. */
function closePageWithoutCards(
  index: IndexPage,
  settled: boolean,
  portals: string[],
) {
  const { run, page, parsed } = index;
  if (portals.length > 1 || parsed.next.length > 0) {
    leaveUnfinished(
      index,
      `No listing cards were readable at ${page.finalUrl}. A directory is a choice of searches; browser navigation must choose among the observed job directories or pagination using the person's goals.`,
    );
  } else if (portals.length) {
    closeIndexPage(index, portals);
  } else if (settled) {
    run.recognized = true;
    run.notes.push(`No listings found at ${page.finalUrl}.`);
    run.bare.push(() => closeIndexPage(index, []));
  } else {
    leaveUnfinished(
      index,
      `No listings found at ${page.finalUrl}; browser navigation may be needed.`,
    );
  }
}

/** Opens one page of the source. Nothing when it was read before or needs access. */
async function loadIndexPage(
  run: SourceRead,
  { url, streamKey }: StreamPage,
): Promise<IndexPage | null> {
  const { input } = run;
  if (readEarlier(run, url)) {
    run.recognized = true;
    run.alreadyRead++;
    return null;
  }
  if (finishedEarlier(run, url, streamKey)) return null;
  if (await readDirectoryFeed(run, url)) return null;
  const page = await input.readPage(url, {
    signal: input.signal,
    rendered: input.lane === "browser",
  });
  if (blockedByCheck(page.html) || listingSignInRequired(page.html)) {
    run.complete = false;
    run.needsAccess = true;
    run.notes.push("Sign-in or verification is required.");
    return null;
  }
  // A listing that redirects to an index this search already read
  // adds nothing: that index's cards are already collected.
  if (readEarlier(run, page.finalUrl)) {
    run.recognized = true;
    run.alreadyRead++;
    return null;
  }
  if (finishedEarlier(run, page.finalUrl, streamKey)) return null;
  return new IndexPage(
    run,
    url,
    streamKey,
    page,
    readInventoryHtml(page.html, page.finalUrl, input.source),
  );
}

export async function readIndexPage(run: SourceRead, entry: StreamPage) {
  const index = await loadIndexPage(run, entry);
  if (!index || !(await chooseDirectories(index))) return;
  const { page, parsed, url } = index;
  noteUnreadListings(index);
  // Category and directory sections are indexes: their postings are
  // collected from their own pages, never read as one vacancy.
  follow(run, index.directories, index.streamKey, true);
  if (index.listsOnlyActiveOpenings) run.sawActiveOpeningsFeed = true;
  const ownCards = pageCardsOf(index);
  if (ownCards.length) {
    const pageCards = await addDeclaredFeed(index, ownCards);
    await acceptCards(index, pageCards, false);
    return;
  }
  if (parsed.directories.length) {
    run.recognized = true;
    if (!index.directories.length) run.emptyConfirmed = true;
    closeIndexPage(index, []);
    return;
  }
  const unlisted = readUnlistedPage(page, run.input.lane);
  if (unlisted.reportsNoOpenings) {
    run.recognized = true;
    run.emptyConfirmed = true;
    run.notes.push("The site explicitly reports no open positions.");
    closeIndexPage(index, parsed.next);
    return;
  }
  const own = await readOwnFeed(run.input, page, url);
  run.notes.push(...own.notes);
  if (!own.feed && own.notes.length) leaveUnfinished(index);
  if (own.feed?.cards.length) {
    await acceptCards(index, markActiveOpenings(index, own.feed.cards), true);
    return;
  }
  if (own.feed) {
    // The page's own published list is empty: no browser can find more.
    run.recognized = true;
    run.emptyConfirmed = true;
    closeIndexPage(index, parsed.next);
    return;
  }
  closePageWithoutCards(index, unlisted.settled, findPortals(index));
}
