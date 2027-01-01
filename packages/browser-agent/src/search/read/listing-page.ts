import {
  DiscoveryPageReadError,
  type ListingCard,
  type ListingSearchReader,
  type ReadListingResult,
} from "@nestor/contracts";
import { blockedByCheck } from "../shared/bot-check";
import { uncoveredLines } from "../model/repeated-text";
import type { ListingEngineModel } from "../model/ask-model";
import { readCleanPageText } from "../html/clean-page-text";
import { readListingHtml } from "../html/read-listing-html";
import { htmlToPlainText } from "../html/html-to-text";
import { readListingPublication } from "../html/listing-page-text";
import { readAtsListing } from "../feeds/ats-posting";

// A card can wait behind every other posting at its source. Carry the parsed
// page facts into the streamed read without retaining every document's HTML
// and scripts. These fields belong to the in-memory read, not the saved job.
export const screenedPage = Symbol("screenedPage");

export type ScreenedCard = ListingCard & {
  [screenedPage]?: {
    finalUrl: string;
    pageText: string;
    publication: ReturnType<typeof publicationFor>;
  };
};

/**
 * The text a page shows: what the browser rendered, or from the markup alone
 * its text without the parts the markup itself marks as hidden.
 */
export function cleanTextForRead(page: {
  html: string;
  visibleText?: string;
}): string {
  return page.visibleText?.trim()
    ? page.visibleText
    : readCleanPageText(page.html);
}

/** The site itself answered that the listing was removed. */
export function isGone(error: unknown): boolean {
  return (
    error instanceof DiscoveryPageReadError &&
    (error.status === 404 || error.status === 410)
  );
}

// The HTML reader preserves list rows while JSON-LD renders them with
// bullets or flattened single-line prose. Keep only genuinely missing
// lines/clauses so duplicate JSON-LD bodies never bloat saved descriptions or
// page_read requests, while preserving exact wording for differing claims.
function additionalDescription(visible: string, published?: string) {
  if (!published || !visible) return published;
  const prose = (value: string) =>
    value
      .replace(/^[ \t]*(?:[•·▪▫◦‣⁃*–—-][ \t]+)+/gmu, "")
      .replace(/\s+/gu, " ")
      .trim();
  const shown = prose(visible);
  const lines = published.trim().split(/\n+/u);
  let cursor = 0;
  const missing: string[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const part = prose(trimmed)
      .replace(/(?:…|\.{3})$/u, "")
      .trimEnd();
    if (!part) continue;
    const start = shown.indexOf(part, cursor);
    if (start >= 0) {
      cursor = start + part.length;
      continue;
    }
    const remainder = uncoveredLines(trimmed, visible);
    if (remainder) missing.push(remainder);
  }
  return missing.join("\n");
}

export function listingRendered(html: string, card: ListingCard) {
  if (blockedByCheck(html)) return false;
  const detail = readListingHtml(html, card.title, undefined, card.url);
  return detail.detailHeading && Boolean(detail.text);
}

export function publicationFor(
  page: Awaited<ReturnType<ListingSearchReader["readPage"]>>,
  expectedTitle: string,
) {
  return readListingPublication({
    html: page.html,
    url: page.finalUrl,
    expectedTitle,
  });
}

/** What the listing reader gets. */
export type ReadListingsInput = ListingEngineModel &
  ListingSearchReader & {
    cards: readonly ListingCard[];
    lane?: "http" | "browser";
    /** A live browser agent is available to continue a passive read. */
    continueInBrowser?: boolean;
    /**
     * Each finished group of cards with its complete result, as soon as it
     * is read, so the caller can keep it before the other groups end.
     */
    onRead?: (
      cards: readonly ListingCard[],
      result: ReadListingResult,
    ) => Promise<void> | void;
  };

/** A listing page that was read, with the facts its markup states. */
export type Read = Extract<
  Awaited<ReturnType<typeof readListingPage>>,
  { kind: "read" }
>["read"];

