import type { KnownJobUrlLookup } from "@nestor/contracts";
import {
  type KnownPostingMatch,
  type KnownPostingQuery,
  type AnnotatedKnownView,
  postingUrlKey,
  strongerMatch,
  formatKnownStatusLabel,
  formatKnownStatusBadge,
  emptyKnownViewCounts,
  recordKnownMatchInCounts,
  formatKnownPostingCoverageSummary,
  resolveKnownPostingMatches,
} from "./known-postings";
import type { ApplyFormObservation } from "../../page/page-types";

const PAGE_ITEM_RE = /\[Page item (\d+)\]\n([\s\S]*?)\[End page item \1\]/gu;

const ITEM_ARROW_LINK_RE = /→ (https?:\/\/[^\s<>]+)/gu;

const ITEM_DATA_URL_RE = /\[data-job-url:\s*(https?:\/\/[^\s\]<>]+)\]/giu;

const ITEM_DATA_ID_RE = /\[data-job-id:\s*([^\]\n]+)\]/iu;

function extractItemLinks(itemText: string): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const regex of [ITEM_ARROW_LINK_RE, ITEM_DATA_URL_RE]) {
    for (const match of itemText.matchAll(regex)) {
      const url = match[1]?.trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      urls.push(url);
    }
  }
  return urls;
}

function extractItemSourceJobId(itemText: string): string | undefined {
  const match = ITEM_DATA_ID_RE.exec(itemText);
  const raw = match?.[1]?.trim();
  return raw || undefined;
}

function extractItemCardLines(body: string): string[] {
  const lines: string[] = [];
  for (const rawLine of body.split("\n")) {
    const cleaned = rawLine
      .replace(/→\s*https?:\/\/[^\s<>]+/gu, "")
      .replace(/\[data-job-[^\]]+\]/giu, "")
      .replace(/\s+/gu, " ")
      .trim();
    if (cleaned.length >= 2) lines.push(cleaned);
    if (lines.length >= 8) break;
  }
  return lines;
}

/**
 * Annotates a presentation copy of a browser search observation with exact
 * known-posting facts (`[already applied]`, `[already shortlisted]`,
 * `[already saved]`, `[already hidden]`) on visible `[Page item N]` cards and
 * links, plus a factual count summary of `new` vs `already known` cards.
 * Never mutates the input observation.
 */
