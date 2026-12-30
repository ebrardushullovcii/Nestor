import type {
  KnownPostingDetailsLookup,
  KnownJobUrlLookupWithDetails,
} from "./known-posting-types";
import { normalizeKnownUrl } from "./known-posting-url";

export type {
  KnownPostingStatus,
  KnownPostingMatch,
  KnownPostingQuery,
  KnownPostingDetailsLookup,
  KnownJobUrlLookupWithDetails,
} from "./known-posting-types";
export { normalizeKnownUrl } from "./known-posting-url";
export { hasListingName } from "./known-posting-names";
export { postingNumberKnownCards } from "./stored-posting-state";
export {
  markBrowserExtractedCard,
  filterUnchangedBrowserRefreshUrls,
  partitionBrowserReadCards,
} from "./browser-card-read-policy";
export { lookupKnownPostingsInStore } from "./lookup-stored-postings";

/**
 * Wraps URL-only and structured DB posting-status lookups into a single
 * `KnownJobUrlLookup` callable without changing shared contracts.
 *
 * The plain URL callback (consumed by code-side omission in `onlyNewJobs`,
 * `search-result-cache`, and `omitKnownListingItems`) returns only URLs
 * already collected earlier in this run plus **locked** DB rows (applied,
 * complete shortlisted/resume/active-app, person-hidden) so unapplied `found`
 * cards still flow to `accept`/`prepareListingCards` for closure detection,
 * genuine edit refreshes, and accurate `seen`/`alreadySaved` counts.
 * Meanwhile `.lookupKnownPostings` surfaces every DB status (including
 * `saved`) so page observations give the search model complete facts.
 */
export function createKnownUrlLookupWithDetails(input: {
  collectedUrls?: (urls: readonly string[]) => readonly string[];
  lookupKnownPostings?: KnownPostingDetailsLookup;
  sourceId?: string;
}): KnownJobUrlLookupWithDetails | undefined {
  const { collectedUrls, lookupKnownPostings, sourceId } = input;
  if (!collectedUrls && !lookupKnownPostings) return undefined;

  const urlLookup: KnownJobUrlLookupWithDetails = async (urls) => {
    if (urls.length === 0) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (url: string) => {
      const key = normalizeKnownUrl(url);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(url);
    };
    if (collectedUrls) {
      for (const url of collectedUrls(urls)) add(url);
    }
    if (lookupKnownPostings) {
      const matches = await lookupKnownPostings(
        urls.map((url) => ({
          url,
          ...(sourceId ? { sourceId } : {}),
        })),
      );
      for (const [index, match] of matches) {
        if (!match.locked) continue;
        const url = urls[index];
        if (url) add(url);
      }
    }
    return out;
  };

  if (lookupKnownPostings) {
    urlLookup.lookupKnownPostings = async (queries) => {
      const matches = new Map(await lookupKnownPostings(queries));
      if (collectedUrls) {
        const unmatchedUrlIndices: number[] = [];
        const unmatchedUrls: string[] = [];
        for (let index = 0; index < queries.length; index += 1) {
          if (matches.has(index)) continue;
          const url = queries[index]?.url?.trim();
          if (!url) continue;
          unmatchedUrlIndices.push(index);
          unmatchedUrls.push(url);
        }
        if (unmatchedUrls.length > 0) {
          const collectedSet = new Set(
            collectedUrls(unmatchedUrls).map(normalizeKnownUrl),
          );
          for (let i = 0; i < unmatchedUrls.length; i += 1) {
            if (collectedSet.has(normalizeKnownUrl(unmatchedUrls[i]!))) {
              matches.set(unmatchedUrlIndices[i]!, {
                status: "saved",
                locked: false,
                matchedBy: "url",
                complete: true,
              });
            }
          }
        }
      }
      return matches;
    };
  }

  return urlLookup;
}
