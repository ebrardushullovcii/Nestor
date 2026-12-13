import type { KnownJobUrlLookup } from "@nestor/contracts";
import type { ApplyFormObservation } from "../apply/types";
import { postingRouteHash } from "./job-identity";

export type KnownPostingStatus =
  | "applied"
  | "shortlisted"
  | "resume"
  | "hidden"
  | "saved";

export interface KnownPostingMatch {
  status: KnownPostingStatus;
  /** True when post-`found` (shortlisted/resume/applied/hidden) or holding an active/terminal application. */
  locked: boolean;
  /** How persisted state matched this posting. */
  matchedBy: "url" | "source_job_id" | "company_title";
  /** False when an unapplied saved row lacks a complete full read and still needs reading. */
  complete?: boolean;
}

export interface KnownPostingQuery {
  url?: string | null | undefined;
  sourceId?: string | null | undefined;
  sourceJobId?: string | null | undefined;
  company?: string | null | undefined;
  title?: string | null | undefined;
  /** Raw visible lines from a listing card for source-scoped normalized (company, title) matching. */
  cardLines?: readonly string[] | undefined;
}

export type KnownPostingDetailsLookup = (
  queries: readonly KnownPostingQuery[],
) => Promise<ReadonlyMap<number, KnownPostingMatch>>;

export interface KnownJobUrlLookupWithDetails extends KnownJobUrlLookup {
  lookupKnownPostings?: KnownPostingDetailsLookup;
}

export interface KnownPostingViewCounts {
  totalCards: number;
  newCards: number;
  alreadyKnown: number;
  applied: number;
  shortlisted: number;
  resume: number;
  hidden: number;
  saved: number;
  /** Fuzzy `(company, title)` hints that do not prove an exact URL/ID match and never subtract from `newCards`. */
  sameRoleHints?: number;
}

export interface AnnotatedKnownView {
  observation: ApplyFormObservation;
  counts: KnownPostingViewCounts;
  summaryLine: string | null;
  linkStatuses: ReadonlyMap<string, KnownPostingMatch>;
}

const PAGE_ITEM_RE = /\[Page item (\d+)\]\n([\s\S]*?)\[End page item \1\]/gu;
const ITEM_ARROW_LINK_RE = /→ (https?:\/\/[^\s<>]+)/gu;
const ITEM_DATA_URL_RE = /\[data-job-url:\s*(https?:\/\/[^\s\]<>]+)\]/giu;
const ITEM_DATA_ID_RE = /\[data-job-id:\s*([^\]\n]+)\]/iu;

const STATUS_PRIORITY: Record<KnownPostingStatus, number> = {
  applied: 5,
  resume: 4,
  shortlisted: 3,
  hidden: 2,
  saved: 1,
};

/** Extract attached structured DB posting-status lookup when supplied by the orchestrator. */
export function extractKnownPostingDetailsLookup(
  lookup?: KnownJobUrlLookup,
): KnownPostingDetailsLookup | undefined {
  if (!lookup || typeof lookup !== "function") return undefined;
  const candidate = lookup as KnownJobUrlLookupWithDetails;
  return typeof candidate.lookupKnownPostings === "function"
    ? candidate.lookupKnownPostings
    : undefined;
}

/** Preserve listing parameters, path case and hash routes. */
export function postingUrlKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
    parsed.hash = postingRouteHash(parsed);
    for (const name of [...parsed.searchParams.keys()])
      if (name.toLowerCase().startsWith("utm_"))
        parsed.searchParams.delete(name);
    parsed.searchParams.sort();
    return parsed.href;
  } catch {
    return url;
  }
}

export async function onlyNewJobs<T extends { canonicalUrl: string }>(
  jobs: readonly T[],
  lookup?: KnownJobUrlLookup,
): Promise<T[]> {
  if (!lookup || !jobs.length) return [...jobs];
  const known = new Set(
    (await lookup(jobs.map((job) => job.canonicalUrl))).map(postingUrlKey),
  );
  return jobs.filter((job) => !known.has(postingUrlKey(job.canonicalUrl)));
}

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

function strongerMatch(
  left: KnownPostingMatch | undefined,
  right: KnownPostingMatch | undefined,
): KnownPostingMatch | undefined {
  if (!left) return right;
  if (!right) return left;
  if (STATUS_PRIORITY[right.status] > STATUS_PRIORITY[left.status]) {
    return right;
  }
  if (
    STATUS_PRIORITY[right.status] === STATUS_PRIORITY[left.status] &&
    left.matchedBy === "company_title" &&
    right.matchedBy !== "company_title"
  ) {
    return right;
  }
  return left;
}

export function formatKnownStatusLabel(match: KnownPostingMatch): string {
  const base =
    match.status === "applied"
      ? "already applied"
      : match.status === "shortlisted" || match.status === "resume"
        ? "already shortlisted"
        : match.status === "hidden"
          ? "already hidden"
          : match.complete === false
            ? "already saved — incomplete"
            : "already saved";
  return match.matchedBy === "company_title" ? `${base} — same role` : base;
}

