import {
  sharePageText,
  splitLinksOnEveryPage,
} from "../model/shared-page-text";

// Reuse navigation text and links only inside the same search or model client.
// The actual encoding still verifies the common content against every page.
interface SourcePageChrome {
  sharedText: string[];
  sharedLinks: Array<{ label: string; url: string }>;
  /** Single-page sample saved until a second page from the same source arrives. */
  seed?: {
    url: string;
    pageText: string;
    links: Array<{ label: string; url: string }>;
  };
}

const sourcePageChromeByScope = new WeakMap<
  object,
  Map<string, SourcePageChrome>
>();

export function getSourcePageChromeMap(
  scope: object,
): Map<string, SourcePageChrome> {
  let map = sourcePageChromeByScope.get(scope);
  if (!map) {
    map = new Map();
    sourcePageChromeByScope.set(scope, map);
  }
  return map;
}

export function pageReadSourceKey(
  sourceId: string,
  finalUrl: string,
  cardUrl: string,
): string {
  const host = (
    URL.parse(finalUrl)?.hostname.toLowerCase() ??
    URL.parse(cardUrl)?.hostname.toLowerCase() ??
    ""
  ).replace(/^www\.(?=[^/])/u, "");
  return `${sourceId}\n${host}`;
}

export function establishSourcePageChrome(
  group: ReadonlyArray<{
    pageText: string;
    links: Array<{ label: string; url: string }>;
    redirected: boolean;
  }>,
): {
  sharedText: string[];
  sharedLinks: Array<{ label: string; url: string }>;
} {
  const nonRedirected = group.filter((item) => !item.redirected);
  const sample = nonRedirected.length >= 2 ? nonRedirected : group;
  let sharedText = sharePageText(sample.map((item) => item.pageText)).shared;
  let sharedLinks = splitLinksOnEveryPage(
    sample.map((item) => item.links),
  ).shared;

  // Recover consensus site chrome when 1–2 outlier/template-variant pages in a
  // multi-page initial group break the strict all-pages intersection.
  if (sample.length >= 3) {
    const minCount = Math.max(2, Math.ceil(sample.length * 0.6));
    if (sharedText.length === 0) {
      const lineCounts = new Map<string, number>();
      const pageLines = sample.map((item) => {
        const lines = item.pageText.split("\n");
        for (const line of new Set(lines)) {
          if (!line.trim()) continue;
          lineCounts.set(line, (lineCounts.get(line) ?? 0) + 1);
        }
        return lines;
      });
      const majorityLines = new Set(
        [...lineCounts.entries()]
          .filter(([, count]) => count >= minCount)
          .map(([line]) => line),
      );
      if (majorityLines.size >= 2) {
        const consensus = sample.filter((_, index) => {
          const lines = pageLines[index];
          if (!lines) return false;
          let consecutive = 0;
          for (const line of lines) {
            if (line.trim() && majorityLines.has(line)) {
              consecutive += 1;
              if (consecutive >= 2) return true;
            } else if (line.trim()) {
              consecutive = 0;
            }
          }
          return false;
        });
        if (consensus.length >= minCount && consensus.length < sample.length) {
          sharedText = sharePageText(
            consensus.map((item) => item.pageText),
          ).shared;
        }
      }
    }
    const linkKey = (link: { label: string; url: string }) =>
      `${link.label}\n${link.url}`;
    const linkCounts = new Map<string, number>();
    const pageLinkSets = sample.map((item) => {
      const set = new Set(item.links.map(linkKey));
      for (const key of set)
        linkCounts.set(key, (linkCounts.get(key) ?? 0) + 1);
      return set;
    });
    const majorityLinkKeys = [...linkCounts.entries()]
      .filter(([, count]) => count >= minCount)
      .map(([key]) => key);
    if (majorityLinkKeys.length > sharedLinks.length) {
      const consensusLinkPages = sample.filter((_, index) => {
        const present = pageLinkSets[index];
        if (!present) return false;
        let hits = 0;
        for (const key of majorityLinkKeys) if (present.has(key)) hits += 1;
        return hits >= Math.ceil(majorityLinkKeys.length * 0.5);
      });
      if (
        consensusLinkPages.length >= minCount &&
        consensusLinkPages.length < sample.length
      ) {
        const candidateLinks = splitLinksOnEveryPage(
          consensusLinkPages.map((item) => item.links),
        ).shared;
        if (candidateLinks.length > sharedLinks.length) {
          sharedLinks = candidateLinks;
        }
      }
    }
  }

  return { sharedText, sharedLinks };
}

export function pageHasAllLinks(
  links: ReadonlyArray<{ label: string; url: string }>,
  required: ReadonlyArray<{ label: string; url: string }>,
): boolean {
  if (!required.length) return true;
  const present = new Set(links.map((link) => `${link.label}\n${link.url}`));
  return required.every((link) => present.has(`${link.label}\n${link.url}`));
}
