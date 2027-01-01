import { uncoveredLines, withoutRepeatedBlocks } from "../model/repeated-text";
import type { getSourcePageChromeMap } from "./listing-page-chrome";
import {
  establishSourcePageChrome,
  pageHasAllLinks,
  pageReadSourceKey,
} from "./listing-page-chrome";
import { batches } from "../model/ask-model";
import type { ReadListingsInput, Read } from "./listing-page";
import {
  encodePageTextWithShared,
  sharePageText,
  splitLinksOnEveryPage,
} from "../model/shared-page-text";

/** A read page with the repeated site parts worked out, ready for the model. */
export type PreparedRead = {
  read: Read;
  sourceKey: string;
  chromeKey: string;
  pageText: string;
  links: Array<{ label: string; url: string }>;
  description?: string;
};

export type SourceChromeMap = ReturnType<typeof getSourcePageChromeMap>;

type SourceChrome = NonNullable<ReturnType<SourceChromeMap["get"]>>;

/** The site parts this group shares, learned from its own pages. */
function groupChrome(group: readonly PreparedRead[]) {
  return establishSourcePageChrome(
    group.map((item) => ({
      pageText: item.pageText,
      links: item.links,
      redirected: Boolean(
        item.read.page.finalUrl &&
        item.read.page.finalUrl !== item.read.card.url,
      ),
    })),
  );
}

/** Learns or corrects what every page of this source repeats. */
function learnSourceChrome(
  chromeMap: SourceChromeMap,
  chromeKey: string,
  group: readonly PreparedRead[],
  /** What the same source showed in the other lane, when this lane keeps its own. */
  otherLane: SourceChrome | undefined,
) {
  const existingChrome = chromeMap.get(chromeKey);
  if (!existingChrome) {
    if (group.length >= 2) {
      const { sharedText, sharedLinks } = groupChrome(group);
      if (sharedText.length > 0 || sharedLinks.length > 0) {
        chromeMap.set(chromeKey, { sharedText, sharedLinks });
      }
    } else if (group.length === 1) {
      const first = group[0];
      if (!first) return;
      const inheritedLinks =
        otherLane?.sharedLinks.length &&
        pageHasAllLinks(first.links, otherLane.sharedLinks)
          ? otherLane.sharedLinks
          : [];
      chromeMap.set(chromeKey, {
        sharedText: [],
        sharedLinks: inheritedLinks,
        seed: {
          url: first.read.page.finalUrl,
          pageText: first.pageText,
          links: first.links,
        },
      });
    }
  } else if (
    existingChrome.seed &&
    // Re-reading a single posting cannot establish shared site text.
    group.some((item) => item.read.page.finalUrl !== existingChrome.seed!.url)
  ) {
    const sampleTexts = [
      existingChrome.seed.pageText,
      ...group.map((item) => item.pageText),
    ];
    const sampleLinks = [
      existingChrome.seed.links,
      ...group.map((item) => item.links),
    ];
    let sharedText = sharePageText(sampleTexts).shared;
    let sharedLinks = splitLinksOnEveryPage(sampleLinks).shared;
    if (
      sharedText.length === 0 &&
      sharedLinks.length === 0 &&
      group.length >= 2
    ) {
      // Recover if the single-page seed was an outlier/redirect page.
      const established = groupChrome(group);
      sharedText = established.sharedText;
      sharedLinks = established.sharedLinks;
    }
    if (
      sharedLinks.length === 0 &&
      existingChrome.sharedLinks.length > 0 &&
      group.every((item) =>
        pageHasAllLinks(item.links, existingChrome.sharedLinks),
      )
    ) {
      sharedLinks = existingChrome.sharedLinks;
    }
    if (sharedText.length > 0 || sharedLinks.length > 0) {
      chromeMap.set(chromeKey, { sharedText, sharedLinks });
    } else if (group.length > 0) {
      const latest = group.at(-1);
      if (!latest) return;
      existingChrome.seed = {
        url: latest.read.page.finalUrl,
        pageText: latest.pageText,
        links: latest.links,
      };
    }
  }
}

