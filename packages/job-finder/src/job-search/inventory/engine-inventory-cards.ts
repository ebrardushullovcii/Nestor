import { listingFactsFromPosting } from "../posting-reads/browser-listing-read";

import { createHash } from "node:crypto";
import {
  type JobDiscoveryTarget,
  type ListingCard,
  type JobPosting,
  postingDateEvidenceOf,
} from "@nestor/contracts";
import { markBrowserExtractedCard } from "../known-postings/known-postings";

export function toInventoryCards(
  target: JobDiscoveryTarget,
  jobs: readonly JobPosting[],
  activeOpenings = false,
): ListingCard[] {
  return jobs.map((job) => {
    const card: ListingCard = {
      url: job.canonicalUrl,
      title: job.title,
      text: [job.title, job.company, job.location, job.description].join("\n"),
      cardFingerprint: createHash("sha256")
        .update(JSON.stringify(job.title.trim().toLowerCase()))
        .digest("hex")
        .slice(0, 32),
      sourceId: target.id,
      sourceLabel: target.label,
      ...(job.sourceJobId ? { sourceJobId: job.sourceJobId } : {}),
      ...(job.company && job.company !== "Company not stated on card"
        ? { companyHint: job.company }
        : {}),
      ...(job.location && job.location !== "Location not stated on card"
        ? { locationHint: job.location }
        : {}),
      ...(job.postedAt ? { postedAt: job.postedAt } : {}),
      postedAtObservedAt: job.discoveredAt,
      ...cardDateFields(job),
      ...(activeOpenings ? { listsOnlyActiveOpenings: true } : {}),
      ...(job.searchRejection?.category === "closed" ? { closed: true } : {}),
      ...(job.searchRejection ? { searchRejection: job.searchRejection } : {}),
      ...(job.listingDetailFetch?.outcome === "enriched"
        ? {
            listingText: job.description,
            providerFacts: {
              company: job.company,
              location: job.location,
              workModes: job.workMode,
              employmentType: job.employmentType ?? null,
              salaryText: job.salaryText ?? null,
              facts: {
                ...listingFactsFromPosting(job, true),
                postingDateEvidence: postingDateEvidenceOf(job),
              },
              applyUrl: job.applicationUrl ?? null,
              postedAt: job.postedAt ?? null,
            },
          }
        : {}),
    };
    return job.listingDetailFetch?.outcome === "enriched"
      ? card
      : markBrowserExtractedCard(card);
  });
  // The browser collector merges the fallback's cards and coverage. Keep
}

export function cardDateFields(job: JobPosting) {
  const quote = postingDateEvidenceOf(job)?.card;
  return quote
    ? { postedAtText: quote.text, postedAtObservedAt: quote.observedAt }
    : {};
}
