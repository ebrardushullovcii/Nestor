import type { ListingCard, ListingSearchReader } from "@nestor/contracts";
import { blockedByCheck } from "../shared/bot-check";
import {
  declaredFeedUrls,
  feedDescribesPage,
  readDeclaredFeed,
} from "../feeds/declared-feed";
import { listingSignInRequired } from "../html/elements";
import { readCleanPageText } from "../html/clean-page-text";
import { readListingHtml } from "../html/read-listing-html";
import { readInventoryHtml } from "../html/read-inventory";
import { listingPageText } from "../html/listing-page-text";
import { readFailure } from "../feeds/feed-values";
import { fingerprint } from "../shared/job-identity";

/** How a board words an empty inventory, as a sentence or as a zero count. */
const NO_OPENINGS_TEXT =
  /\b(?:no (?:current |open |available )?(?:jobs|positions|vacancies)|(?:0|zero) (?:open )?(?:jobs|positions|vacancies))\b/iu;

/** A placeholder the page shows while its own script is still filling it in. */
const STILL_LOADING_TEXT = /\b(?:loading|please wait|wird geladen)\b/iu;

/**
 * What a page with no readable cards says about itself. A page ships the
 * markup for every state it can be in: the "no open positions" line, a zero
 * counter and the loading placeholder are all there before its script has
 * fetched the list. Its words only count once nothing is left to load or
 * operate, and only when they are actually shown.
 */
export function readUnlistedPage(
  page: { html: string; visibleText?: string },
  lane: "http" | "browser" | undefined,
) {
  const body = readListingHtml(page.html, "");
  // The placeholder is often a sibling of the list's own section, so the
  // whole page is read for it, not only the part that holds the list.
  // What a browser rendered is the answer even when it is nothing: the
  // markup can still hold words that are not shown.
  const shown = page.visibleText ?? readCleanPageText(page.html);
  const settled =
    Boolean(body.text) &&
    Boolean(shown.trim()) &&
    (lane === "browser" || !body.renderSuggested) &&
    !STILL_LOADING_TEXT.test(body.text) &&
    !STILL_LOADING_TEXT.test(shown) &&
    !body.hasInteractiveContent;
  return {
    settled,
    reportsNoOpenings:
      settled &&
      NO_OPENINGS_TEXT.test(body.text) &&
      NO_OPENINGS_TEXT.test(shown),
  };
}

/** Wait for actual inventory semantics, including script-rendered plain lists. */
export function listingInventoryReady(html: string, url: string): boolean {
  // A passive check may redirect on its own. Let the browser's bounded wait
  // observe the destination before deciding that the site needs the person.
  if (blockedByCheck(html)) return false;
  const inventory = readInventoryHtml(html, url, { id: "ready", label: "" });
  if (
    listingSignInRequired(html) ||
    inventory.cards.length > 0 ||
    inventory.portals.length > 0 ||
    /<input\b[^>]*(?:type\s*=\s*["']search["']|(?:placeholder|aria-label)\s*=\s*["'][^"']*(?:jobs|keywords|roles))/iu.test(
      html,
    )
  )
    return true;
  // The empty-state line can sit in the page beside its loading placeholder.
  const text = listingPageText(html);
  return (
    /\bno (?:current |open |available )?(?:jobs|positions|vacancies)\b/iu.test(
      text,
    ) && !STILL_LOADING_TEXT.test(text)
  );
}

/**
 * A page with no readable cards can declare a feed of itself. A feed that
 * names this page as the one it syndicates is the page's own published list.
 */
export async function readOwnFeed(
  input: ListingSearchReader & { source: { id: string; label: string } },
  page: { html: string; finalUrl: string },
  requestedUrl: string,
): Promise<{
  feed: { url: string; cards: ListingCard[] } | null;
  notes: string[];
}> {
  const notes: string[] = [];
  for (const feedUrl of declaredFeedUrls(page.html, page.finalUrl)) {
    let body: string;
    try {
      body = (await input.readPage(feedUrl, { signal: input.signal })).html;
    } catch (error) {
      input.signal?.throwIfAborted();
      notes.push(
        `The feed ${feedUrl} that ${page.finalUrl} declares could not be read (${readFailure(error)}).`,
      );
      continue;
    }
    const feed = readDeclaredFeed(body, feedUrl);
    if (!feed) {
      notes.push(`The feed at ${feedUrl} did not provide a readable list.`);
      continue;
    }
    const sameOrigin = (left: string, right: string) => {
      const a = URL.parse(left);
      const b = URL.parse(right);
      return Boolean(a && b && a.origin === b.origin);
    };
    const describesThisPage =
      feed.pages.length > 0
        ? feedDescribesPage(feed.pages, [page.finalUrl, requestedUrl])
        : feed.entries.length > 0 &&
          (sameOrigin(feedUrl, page.finalUrl) ||
            sameOrigin(feedUrl, requestedUrl));
    if (!describesThisPage) continue;
    const cards = feed.entries.map(
      (entry): ListingCard => ({
        url: entry.url,
        title: entry.title,
        text: [entry.title, entry.summary].filter(Boolean).join("\n"),
        cardFingerprint: fingerprint(entry.title.trim().toLowerCase()),
        sourceId: input.source.id,
        sourceLabel: input.source.label,
        ...(entry.postedAt ? { postedAt: entry.postedAt } : {}),
        ...(entry.companyHint ? { companyHint: entry.companyHint } : {}),
        ...(entry.locationHint ? { locationHint: entry.locationHint } : {}),
        ...(entry.sourceJobId ? { sourceJobId: entry.sourceJobId } : {}),
        ...(entry.listingText ? { listingText: entry.listingText } : {}),
      }),
    );
    notes.push(
      cards.length
        ? `${cards.length} listing${cards.length === 1 ? " was" : "s were"} read from ${feedUrl}, the feed ${page.finalUrl} publishes of itself; the page showed none without a browser.`
        : `${feedUrl}, the feed ${page.finalUrl} publishes of itself, lists no openings.`,
    );
    return { feed: { url: feedUrl, cards }, notes };
  }
  return { feed: null, notes };
}
