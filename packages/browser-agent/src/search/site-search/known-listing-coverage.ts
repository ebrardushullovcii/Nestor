import type { JobPosting, KnownJobUrlLookup } from "@nestor/contracts";
import {
  emptyKnownViewCounts,
  extractKnownPostingDetailsLookup,
  formatKnownPostingCoverageSummary,
  formatKnownStatusBadge,
  formatKnownStatusBreakdown,
  postingUrlKey,
  recordKnownMatchInCounts,
  resolveKnownPostingMatches,
  type KnownPostingMatch,
  type KnownPostingViewCounts,
} from "../shared/known-postings";
import { moreListingsLabel } from "./rendered-inventory";
import { omitKnownListingItems } from "../shared/known-on-page";

export interface FilteredKnownExtractionInput {
  pageText: string;
  lookupKnownUrls?: KnownJobUrlLookup | undefined;
  sourceId?: string | undefined;
  knownKeys: ReadonlySet<string>;
  pendingMechanical: ReadonlySet<string>;
  rejectedUrlKeys: ReadonlySet<string>;
}

export interface FilteredKnownExtractionResult {
  pageText: string;
  savedListingsSkipped: number;
  allStructuredItemsKnown: boolean;
  counts: KnownPostingViewCounts;
  omittedNormalizedUrls: string[];
}

// A known list item says nothing about the remaining page. Leave every
// other line for extraction except standalone forward pagination links.
function hasUnframedListingContent(remainingText: string): boolean {
  return remainingText.split("\n").some((line) => {
    if (!line.trim()) return false;
    const arrow = line.lastIndexOf(" → ");
    return arrow < 0 || !moreListingsLabel(line.slice(0, arrow));
  });
}

/**
 * Strips locked DB `[Page item N]` listing blocks (applied, complete
 * shortlisted/resume/active-app, person-hidden) and items already collected in
 * this run before LLM extraction on search-results pages. Unapplied `found`
 * rows stay in `pageText` so downstream `prepareListingCards` can still detect
 * closures, refresh changed cards, and report accurate `seen`/`alreadySaved`
 * counts. Signals the zero-LLM fast-path only when every structured card was
 * omitted and only forward pagination links remain outside item wrappers.
 */
export async function filterStructuredKnownItemsForExtraction(
  input: FilteredKnownExtractionInput,
): Promise<FilteredKnownExtractionResult> {
  const counts = emptyKnownViewCounts();
  const richLookup = extractKnownPostingDetailsLookup(input.lookupKnownUrls);
  const omittedMatchByUrl = new Map<string, KnownPostingMatch>();

  const unseen = await omitKnownListingItems(input.pageText, async (urls) => {
    const skipUrls: string[] = [];
    const skipSeen = new Set<string>();
    const markSkip = (url: string, match: KnownPostingMatch) => {
      const norm = postingUrlKey(url);
      if (input.rejectedUrlKeys.has(norm) || skipSeen.has(norm)) return;
      skipSeen.add(norm);
      omittedMatchByUrl.set(norm, match);
      skipUrls.push(url);
    };
    if (richLookup && urls.length > 0) {
      const matched = await richLookup(
        urls.map((url) => ({
          url,
          ...(input.sourceId ? { sourceId: input.sourceId } : {}),
        })),
      );
      for (const [index, match] of matched) {
        // Only omit locked postings (applied, complete shortlisted/resume,
        // person-hidden) here; unapplied `found` rows stay visible so
        // downstream closure detection, genuine edit refreshes, and
        // `seen`/`alreadySaved` accounting stay exact.
        if (!match.locked) continue;
        const url = urls[index];
        if (url) markSkip(url, match);
      }
    } else if (input.lookupKnownUrls && urls.length > 0) {
      const matchedUrls = await input.lookupKnownUrls(urls);
      for (const url of matchedUrls) {
        markSkip(url, {
          status: "saved",
          locked: false,
          matchedBy: "url",
          complete: true,
        });
      }
    }
    for (const url of urls) {
      const key = `url:${postingUrlKey(url)}`;
      if (input.knownKeys.has(key) && !input.pendingMechanical.has(key)) {
        markSkip(url, {
          status: "saved",
          locked: false,
          matchedBy: "url",
          complete: true,
        });
      }
    }
    return skipUrls;
  });

  counts.totalCards = unseen.totalItems;
  counts.newCards = unseen.remainingItems;
  const omittedNormalizedUrls: string[] = [];
  for (const url of unseen.skippedUrls) {
    const norm = postingUrlKey(url);
    omittedNormalizedUrls.push(norm);
    const match = omittedMatchByUrl.get(norm) ?? {
      status: "saved" as const,
      locked: false,
      matchedBy: "url" as const,
      complete: true,
    };
    recordKnownMatchInCounts(counts, match);
  }

  return {
    pageText: unseen.text,
    savedListingsSkipped: unseen.skippedUrls.length,
    allStructuredItemsKnown:
      unseen.totalItems > 0 &&
      unseen.remainingItems === 0 &&
      unseen.skippedItems === unseen.totalItems &&
      input.rejectedUrlKeys.size === 0 &&
      !hasUnframedListingContent(unseen.text),
    counts,
    omittedNormalizedUrls,
  };
}