/** Opens one listing and takes what its page states without a model. */
export async function readListingPage(
  input: ReadListingsInput,
  original: ListingCard,
) {
  let card: ScreenedCard = original;
  try {
    if (input.lane !== "browser" && !card.listingText)
      card = (await readAtsListing(input, card)) ?? card;
    // A browser retry needs the rendered page, even if screening
    // cached a body from the original HTTP response.
    const render = input.lane === "browser" && !card.providerFacts;
    const cachedBody = render ? undefined : card.listingText;
    const screened = cachedBody ? card[screenedPage] : undefined;
    let page: Awaited<ReturnType<ListingSearchReader["readPage"]>> =
      (render ? undefined : card.listingPage) ??
      (cachedBody
        ? { html: "", finalUrl: screened?.finalUrl ?? card.url }
        : await input.readPage(card.url, {
            signal: input.signal,
            rendered: input.lane === "browser",
            ...(render
              ? { ready: (html: string) => listingRendered(html, card) }
              : {}),
          }));
    let body: ReturnType<typeof readListingHtml> = cachedBody
      ? {
          text: htmlToPlainText(cachedBody),
          hasInteractiveContent: false,
          detailHeading: true,
          renderSuggested: false,
        }
      : readListingHtml(page.html, card.title, page.visibleText, page.finalUrl);
    // A script shell can already carry the entire posting in its head.
    // Read these facts before deciding there is no content to hand over.
    let published = screened?.publication ?? publicationFor(page, card.title);
    if (
      !input.continueInBrowser &&
      body.renderSuggested &&
      !body.text &&
      !published.structured?.description &&
      !published.descriptions.length
    ) {
      if (input.lane !== "browser")
        throw new Error("This listing needs a browser read.");
      page = await input.readPage(card.url, {
        signal: input.signal,
        rendered: true,
        ready: (html) => listingRendered(html, card),
      });
      body = readListingHtml(
        page.html,
        card.title,
        page.visibleText,
        page.finalUrl,
      );
      published = publicationFor(page, card.title);
    }
    const { structured, descriptions } = published;
    const links = body.scopedLinks ?? published.links;
    // A visible heading or byline can coexist with a body published
    // only in JSON-LD. Keep both sources when they differ.
    const extra = additionalDescription(body.text, structured?.description);
    if (extra) {
      body.text = body.text
        ? `${body.text}\n\nPublished description:\n${extra}`
        : extra;
      body.detailHeading = true;
    }
    const cleanPageText =
      screened?.pageText ??
      (body.scopedLinks ? body.text : cleanTextForRead(page));
    if (
      input.continueInBrowser &&
      body.renderSuggested &&
      !body.text &&
      !descriptions.length &&
      !cleanPageText.trim()
    ) {
      return {
        kind: "failure" as const,
        failure: {
          url: card.url,
          reason:
            "The browser loaded a script shell without visible listing content.",
          requiresBrowser: true,
        },
      };
    }
    if (!body.text && !descriptions.length && !input.continueInBrowser)
      throw new Error("The page did not contain readable listing text.");
    // Release raw HTML and visibleText once structured facts and clean text
    // are extracted so multi-MB page bodies are not pinned across batches.
    const retainedCard =
      card.listingPage || card[screenedPage] ? { ...card } : card;
    if (retainedCard.listingPage) delete retainedCard.listingPage;
    if (retainedCard[screenedPage]) delete retainedCard[screenedPage];
    return {
      kind: "read" as const,
      read: {
        card: retainedCard,
        page: { finalUrl: page.finalUrl },
        cleanPageText,
        body,
        structured,
        links,
        descriptions,
        observedAt: new Date().toISOString(),
      },
    };
  } catch (error) {
    input.signal?.throwIfAborted();
    // The site's own answer that the posting was removed: recorded
    // closed, never re-requested in a browser or read by a model.
    if (
      error instanceof DiscoveryPageReadError &&
      (error.status === 404 || error.status === 410)
    ) {
      return { kind: "closed" as const, url: original.url };
    }
    const isRateLimited =
      error instanceof DiscoveryPageReadError &&
      (error.rateLimited || error.status === 429);
    return {
      kind: "failure" as const,
      failure: {
        url: original.url,
        reason: error instanceof Error ? error.message : String(error),
        ...(isRateLimited
          ? {
              rateLimited: true,
              ...(error.retryAfterMs !== undefined
                ? { retryAfterMs: error.retryAfterMs }
                : {}),
              ...(error.pacingHost ? { pacingHost: error.pacingHost } : {}),
            }
          : input.lane !== "browser" || input.continueInBrowser
            ? { requiresBrowser: true }
            : {}),
      },
    };
  }
}