export function formatKnownStatusBadge(match: KnownPostingMatch): string {
  return `[${formatKnownStatusLabel(match)}]`;
}

export function emptyKnownViewCounts(): KnownPostingViewCounts {
  return {
    totalCards: 0,
    newCards: 0,
    alreadyKnown: 0,
    applied: 0,
    shortlisted: 0,
    resume: 0,
    hidden: 0,
    saved: 0,
    sameRoleHints: 0,
  };
}

export function recordKnownMatchInCounts(
  counts: KnownPostingViewCounts,
  match: KnownPostingMatch,
): void {
  // Fuzzy `(company, title)` hints must not inflate exact `alreadyKnown` counts
  // or reduce `newCards`: distinct openings can share a company and title.
  if (match.matchedBy === "company_title") {
    counts.sameRoleHints = (counts.sameRoleHints ?? 0) + 1;
    return;
  }
  counts.alreadyKnown += 1;
  switch (match.status) {
    case "applied":
      counts.applied += 1;
      break;
    case "shortlisted":
      counts.shortlisted += 1;
      break;
    case "resume":
      counts.resume += 1;
      break;
    case "hidden":
      counts.hidden += 1;
      break;
    case "saved":
      counts.saved += 1;
      break;
  }
}

export function formatKnownStatusBreakdown(
  counts: Pick<
    KnownPostingViewCounts,
    "applied" | "shortlisted" | "resume" | "hidden" | "saved"
  >,
): string {
  const parts: string[] = [];
  if (counts.applied > 0) parts.push(`${counts.applied} already applied`);
  const shortlistedTotal = counts.shortlisted + counts.resume;
  if (shortlistedTotal > 0)
    parts.push(`${shortlistedTotal} already shortlisted`);
  if (counts.saved > 0) parts.push(`${counts.saved} already saved`);
  if (counts.hidden > 0) parts.push(`${counts.hidden} already hidden`);
  return parts.join(", ");
}

export function formatKnownPostingCoverageSummary(
  counts: KnownPostingViewCounts,
): string | null {
  const hints = counts.sameRoleHints ?? 0;
  if (counts.alreadyKnown <= 0 && hints <= 0) return null;
  const breakdown = formatKnownStatusBreakdown(counts);
  const detail = breakdown ? ` (${breakdown})` : "";
  const hintSuffix =
    hints > 0
      ? `; ${hints} possible same-role match${hints === 1 ? "" : "es"}`
      : "";
  if (counts.totalCards > 0) {
    return `Known-posting coverage on this view: ${counts.newCards} new, ${counts.alreadyKnown} already known${detail}${hintSuffix}.`;
  }
  return `Known-posting links on this view: ${counts.alreadyKnown} already known${detail}${hintSuffix}.`;
}

/**
 * Resolves known-posting statuses for a batch of queries via the rich DB lookup
 * when supplied, falling back to URL-only `KnownJobUrlLookup` + in-run URLs.
 */
export async function resolveKnownPostingMatches(
  queries: readonly KnownPostingQuery[],
  lookup?: KnownJobUrlLookup,
  inRunKnownKeys?: ReadonlySet<string>,
): Promise<Map<number, KnownPostingMatch>> {
  const results = new Map<number, KnownPostingMatch>();
  if (queries.length === 0) return results;

  const richLookup = extractKnownPostingDetailsLookup(lookup);
  if (richLookup) {
    const matched = await richLookup(queries);
    for (const [index, entry] of matched) {
      results.set(index, entry);
    }
  } else if (lookup) {
    const urlsToCheck: string[] = [];
    const seen = new Set<string>();
    for (const query of queries) {
      const url = query.url?.trim();
      if (!url || seen.has(url)) continue;
      seen.add(url);
      urlsToCheck.push(url);
    }
    if (urlsToCheck.length > 0) {
      const knownUrlKeys = new Set(
        (await lookup(urlsToCheck)).map(postingUrlKey),
      );
      for (let index = 0; index < queries.length; index += 1) {
        const url = queries[index]?.url?.trim();
        if (url && knownUrlKeys.has(postingUrlKey(url))) {
          results.set(index, {
            status: "saved",
            locked: false,
            matchedBy: "url",
            complete: true,
          });
        }
      }
    }
  }

  if (inRunKnownKeys && inRunKnownKeys.size > 0) {
    for (let index = 0; index < queries.length; index += 1) {
      if (results.has(index)) continue;
      const url = queries[index]?.url?.trim();
      if (url && inRunKnownKeys.has(`url:${postingUrlKey(url)}`)) {
        results.set(index, {
          status: "saved",
          locked: false,
          matchedBy: "url",
          complete: true,
        });
      }
    }
  }

  return results;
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
