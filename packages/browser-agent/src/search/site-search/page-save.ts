import {
  applyExtractedSearchRejection,
  buildFallbackRejectedRequestedPosting,
  resolveExtractRejectionKey,
} from "./requested-listing-verification";
import { normalizeExtractedJobSourceId } from "../shared/job-identity";
import type { emptyKnownViewCounts } from "../shared/known-postings";
import { postingUrlKey } from "../shared/known-postings";
import { reconcileExtractedKnownPostings } from "./known-listing-coverage";
import type { ExtractedJobs } from "./search-run";
import {
  jobKey,
  addsDateEvidence,
  mergePostingDates,
  keep,
  toPosting,
} from "./run-records";
import type { PageSave, readPagePostings } from "./page-read";

export function ingestExtracted(
  page: PageSave,
  partials: ExtractedJobs,
): number {
  let partAdded = 0;
  for (const partial of partials) {
    const matchedKey = resolveExtractRejectionKey({
      canonicalUrl: partial.canonicalUrl,
      applicationUrl: partial.applicationUrl,
      requestedListingSame: partial.requestedListingMatch?.same,
      requestedListingUrl: page.run.config.requestedListing?.url,
      observationUrl: page.pageUrl,
      pageType: page.pageType,
      rejections: page.rejections,
    });
    const decision = matchedKey ? page.rejections.get(matchedKey) : undefined;
    const posting = toPosting(
      page.run,
      normalizeExtractedJobSourceId(
        applyExtractedSearchRejection(
          partial,
          decision,
          page.run.isPreWriterVerification,
        ),
      ),
    );
    if (posting && decision && matchedKey) {
      page.unmatchedRejections.delete(matchedKey);
      if (page.pageType === "job_detail") {
        page.run.explicitRejectionKeys.add(jobKey(posting));
      }
    }
    if (posting) {
      posting.producingPageUrl = page.pageUrl;
      const requested = page.run.config.requestedListing;
      const isRequested =
        requested &&
        (posting.requestedListingMatch?.same ??
          postingUrlKey(posting.canonicalUrl) === postingUrlKey(requested.url));
      const quote =
        (isRequested ? page.employerLocation : undefined) ??
        posting.employerPageLocation;
      if (quote && posting.requestedListingMatch?.same !== false) {
        posting.employerPageLocation = { ...quote, pageUrl: page.pageUrl };
      }
    }
    if (
      posting?.description &&
      !posting.needsRenderedPage &&
      page.pageType === "job_detail"
    ) {
      // The extractor chooses this vacancy's text from the landed page.
      // Assigning the whole page here attached blogs, board chrome and
      // other postings to the requested vacancy after a redirect.
      posting.detailQuality = "detail_enriched";
      posting.listingDetailFetch = {
        attemptedAt: page.run.now().toISOString(),
        outcome: "enriched",
        method: "page_text",
        detail: "Read this listing page in full.",
      };
    }
    // A saved identity is a duplicate even when a later page cannot
    // supply its own posting link. Do not count it as rejected as well.
    if (posting && page.run.known.has(jobKey(posting))) {
      const key = jobKey(posting);
      const index = page.run.collected.findIndex((job) => jobKey(job) === key);
      const previous = page.run.collected[index];
      // A duplicate identity must not freeze an earlier model verdict.
      // An explicit decision, or a model read of the posting itself,
      // can correct a provisional result-page rejection.
      const rejectionChanged =
        JSON.stringify(previous?.searchRejection ?? null) !==
        JSON.stringify(posting.searchRejection ?? null);
      const lateRejectionApplied =
        Boolean(posting.searchRejection) && rejectionChanged;
      // A live detail extraction can clear a provisional card-only search
      // rejection, but must never silently wipe an explicit detail or
      // requested-listing rejection simply by omitting searchRejection.
      const protectsExplicitRejection =
        Boolean(previous?.searchRejection) &&
        !posting.searchRejection &&
        !decision &&
        (page.run.explicitRejectionKeys.has(key) ||
          previous?.listingDetailFetch?.outcome === "enriched");
      const factsChanged = Boolean(
        previous &&
        !previous.searchRejection &&
        !posting.searchRejection &&
        (posting.description.length > previous.description.length ||
          posting.applicationUrl !== previous.applicationUrl ||
          posting.title !== previous.title ||
          posting.company !== previous.company ||
          posting.location !== previous.location),
      );
      const replace =
        previous &&
        !protectsExplicitRejection &&
        (page.run.pendingMechanical.delete(key) ||
          posting.listingDetailFetch?.outcome === "enriched" ||
          lateRejectionApplied ||
          factsChanged ||
          (decision && rejectionChanged));
      if (previous && (replace || addsDateEvidence(previous, posting))) {
        const updated = mergePostingDates(
          previous,
          posting,
          replace ? posting : previous,
        );
        if (page.run.config.requestedListing) {
          page.run.collected.splice(index, 1);
          page.run.collected.push(updated);
        } else {
          page.run.collected[index] = updated;
        }
        page.run.decisionRevision += 1;
        page.added.push(updated);
        partAdded += 1;
        continue;
      }
      if (!page.run.duplicateKeys.has(key)) {
        page.run.duplicateKeys.add(key);
        page.run.duplicateListings += 1;
        page.run.duplicateListingPageUrls.push(page.pageUrl);
      }
      continue;
    }
    if (!posting) {
      page.run.unreadableListings.push({
        title: partial.title ?? "Unreadable listing",
        url: page.pageUrl,
        category: "unreadable",
        reason: "The listing had no usable title or address.",
      });
    } else if (keep(page.run, posting)) {
      // A later read can recover an identity rejected on an earlier page.
      for (
        let index = page.run.unreadableListings.length - 1;
        index >= 0;
        index -= 1
      ) {
        if (page.run.unreadableListings[index]?.url === posting.canonicalUrl) {
          page.run.unreadableListings.splice(index, 1);
        }
      }
      page.added.push(posting);
      partAdded += 1;
    }
  }
  return partAdded;
}

