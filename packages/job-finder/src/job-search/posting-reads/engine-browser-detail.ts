import { listingFactsFromPosting } from "./browser-listing-read";

import {
  modelConversationKeys,
  parseUsageSiteId,
  withModelUsageContext,
} from "@nestor/ai-providers";
import { withTraceScope } from "@nestor/core/run-trace";
import { listingCardFacts, readListings } from "@nestor/browser-agent";
import {
  type ListingCard,
  type ReadListingResult,
  type JobPosting,
  postingDateEvidenceOf,
} from "@nestor/contracts";
import { type JobSearchContext } from "../run/search-context";
import { readListingInBrowser } from "./browser-listing-read";
import { type JobSearchEngine } from "../discovery/engine-contract";
import type { createEnginePageReader } from "./engine-page-reader";
import {
  type ListingSearchEngineDeps,
  type SearchModel,
} from "../discovery/engine-dependencies";
import { cardDateFields } from "../inventory/engine-inventory-cards";

type ReadInput = Parameters<JobSearchEngine["readListings"]>[0];
type BrowserDiscovery = Awaited<ReturnType<typeof readListingInBrowser>>;

export function passiveBrowserChunks(
  input: ReadInput,
  deps: ListingSearchEngineDeps,
): ListingCard[][] {
  // Group contiguous same-source cards into bounded passive browser chunks
  // (lead chunk of 2 establishes shared site chrome on call 0 without a
  // cold seed call and streams quickly; subsequent chunks of up to 4
  // amortize page_read prefix/reasoning tokens and deliver full fit batches).
  // Per-host rendered reads are already serialized by `browser` host queue.
  const passiveChunks: ListingCard[][] = [];
  if (deps.browserRuntime.readRenderedPage) {
    let index = 0;
    while (index < input.cards.length) {
      const sourceId = input.cards[index]!.sourceId;
      let runEnd = index + 1;
      while (
        runEnd < input.cards.length &&
        input.cards[runEnd]!.sourceId === sourceId
      ) {
        runEnd += 1;
      }
      let cursor = index;
      let firstInRun = true;
      while (cursor < runEnd) {
        const size = firstInRun ? 2 : 4;
        passiveChunks.push(
          input.cards.slice(cursor, Math.min(runEnd, cursor + size)),
        );
        cursor += size;
        firstInRun = false;
      }
      index = runEnd;
    }
  } else {
    for (const card of input.cards) passiveChunks.push([card]);
  }
  return passiveChunks;
}

export function scopePassiveBrowserChunk(chunk: ListingCard[]) {
  const chunkSourceId = chunk[0]!.sourceId;
  const chunkSiteId = parseUsageSiteId(chunkSourceId);
  const passiveTraceScope = {
    sourceId: chunkSourceId,
    sourceUrl: undefined,
    listingUrl: chunk.length === 1 ? chunk[0]!.url : undefined,
  };
  return { chunkSiteId, passiveTraceScope };
}

export function readPassiveBrowserChunk(
  {
    chunk,
    input,
    chunkSiteId,
    passiveTraceScope,
  }: ReturnType<typeof scopePassiveBrowserChunk> & {
    chunk: ListingCard[];
    input: ReadInput;
  },
  { client, modelContext, onUsage }: SearchModel,
  readPage: ReturnType<typeof createEnginePageReader>["readPage"],
) {
  return withModelUsageContext(
    { siteId: chunkSiteId, jobId: null, applicationId: null },
    () =>
      withTraceScope(passiveTraceScope, () =>
        readListings({
          client,
          conversationKey: modelConversationKeys.listingPageReading(),
          ...modelContext(),
          cards: chunk,
          lane: "browser",
          continueInBrowser: true,
          signal: input.signal,
          readPage,
          onUsage,
        }),
      ),
  );
}

export function splitBrowserChunk(
  chunk: ListingCard[],
  passive: ReadListingResult | null,
  deps: ListingSearchEngineDeps,
) {
  const escalatingUrls =
    passive && deps.browserRuntime.runAgentDiscovery
      ? new Set(
          passive.failures
            .filter((failure) => failure.requiresBrowser)
            .map((failure) => failure.url),
        )
      : new Set<string>();
  const settledCards = passive
    ? chunk.filter((card) => !escalatingUrls.has(card.url))
    : [];
  const escalatingCards = passive
    ? chunk.filter((card) => escalatingUrls.has(card.url))
    : chunk;
  return { escalatingUrls, settledCards, escalatingCards };
}

export function scopeBrowserDetail(card: ListingCard) {
  const traceScope = {
    sourceId: card.sourceId,
    sourceUrl: undefined,
    listingUrl: card.url,
  };
  const cardSiteId = parseUsageSiteId(card.sourceId);
  return { traceScope, cardSiteId };
}

export function readBrowserDetail(
  card: ListingCard,
  passive: ReadListingResult | null,
  {
    input,
    context,
    traceScope,
    cardSiteId,
  }: ReturnType<typeof scopeBrowserDetail> & {
    input: ReadInput;
    context: JobSearchContext;
  },
  deps: ListingSearchEngineDeps,
) {
  return withModelUsageContext(
    { siteId: cardSiteId, jobId: null, applicationId: null },
    () =>
      withTraceScope(traceScope, () =>
        readListingInBrowser(
          {
            browserRuntime: deps.browserRuntime,
            aiClient: deps.aiClient,
          },
          {
            listing: {
              url: card.url,
              title: card.title,
              text: card.text,
            },
            sourceId: card.sourceId,
            sourceLabel: card.sourceLabel,
            ...(passive ? { afterRenderedRead: true } : {}),
            context,
            signal: input.signal,
          },
        ),
      ),
  );
}