export interface ReconcileExtractedKnownInput {
  added: JobPosting[];
  collected: JobPosting[];
  foundCount: number;
  counts: KnownPostingViewCounts;
  lookupKnownUrls: KnownJobUrlLookup;
  sourceId?: string | undefined;
  jobKeyOf: (posting: JobPosting) => string;
}

export interface ReconcileExtractedKnownResult {
  extractedKnownExactCount: number;
  extractedKnownExactKeys: Set<string>;
  lockedSuppressedKeys: Set<string>;
  annotations: string[];
}

/**
 * Resolves newly extracted search-result postings against persisted DB state,
 * annotates already-known cards, suppresses exact-match locked postings from
 * `added`/`collected`, and updates page coverage counts.
 */
export async function reconcileExtractedKnownPostings(
  input: ReconcileExtractedKnownInput,
): Promise<ReconcileExtractedKnownResult> {
  const { added, collected, counts, lookupKnownUrls, sourceId, jobKeyOf } =
    input;
  const addedMatches = await resolveKnownPostingMatches(
    added.map((posting) => ({
      url: posting.canonicalUrl,
      ...(sourceId ? { sourceId } : {}),
      ...(posting.sourceJobId ? { sourceJobId: posting.sourceJobId } : {}),
      company: posting.company,
      title: posting.title,
    })),
    lookupKnownUrls,
  );

  const lockedSuppressedKeys = new Set<string>();
  const extractedKnownExactKeys = new Set<string>();
  const annotations: string[] = [];
  let extractedKnownExactCount = 0;
  // The reader can return more postings than there were item wrappers.
  // Already omitted URLs were never sent to it.
  counts.totalCards = Math.max(
    counts.totalCards,
    counts.alreadyKnown + input.foundCount,
  );

  for (let index = 0; index < added.length; index += 1) {
    const posting = added[index];
    if (!posting) continue;
    const match = addedMatches.get(index);
    if (!match) continue;
    annotations.push(
      `- ${posting.title} at ${posting.company} ${formatKnownStatusBadge(match)}`,
    );
    recordKnownMatchInCounts(counts, match);
    if (
      match.matchedBy !== "company_title" &&
      !posting.searchRejection &&
      (match.locked || match.complete !== false)
    ) {
      const key = jobKeyOf(posting);
      extractedKnownExactKeys.add(key);
      extractedKnownExactCount += 1;
      if (match.locked) {
        lockedSuppressedKeys.add(key);
      }
    }
  }

  if (lockedSuppressedKeys.size > 0) {
    for (let index = added.length - 1; index >= 0; index -= 1) {
      const posting = added[index];
      if (posting && lockedSuppressedKeys.has(jobKeyOf(posting))) {
        added.splice(index, 1);
      }
    }
    for (let index = collected.length - 1; index >= 0; index -= 1) {
      const posting = collected[index];
      if (posting && lockedSuppressedKeys.has(jobKeyOf(posting))) {
        collected.splice(index, 1);
      }
    }
  }

  if (counts.totalCards > 0) {
    counts.newCards = Math.max(0, counts.totalCards - counts.alreadyKnown);
  }

  return {
    extractedKnownExactCount,
    extractedKnownExactKeys,
    lockedSuppressedKeys,
    annotations,
  };
}

/** Builds human-readable known-posting coverage and skip notes for `extract_jobs`. */
export function buildKnownExtractionNotes(input: {
  counts: KnownPostingViewCounts;
  annotations: readonly string[];
  savedListingsSkipped: number;
  foundCount: number;
  isQuickSearch: boolean;
}): {
  knownBreakdownDetail: string;
  coverageSummary: string | null;
  annotationsNote: string | null;
  skippedNote: string | null;
} {
  const breakdown = formatKnownStatusBreakdown(input.counts);
  const knownBreakdownDetail = breakdown ? ` (${breakdown})` : "";
  const coverageSummary =
    input.counts.alreadyKnown > 0 || (input.counts.sameRoleHints ?? 0) > 0
      ? formatKnownPostingCoverageSummary(input.counts)
      : null;
  const annotationsNote =
    input.annotations.length > 0
      ? `Already-known cards observed on this page:\n${input.annotations.join("\n")}`
      : null;
  const skippedNote =
    input.savedListingsSkipped > 0
      ? input.isQuickSearch && input.foundCount === 0
        ? `${input.savedListingsSkipped} already-saved listing${input.savedListingsSkipped === 1 ? " was" : "s were"} skipped before the page reader${knownBreakdownDetail}; all observed listings on this page were already known. On a newest-first or already-covered board in Quick search, you can stop with coverageComplete: true only if remaining pages hold older already-seen listings and no in-scope work is outstanding on this or other streams. Check prior unread roles, filters and next links.`
        : `${input.savedListingsSkipped} already-saved listing${input.savedListingsSkipped === 1 ? " was" : "s were"} skipped before the page reader${knownBreakdownDetail}; only new listings need reading. Continue through the remaining pages for new jobs.`
      : null;
  return {
    knownBreakdownDetail,
    coverageSummary,
    annotationsNote,
    skippedNote,
  };
}
