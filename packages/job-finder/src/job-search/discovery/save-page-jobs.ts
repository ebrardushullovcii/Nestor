import type { JobPosting, SaveFoundJobsResult } from "@nestor/contracts";
import type { JobStore } from "@nestor/db/job-store";
import { listingFactsFromPosting } from "../posting-reads/browser-listing-read";

/**
 * Saves collected postings from a page or public feed into Find jobs.
 * A posting that matches a saved job keeps that job's stage.
 * `applyOnThisPage` is the person choosing where to apply:
 * the job applies on this page's form even when it was saved from another
 * site first.
 */
export function savePageJobs(
  store: JobStore,
  input: {
    postings: readonly JobPosting[];
    pageUrl: string;
    applyOnThisPage?: boolean;
    /** This page supplied the vacancy body, rather than a results card. */
    fullListingRead?: boolean;
    /** The board that advertised this selection, independent of the landing page. */
    board?: {
      sourceId: string;
      sourceLabel: string;
      listingLocation?: string;
      listingCardText?: string;
    };
  },
): SaveFoundJobsResult {
  const site = new URL(input.pageUrl).hostname;
  return store.transaction(() => {
    const saved = store.saveFoundJobs({
      searchId: null,
      jobs: input.postings.map((posting) => ({
        title: posting.title,
        company: posting.company,
        location: posting.location,
        workModes: posting.workMode,
        url: posting.canonicalUrl,
        ...(input.postings.length === 1 &&
        input.fullListingRead === true &&
        posting.canonicalUrl !== input.pageUrl
          ? { alternateUrls: [input.pageUrl] }
          : {}),
        applyUrl: posting.applicationUrl,
        sourceId: input.board?.sourceId ?? `page:${site}`,
        sourceLabel: input.board?.sourceLabel ?? site,
        sourceJobId: posting.sourceJobId,
        postedAt: posting.postedAt,
        salaryText: posting.salaryText,
        salaryMin: posting.normalizedCompensation.minAmount ?? null,
        salaryMax: posting.normalizedCompensation.maxAmount ?? null,
        salaryCurrency: posting.normalizedCompensation.currency ?? null,
        seniority: posting.seniority,
        employmentType: posting.employmentType,
        summary: posting.summary,
        description: posting.description,
        // A results card is saved as one, so the resume writer reads its
        // posting first; a full page read carries its facts.
        facts: {
          ...listingFactsFromPosting(posting, input.fullListingRead === true),
          ...(input.board?.listingLocation
            ? { listingLocation: input.board.listingLocation }
            : {}),
          ...(input.board?.listingCardText
            ? { listingCardText: input.board.listingCardText }
            : {}),
        },
      })),
    });
    const [posting] = input.postings;
    const [id] = saved.ids;
    if (input.applyOnThisPage && input.postings.length === 1 && posting && id)
      store
        .sql("UPDATE jobs SET apply_url = ? WHERE id = ?")
        .run(posting.applicationUrl ?? input.pageUrl, id);
    return saved;
  });
}
