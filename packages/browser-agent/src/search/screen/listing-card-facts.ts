import type { JobListingFactsInput, ListingCard } from "@nestor/contracts";
import { stripRelativeCardAgeLines } from "./listing-screening";
import { atsProviderForUrl } from "../feeds/public-boards";

/**
 * Preserve card and employer-ATS quotations independently of the detail
 * summary. A complete read also reports an empty snapshot when the last quote
 * goes away.
 */
export function listingCardFacts(
  card: Pick<
    ListingCard,
    | "text"
    | "locationHint"
    | "providerFacts"
    | "postedAtText"
    | "postedAtObservedAt"
  > & { url?: string },
  description: string,
  fullListingRead: boolean,
  {
    published,
    detailDate,
    cardPostedAtText,
    hiringPlaceEvidence,
    travelEvidence,
    timeZoneEvidence,
    atsProvider,
  }: {
    published?: Record<string, unknown> | undefined;
    detailDate?: { text: string; observedAt: string } | undefined;
    cardPostedAtText?: string | null | undefined;
    hiringPlaceEvidence?: string | null | undefined;
    travelEvidence?: string | null | undefined;
    timeZoneEvidence?: string | null | undefined;
    atsProvider?: string | null | undefined;
  } = {},
) {
  // Keep provenance even when the reader summarizes a different location.
  // A provider may already carry original card evidence of its own.
  const provider = card.providerFacts;
  const effectiveAtsProvider =
    atsProvider ??
    provider?.facts?.atsProvider ??
    (card.url ? atsProviderForUrl(card.url) : null);
  const providerLocation = provider?.facts?.listingLocation;
  const providerCard = provider?.facts?.listingCardText;
  const cardLocationHint = card.locationHint?.trim() || undefined;
  const providerOwnLocation = provider?.location?.trim() || undefined;
  const listingLocation =
    cardLocationHint || providerLocation || providerOwnLocation;
  const cardText = stripRelativeCardAgeLines(card.text);

  // Keep each quotation under a stable label, including its continuation
  // lines. Repeat reads can then update it independently of the body.
  const labeled = (label: string, quote?: string | null) =>
    quote?.trim()
      ? `${label}: ${quote.trim().replace(/\s+/gu, " ")}`
      : undefined;
  const atsAuthoritativeLocation = Boolean(
    effectiveAtsProvider && providerOwnLocation,
  );
  const evidence = new Set([
    cardText && cardText !== providerCard && !description.includes(cardText)
      ? cardText
      : undefined,
    atsAuthoritativeLocation
      ? labeled(
          `Employer ATS location (${effectiveAtsProvider})`,
          providerOwnLocation,
        )
      : labeled("Listing card location", listingLocation),
    atsAuthoritativeLocation &&
    cardLocationHint &&
    cardLocationHint !== providerOwnLocation
      ? labeled("Listing card location", cardLocationHint)
      : undefined,
    labeled("Provider card", providerCard),
    providerLocation &&
    providerLocation !== listingLocation &&
    (!atsAuthoritativeLocation || providerLocation !== providerOwnLocation)
      ? `Provider card location: ${providerLocation}`
      : undefined,
    !atsAuthoritativeLocation &&
    providerOwnLocation &&
    providerOwnLocation !== listingLocation
      ? `Provider location: ${providerOwnLocation}`
      : undefined,
    published && Object.keys(published).length
      ? `Detail JobPosting: ${JSON.stringify(published)}`
      : undefined,
    labeled("Listing hiring place", hiringPlaceEvidence),
    labeled("Listing travel", travelEvidence),
    labeled("Listing time zone", timeZoneEvidence),
  ]);
  const listingCardText = [...evidence].filter(Boolean).join("\n\n");
  const dates = provider?.facts?.postingDateEvidence;
  const age = card.postedAtText ?? cardPostedAtText;
  const cardDate =
    age && card.postedAtObservedAt
      ? { text: age, observedAt: card.postedAtObservedAt }
      : dates?.card;
  const detail = detailDate ?? dates?.detail;
  return {
    ...(cardDate || detail
      ? {
          postingDateEvidence: {
            ...(cardDate ? { card: cardDate } : {}),
            ...(detail ? { detail } : {}),
          },
        }
      : {}),
    ...(listingLocation ? { listingLocation } : {}),
    ...(listingCardText || fullListingRead ? { listingCardText } : {}),
  };
}

/**
 * Derive attributable employer-posting metadata from a direct employer ATS
 * card when structured providerFacts came from a recognized ATS adapter.
 * Leaves non-ATS / unknown sources undefined.
 */
export function directEmployerPostingFromCard(
  card: Pick<ListingCard, "title" | "sourceJobId" | "providerFacts">,
  url: string,
  atsProvider: string | null,
  sourceJobId?: string | null,
): JobListingFactsInput["employerPosting"] | undefined {
  if (card.providerFacts?.facts?.employerPosting) {
    return card.providerFacts.facts.employerPosting;
  }
  if (!card.providerFacts || !atsProvider) return undefined;
  const jobId = sourceJobId ?? card.sourceJobId;
  return {
    pageUrl: url,
    title: card.title,
    jobLocations: card.providerFacts.location.trim()
      ? [card.providerFacts.location.trim()]
      : [],
    ...(card.providerFacts.company
      ? { company: card.providerFacts.company }
      : {}),
    ...(jobId ? { sourceJobId: jobId } : {}),
    ...(card.providerFacts.workModes.length
      ? { workModes: [...card.providerFacts.workModes] }
      : {}),
    ...(card.providerFacts.employmentType
      ? { employmentType: card.providerFacts.employmentType }
      : {}),
    ...(card.providerFacts.salaryText
      ? { salaryText: card.providerFacts.salaryText }
      : {}),
    ...(card.providerFacts.postedAt
      ? { postedAt: card.providerFacts.postedAt }
      : {}),
  };
}