export function retainBrowserDetail(
  own: ReadListingResult,
  card: ListingCard,
  discovery: BrowserDiscovery,
): void {
  const indexUrl = discovery.agentMetadata?.listingIndexUrl;
  if (indexUrl) (own.indexes ??= []).push({ requestedUrl: card.url, indexUrl });
  const discoveredJobs = indexUrl ? [] : discovery.jobs;
  const requestedJob =
    discoveredJobs.find((job) => job.requestedListingMatch?.same === true) ??
    discoveredJobs.find(
      (job) =>
        job.canonicalUrl === card.url &&
        job.requestedListingMatch?.same !== false,
    ) ??
    (() => {
      const enriched = discoveredJobs.filter(
        (job) =>
          job.listingDetailFetch?.outcome === "enriched" &&
          job.requestedListingMatch?.same !== false,
      );
      return enriched.length === 1 ? enriched[0] : undefined;
    })() ??
    (discoveredJobs.length === 1 &&
    discoveredJobs[0]?.requestedListingMatch?.same !== false
      ? discoveredJobs[0]
      : undefined);
  for (const job of discoveredJobs) {
    retainBrowserJob(own, card, job, requestedJob);
  }
  retainBrowserFailure(own, card, discovery, { indexUrl, requestedJob });
}

function retainBrowserJob(
  own: ReadListingResult,
  card: ListingCard,
  job: JobPosting,
  requestedJob: JobPosting | undefined,
): void {
  const isRequested = job === requestedJob;
  const postingDateEvidence = postingDateEvidenceOf(job);
  const fullListingRead = job.listingDetailFetch?.outcome === "enriched";
  own.jobs.push({
    ...requestedCardEvidence(card, job, isRequested),
    title: job.title,
    company: job.company,
    location: job.location,
    workModes: job.workMode,
    // The model gets the requested identity and the landed page;
    // its canonical URL can resolve an observed login redirect.
    url: job.canonicalUrl,
    applyUrl: job.applicationUrl ?? null,
    sourceId: card.sourceId,
    sourceLabel: card.sourceLabel,
    sourceJobId: job.sourceJobId ?? null,
    postedAt: detailPostingDate(card, job, isRequested),
    description: job.description,
    facts: browserDetailFacts(card, job, {
      isRequested,
      postingDateEvidence,
      fullListingRead,
    }),
    summary: job.summary,
    seniority: job.seniority ?? null,
    employmentType: job.employmentType ?? null,
    salaryText: job.salaryText ?? null,
    salaryMin: job.normalizedCompensation.minAmount ?? null,
    salaryMax: job.normalizedCompensation.maxAmount ?? null,
    salaryCurrency: job.normalizedCompensation.currency ?? null,
    ...(job.searchRejection?.category === "closed"
      ? { hiddenReason: `Closed: ${job.searchRejection.reason}` }
      : {}),
  });
}

function requestedCardEvidence(
  card: ListingCard,
  job: JobPosting,
  isRequested: boolean,
) {
  return {
    ...(isRequested && card.evidenceFingerprint
      ? {
          listingCardEvidence: {
            url: card.url,
            sourceId: card.sourceId,
            fingerprint: card.evidenceFingerprint,
          },
        }
      : {}),
    ...(isRequested && job.canonicalUrl !== card.url
      ? { alternateUrls: [card.url] }
      : {}),
  };
}

function detailPostingDate(
  card: ListingCard,
  job: JobPosting,
  isRequested: boolean,
) {
  return (
    job.postedAt ??
    (isRequested ? (card.providerFacts?.postedAt ?? card.postedAt) : null) ??
    null
  );
}

function browserDetailFacts(
  card: ListingCard,
  job: JobPosting,
  {
    isRequested,
    postingDateEvidence,
    fullListingRead,
  }: {
    isRequested: boolean;
    postingDateEvidence: ReturnType<typeof postingDateEvidenceOf>;
    fullListingRead: boolean;
  },
) {
  return {
    ...listingFactsFromPosting(job, fullListingRead),
    ...(isRequested
      ? listingCardFacts(
          { ...card, ...cardDateFields(job) },
          job.description,
          fullListingRead,
          { detailDate: postingDateEvidence?.detail },
        )
      : { postingDateEvidence }),
  };
}

function retainBrowserFailure(
  own: ReadListingResult,
  card: ListingCard,
  discovery: BrowserDiscovery,
  {
    indexUrl,
    requestedJob,
  }: { indexUrl: string | undefined; requestedJob: JobPosting | undefined },
): void {
  // Keep sibling postings, but only the requested vacancy can
  // settle its own queue entry. A saved preview stays retryable.
  const requestedListingRead =
    requestedJob?.listingDetailFetch?.outcome === "enriched" ||
    requestedJob?.searchRejection?.category === "closed";
  const accessReason = discovery.agentMetadata?.accessBlockerReason;
  if (!indexUrl && !requestedListingRead && (!requestedJob || accessReason))
    own.failures.push({
      url: card.url,
      reason:
        discovery.warning ??
        (accessReason === "site_protection"
          ? "A browser security check blocked this vacancy."
          : "The browser agent did not finish reading this vacancy."),
      ...(accessReason === "auth_required"
        ? { needsYou: true, blockedBy: "sign_in" as const }
        : accessReason === "manual_step_required"
          ? { needsYou: true }
          : {}),
    });
}