/** How much of the page is sent beyond what every page of the source shares. */
function pageReadWeight(
  item: PreparedRead,
  activeChrome: SourceChrome | undefined,
  sharedLinkKeys: ReadonlySet<string> | null,
): number {
  let unsharedPageTextChars = item.pageText.length;
  if (activeChrome?.sharedText.length) {
    const encoded = encodePageTextWithShared(
      item.pageText,
      activeChrome.sharedText,
    );
    if (Array.isArray(encoded)) {
      unsharedPageTextChars = encoded.reduce<number>(
        (sum, part) => sum + (typeof part === "string" ? part.length : 4),
        0,
      );
    }
  }
  let ownLinksChars = 0;
  const omitSharedLinks = Boolean(
    sharedLinkKeys &&
    activeChrome?.sharedLinks.length &&
    pageHasAllLinks(item.links, activeChrome.sharedLinks),
  );
  for (const link of item.links) {
    if (omitSharedLinks && sharedLinkKeys!.has(`${link.label}\n${link.url}`))
      continue;
    ownLinksChars += link.label.length + link.url.length + 24;
  }
  const metaChars = item.read.descriptions.reduce(
    (sum, text) => sum + text.length,
    0,
  );
  const estimated =
    unsharedPageTextChars +
    ownLinksChars +
    item.read.card.text.length +
    (item.description?.length ?? 0) +
    metaChars;
  return Math.max(item.read.body.text.length, estimated);
}

/** Requests for one source: pages that share its parts first, each batch small enough to read. */
export function batchSource(
  input: ReadListingsInput,
  chromeMap: SourceChromeMap,
  sourceKey: string,
  group: PreparedRead[],
): PreparedRead[][] {
  const baseChromeKey = `${input.conversationKey ?? ""}\n${sourceKey}`;
  const baseChrome = chromeMap.get(baseChromeKey);
  // Keep cross-lane sharing when HTTP and browser text match; only fall back
  // to a lane-scoped chrome entry when an already-established chrome entry
  // matches zero pages in this lane (e.g. browser innerText vs HTML text).
  const useLaneChrome = Boolean(
    input.lane &&
    baseChrome &&
    !baseChrome.seed &&
    baseChrome.sharedText.length > 0 &&
    !group.some((item) =>
      Array.isArray(
        encodePageTextWithShared(item.pageText, baseChrome.sharedText),
      ),
    ),
  );
  const chromeKey = useLaneChrome
    ? `${baseChromeKey}\n${input.lane}`
    : baseChromeKey;
  if (useLaneChrome) {
    for (const item of group) item.chromeKey = chromeKey;
  }
  learnSourceChrome(
    chromeMap,
    chromeKey,
    group,
    useLaneChrome ? baseChrome : undefined,
  );
  const activeChrome = chromeMap.get(chromeKey);
  // Partition pages matching the pinned link prefix ahead of outlier pages so
  // a single page missing a nav link does not invalidate linksOnEveryPage for
  // an otherwise normal multi-page batch.
  const orderedGroup =
    activeChrome?.sharedLinks.length && group.length > 1
      ? [
          ...group.filter((item) =>
            pageHasAllLinks(item.links, activeChrome.sharedLinks),
          ),
          ...group.filter(
            (item) => !pageHasAllLinks(item.links, activeChrome.sharedLinks),
          ),
        ]
      : group;
  const sharedLinkKeys = activeChrome?.sharedLinks.length
    ? new Set(
        activeChrome.sharedLinks.map((link) => `${link.label}\n${link.url}`),
      )
    : null;
  return batches(
    orderedGroup,
    32,
    (item) => pageReadWeight(item, activeChrome, sharedLinkKeys),
    40000,
  );
}

/** Works out the text, links and site key of a read page. */
export function prepareRead(
  input: ReadListingsInput,
  read: Read,
): PreparedRead {
  const pageText = withoutRepeatedBlocks(read.cleanPageText);
  const description = withoutRepeatedBlocks(read.body.text);
  const missingDescription = uncoveredLines(description, pageText);
  const sourceKey = pageReadSourceKey(
    read.card.sourceId,
    read.page.finalUrl,
    read.card.url,
  );
  return {
    read,
    sourceKey,
    chromeKey: `${input.conversationKey ?? ""}\n${sourceKey}`,
    pageText,
    links: read.links,
    ...(missingDescription ? { description: missingDescription } : {}),
  };
}