/** Keeps the model's rejection of the requested listing when the page read returned nothing for it. */
export function recordRequestedRejection(
  page: PageSave,
  pageRead: Awaited<ReturnType<typeof readPagePostings>>,
) {
  if (page.run.config.requestedListing && page.unmatchedRejections.size > 0) {
    const requestedUrlKey = postingUrlKey(page.run.config.requestedListing.url);
    const observationUrlKey = postingUrlKey(page.pageUrl);
    const hasExplicitMismatch = pageRead.found.some(
      (entry) => entry.requestedListingMatch?.same === false,
    );
    // Always preserve an explicit browser-model rejection targeting the
    // requested URL itself; only map an unmatched observationUrl rejection
    // onto requestedListing when extraction returned nothing and reported
    // no mismatch.
    const fallbackKey =
      requestedUrlKey && page.unmatchedRejections.has(requestedUrlKey)
        ? requestedUrlKey
        : observationUrlKey &&
            page.unmatchedRejections.has(observationUrlKey) &&
            !hasExplicitMismatch &&
            pageRead.found.length === 0
          ? observationUrlKey
          : undefined;
    if (fallbackKey) {
      const decision = page.rejections.get(fallbackKey);
      const fallbackPosting = decision
        ? toPosting(
            page.run,
            buildFallbackRejectedRequestedPosting(
              page.run.config.requestedListing,
              decision,
            ),
          )
        : null;
      if (fallbackPosting) {
        fallbackPosting.detailQuality = "card_only";
        fallbackPosting.producingPageUrl = page.pageUrl;
        if (page.employerLocation && pageRead.found.length === 0) {
          fallbackPosting.employerPageLocation = {
            ...page.employerLocation,
            pageUrl: page.pageUrl,
          };
        }
        const fallbackJobKey = jobKey(fallbackPosting);
        const existingIdx = page.run.collected.findIndex(
          (entry) => jobKey(entry) === fallbackJobKey,
        );
        if (existingIdx >= 0) {
          page.run.collected.splice(existingIdx, 1);
          page.run.collected.push(fallbackPosting);
        } else {
          keep(page.run, fallbackPosting);
        }
        page.run.explicitRejectionKeys.add(fallbackJobKey);
        page.run.decisionRevision += 1;
        page.added.push(fallbackPosting);
        page.unmatchedRejections.delete(fallbackKey);
      }
    }
  }
}

/** Postings already saved by an earlier search do not count as new. */
export async function setKnownPostingsAside(
  page: PageSave,
  found: Awaited<ReturnType<typeof readPagePostings>>["found"],
  omittedKnownCounts: ReturnType<typeof emptyKnownViewCounts>,
) {
  let extractedKnownExactCount = 0;
  let extractedKnownExactPostingKeys = new Set<string>();
  let extractedKnownAnnotations: string[] = [];
  if (
    !page.run.isSourceCheck &&
    !page.run.config.requestedListing &&
    page.pageType === "search_results" &&
    page.added.length > 0 &&
    page.run.config.lookupKnownUrls
  ) {
    const reconciled = await reconcileExtractedKnownPostings({
      added: page.added,
      collected: page.run.collected,
      foundCount: found.length,
      counts: omittedKnownCounts,
      lookupKnownUrls: page.run.config.lookupKnownUrls,
      sourceId: page.run.sourceIdForKnownLookup,
      jobKeyOf: jobKey,
    });
    extractedKnownExactCount = reconciled.extractedKnownExactCount;
    extractedKnownExactPostingKeys = reconciled.extractedKnownExactKeys;
    extractedKnownAnnotations = reconciled.annotations;
    for (const key of reconciled.lockedSuppressedKeys) {
      if (page.run.duplicateKeys.has(key)) continue;
      page.run.duplicateKeys.add(key);
      page.run.duplicateListings += 1;
      page.run.duplicateListingPageUrls.push(page.pageUrl);
    }
  }
  return {
    extractedKnownExactCount,
    extractedKnownExactPostingKeys,
    extractedKnownAnnotations,
  };
}