export async function annotateKnownPostingsOnObservation(
  observation: ApplyFormObservation,
  lookup?: KnownJobUrlLookup,
  inRunKnownKeys?: ReadonlySet<string>,
  sourceId?: string,
): Promise<AnnotatedKnownView> {
  const counts = emptyKnownViewCounts();
  const linkStatuses = new Map<string, KnownPostingMatch>();
  if (!lookup && (!inRunKnownKeys || inRunKnownKeys.size === 0)) {
    return { observation, counts, summaryLine: null, linkStatuses };
  }

  const body = observation.bodyTextExcerpt ?? "";
  const items = [...body.matchAll(PAGE_ITEM_RE)];
  const queries: KnownPostingQuery[] = [];

  type ItemQueryRef = {
    itemIndex: number;
    urlQueryIndexes: number[];
    cardQueryIndex: number | null;
  };
  const itemRefs: ItemQueryRef[] = [];

  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const match = items[itemIndex];
    if (!match) continue;
    const itemBody = match[2] ?? "";
    const urls = extractItemLinks(match[0]);
    const sourceJobId = extractItemSourceJobId(match[0]);
    const cardLines = extractItemCardLines(itemBody);
    const urlQueryIndexes: number[] = [];
    for (const url of urls) {
      urlQueryIndexes.push(queries.length);
      queries.push({
        url,
        ...(sourceId ? { sourceId } : {}),
        ...(sourceJobId ? { sourceJobId } : {}),
      });
    }
    let cardQueryIndex: number | null = null;
    if (cardLines.length > 0 || sourceJobId) {
      cardQueryIndex = queries.length;
      queries.push({
        ...(sourceId ? { sourceId } : {}),
        ...(sourceJobId ? { sourceJobId } : {}),
        ...(cardLines.length > 0 ? { cardLines } : {}),
      });
    }
    itemRefs.push({ itemIndex, urlQueryIndexes, cardQueryIndex });
  }

  const visibleLinks = observation.links ?? [];
  const linkQueryByHrefKey = new Map<string, number>();
  for (const link of visibleLinks) {
    if (
      link.visible === false ||
      !link.href ||
      !/^https?:\/\//iu.test(link.href)
    ) {
      continue;
    }
    const hrefKey = postingUrlKey(link.href);
    if (linkQueryByHrefKey.has(hrefKey)) continue;
    linkQueryByHrefKey.set(hrefKey, queries.length);
    queries.push({
      url: link.href,
      ...(sourceId ? { sourceId } : {}),
    });
  }

  if (queries.length === 0) {
    return { observation, counts, summaryLine: null, linkStatuses };
  }

  const resolved = await resolveKnownPostingMatches(
    queries,
    lookup,
    inRunKnownKeys,
  );

  for (const [hrefKey, queryIndex] of linkQueryByHrefKey) {
    const found = resolved.get(queryIndex);
    if (found) linkStatuses.set(hrefKey, found);
  }

  let annotatedBody = body;
  if (items.length > 0) {
    counts.totalCards = items.length;
    let output = "";
    let cursor = 0;
    let anyCardAnnotated = false;
    for (const ref of itemRefs) {
      const match = items[ref.itemIndex];
      if (!match) continue;
      const start = match.index ?? 0;
      const fullBlock = match[0];
      const itemNum = match[1] ?? "";
      output += body.slice(cursor, start);

      let cardMatch: KnownPostingMatch | undefined;
      for (const queryIndex of ref.urlQueryIndexes) {
        cardMatch = strongerMatch(cardMatch, resolved.get(queryIndex));
      }
      if (!cardMatch && ref.cardQueryIndex !== null) {
        cardMatch = resolved.get(ref.cardQueryIndex);
      }

      // A badge on the whole item would mark its other destinations as
      // already saved too. The individual links still carry their status.
      const mixed =
        ref.urlQueryIndexes.length > 0 &&
        (hasPageTarget(fullBlock) ||
          ref.urlQueryIndexes.some((index) => !resolved.has(index)));
      if (cardMatch && !mixed) {
        anyCardAnnotated = true;
        recordKnownMatchInCounts(counts, cardMatch);
        if (cardMatch.matchedBy === "company_title") {
          counts.newCards += 1;
        }
        const badge = formatKnownStatusBadge(cardMatch);
        const header = `[Page item ${itemNum}]`;
        output += `${header} ${badge}${fullBlock.slice(header.length)}`;
      } else {
        counts.newCards += 1;
        output += fullBlock;
      }
      cursor = start + fullBlock.length;
    }
    if (anyCardAnnotated) {
      annotatedBody = output + body.slice(cursor);
    }
  } else if (linkStatuses.size > 0) {
    for (const status of linkStatuses.values()) {
      recordKnownMatchInCounts(counts, status);
    }
  }

  let annotatedLinks = observation.links;
  if (linkStatuses.size > 0 && visibleLinks.length > 0) {
    annotatedLinks = visibleLinks.map((link) => {
      if (link.visible === false || !link.href) return link;
      const matched = linkStatuses.get(postingUrlKey(link.href));
      if (!matched) return link;
      return {
        ...link,
        knownStatus: formatKnownStatusLabel(matched),
      };
    });
  }

  const summaryLine = formatKnownPostingCoverageSummary(counts);
  const annotatedObservation =
    annotatedBody !== body || annotatedLinks !== observation.links
      ? {
          ...observation,
          bodyTextExcerpt: annotatedBody,
          links: annotatedLinks,
        }
      : observation;

  return {
    observation: annotatedObservation,
    counts,
    summaryLine,
    linkStatuses,
  };
}

/** An observed control may lead to a separate posting without an anchor. */
function hasPageTarget(item: string): boolean {
  return item.includes("[Page target ");
}

/** Omit whole semantic HTML items only when every destination is accounted for. */
export async function omitKnownListingItems(
  text: string,
  lookup: KnownJobUrlLookup,
): Promise<{
  text: string;
  skippedUrls: string[];
  totalItems: number;
  skippedItems: number;
  remainingItems: number;
}> {
  const items = [...text.matchAll(PAGE_ITEM_RE)];
  const urls = [...new Set(items.flatMap((item) => extractItemLinks(item[0])))];
  if (!urls.length) {
    return {
      text,
      skippedUrls: [],
      totalItems: items.length,
      skippedItems: 0,
      remainingItems: items.length,
    };
  }
  const requested = new Set(urls.map(postingUrlKey));
  const known = new Set(
    (await lookup(urls)).map(postingUrlKey).filter((url) => requested.has(url)),
  );
  const skipped = new Set<string>();
  let skippedItems = 0;
  let output = "";
  let end = 0;
  for (const item of items) {
    output += text.slice(end, item.index);
    const itemUrls = extractItemLinks(item[0]);
    if (
      itemUrls.length &&
      !hasPageTarget(item[0]) &&
      itemUrls.every((url) => known.has(postingUrlKey(url)))
    ) {
      itemUrls.forEach((url) => skipped.add(url));
      skippedItems += 1;
    } else {
      output += item[0];
    }
    end = item.index + item[0].length;
  }
  return {
    text: output + text.slice(end),
    skippedUrls: [...skipped],
    totalItems: items.length,
    skippedItems,
    remainingItems: items.length - skippedItems,
  };
}
