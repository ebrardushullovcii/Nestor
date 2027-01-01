import {
  directEmployerPostingFromCard,
  listingCardFacts,
} from "../screen/listing-card-facts";
import { z } from "zod";
import type { FoundJob } from "@nestor/contracts";
import { postingUrlKey } from "../shared/known-postings";
import type { ReadListingsInput, Read } from "./listing-page";
import { atsProviderForUrl } from "../feeds/public-boards";
import { publicationDate } from "../shared/posting-dates";

export const fieldsSchema = z.object({
  id: z.number().int().nonnegative(),
  title: z.string(),
  company: z.string(),
  location: z.string(),
  workModes: z.array(z.enum(["remote", "hybrid", "onsite", "flexible"])),
  sourceJobId: z.string().nullable(),
  employmentType: z.string().nullable(),
  seniority: z.string().nullable(),
  salaryText: z.string().nullable(),
  canonicalUrl: z.string().url().optional(),
  applyUrl: z.string().url().nullable().optional(),
  closed: z.boolean().default(false),
  isListing: z.boolean().optional(),
  index: z.boolean().optional(),
  matchesRequestedListing: z.boolean().optional(),
  fullListingRead: z.boolean().default(false),
  requiresInteraction: z.boolean().optional(),
  postedAt: z.string().nullish(),
  postedAtText: z.string().nullish(),
  cardPostedAtText: z.string().nullish(),
  hiringPlaceEvidence: z.string().nullish(),
  travelEvidence: z.string().nullish(),
  timeZoneEvidence: z.string().nullish(),
  descriptionSupplement: z.string().nullish(),
});

function samePostingDestination(left: string, right: string): boolean {
  const normalize = (value: string) =>
    postingUrlKey(value).replace(/^https?:\/\/(?:www\.)?/iu, "");
  return normalize(left) === normalize(right);
}

function isSpecificListingUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.search.length > 1 ||
        parsed.pathname.split("/").filter(Boolean).length >= 2)
    );
  } catch {
    return false;
  }
}

type Fields = z.infer<typeof fieldsSchema>;

/** The saved job for a read listing. Nothing when the page is not one vacancy. */
export function toFoundJob(
  input: ReadListingsInput,
  read: Read,
  fields: Omit<Fields, "id">,
): FoundJob | null {
  const {
    closed,
    isListing,
    index,
    matchesRequestedListing,
    canonicalUrl,
    applyUrl,
    fullListingRead,
    postedAt,
    postedAtText: pageLabel,
    cardPostedAtText,
    hiringPlaceEvidence,
    travelEvidence,
    timeZoneEvidence,
    descriptionSupplement,
    ...facts
  } = fields;
  // An index of vacancies is never saved as one.
  if (isListing === false || index === true) return null;
  const redirectedAway = Boolean(
    read.page.finalUrl &&
    !samePostingDestination(read.page.finalUrl, read.card.url),
  );
  // When the requested URL redirected to a different page (index, error
  // page, or another employer's posting) or the reader marked the landed
  // page as not matching the requested vacancy, keep only the requested
  // card's own identity and text — never persist another employer's body,
  // structured metadata, or apply link onto this vacancy.
  const landedPageUnrelated =
    matchesRequestedListing === false ||
    (matchesRequestedListing !== true &&
      closed &&
      !fullListingRead &&
      redirectedAway);
  const effectiveFullListingRead = landedPageUnrelated
    ? false
    : fullListingRead;
  const hiddenReason = closed
    ? "Closed: this vacancy is no longer accepting applications."
    : null;
  const postedAtText = landedPageUnrelated
    ? undefined
    : pageLabel || read.structured?.postedAtText;
  const body = landedPageUnrelated
    ? read.card.text.trim() || read.card.title
    : read.body.text || read.descriptions.join("\n\n");
  const supplement = landedPageUnrelated
    ? undefined
    : descriptionSupplement?.trim();
  const description =
    supplement && !body.includes(supplement)
      ? `${body}\n\nListing page metadata:\n${supplement}`
      : body;
  const url = landedPageUnrelated
    ? read.card.url
    : (canonicalUrl ?? read.card.url);
  const alternateUrls = landedPageUnrelated
    ? []
    : [
        read.card.url,
        ...(!closed &&
        effectiveFullListingRead &&
        input.lane !== "browser" &&
        read.page.finalUrl &&
        isSpecificListingUrl(read.page.finalUrl)
          ? [read.page.finalUrl]
          : []),
      ].filter(
        (candidate, idx, list) =>
          Boolean(candidate) &&
          candidate !== url &&
          list.indexOf(candidate) === idx,
      );
  const detectedAtsProvider =
    read.card.providerFacts?.facts?.atsProvider ??
    atsProviderForUrl(url) ??
    atsProviderForUrl(read.card.url);
  const directEmployerPosting = directEmployerPostingFromCard(
    read.card,
    url,
    detectedAtsProvider,
    fields.sourceJobId,
  );
  return {
    ...facts,
    ...(read.card.evidenceFingerprint
      ? {
          listingCardEvidence: {
            url: read.card.url,
            sourceId: read.card.sourceId,
            fingerprint: read.card.evidenceFingerprint,
          },
        }
      : {}),
    ...(alternateUrls.length ? { alternateUrls } : {}),
    ...(hiddenReason ? { hiddenReason } : {}),
    sourceJobId: fields.sourceJobId ?? read.card.sourceJobId ?? null,
    url,
    applyUrl: landedPageUnrelated
      ? null
      : applyUrl !== undefined
        ? applyUrl
        : (read.card.providerFacts?.applyUrl ?? null),
    sourceId: read.card.sourceId,
    sourceLabel: read.card.sourceLabel,
    postedAt:
      read.card.providerFacts?.postedAt ??
      (landedPageUnrelated ? null : read.structured?.postedAt) ??
      read.card.postedAt ??
      publicationDate(postedAt),
    description,
    facts: {
      ...read.card.providerFacts?.facts,
      ...listingCardFacts(read.card, description, effectiveFullListingRead, {
        cardPostedAtText,
        published: landedPageUnrelated
          ? undefined
          : read.structured?.publishedWorkFacts,
        detailDate: postedAtText
          ? { text: postedAtText, observedAt: read.observedAt }
          : undefined,
        hiringPlaceEvidence: landedPageUnrelated
          ? undefined
          : hiringPlaceEvidence,
        travelEvidence: landedPageUnrelated ? undefined : travelEvidence,
        timeZoneEvidence: landedPageUnrelated ? undefined : timeZoneEvidence,
        atsProvider: detectedAtsProvider,
      }),
      ...(detectedAtsProvider ? { atsProvider: detectedAtsProvider } : {}),
      ...(directEmployerPosting
        ? { employerPosting: directEmployerPosting }
        : {}),
      fullListingRead: effectiveFullListingRead,
    },
    summary: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
  };
}
