import type { ListingCard } from "@nestor/contracts";
import { normalizeCardText } from "../../postings/listing-text-normalize";
import type { Statements } from "../../shared/statements";
import { normalizeUrl, sanitizeApplyUrl } from "../../postings/urls";
import { toWorkModeMask } from "../list/job-list-filter";
import type { StoredListing } from "./listing-card-record";
import {
  text,
  legacyJsonMetadataMatchesCard,
} from "./listing-card-fingerprint";

/** Legacy application routes without a demonstrated connection need one own-page read.
 * A successful read records that binding, including legitimate external forms. */
function unboundApplyUrl(card: ListingCard, applyUrl: string): boolean {
  if (normalizeUrl(card.url) === normalizeUrl(applyUrl)) return false;
  try {
    const own = new URL(card.url),
      apply = new URL(applyUrl);
    const ownPath = own.pathname.replace(/\/$/u, ""),
      applyPath = apply.pathname.replace(/\/$/u, "");
    return (
      own.host !== apply.host ||
      ownPath === applyPath ||
      !applyPath.startsWith(`${ownPath}/`)
    );
  } catch {
    return true;
  }
}

/**
 * Revisit a board's apply hop until its landing is established. The old
 * boolean also counted refused requests, so only evidence for the current
 * apply URL can settle the lookup.
 */
export function unfollowedBoardLink(
  sql: Statements,
  card: ListingCard,
  row: StoredListing,
): boolean {
  if (!row.apply_url) return false;
  try {
    const own = new URL(card.url),
      apply = new URL(row.apply_url);
    const host = (url: URL) =>
      url.hostname.toLowerCase().replace(/^www\./u, "");
    if (host(own) !== host(apply) || !unboundApplyUrl(card, row.apply_url))
      return false;
  } catch {
    return false;
  }
  const followed = sql(
    "SELECT json_extract(facts_json, '$.applyLinkFollowedUrl') AS url FROM job_details WHERE job_id=?",
  ).get(row.id) as { url: string | null } | undefined;
  return (
    !followed?.url || normalizeUrl(followed.url) !== normalizeUrl(row.apply_url)
  );
}

export function providerCardMatchesStoredRow(
  sql: Statements,
  card: ListingCard,
  row: StoredListing,
): boolean {
  const facts = card.providerFacts;
  if (!facts || card.listingText === undefined || card.closed) return false;
  if (!row.full_read) return false;
  const listingDescription = text(card.listingText);
  if (!listingDescription) return false;
  if (text(card.title) !== text(row.title)) return false;
  if (text(facts.company) !== text(row.company)) return false;
  if (text(facts.location) !== text(row.location)) return false;
  if (toWorkModeMask(facts.workModes) !== row.work_modes) return false;
  if ((facts.employmentType ?? null) !== (row.employment_type ?? null))
    return false;
  if ((facts.salaryText ?? null) !== (row.salary_text ?? null)) return false;
  const expectedApplyUrl = sanitizeApplyUrl(facts.applyUrl);
  const storedDetails = sql(
    `SELECT json_extract(facts_json, '$.listingCardText') AS cardText,
            json_extract(facts_json, '$.applyLinkFollowedUrl') AS followedUrl
     FROM job_details WHERE job_id=?`,
  ).get(row.id) as
    | { cardText: string | null; followedUrl: string | null }
    | undefined;
  if (!providerApplyMatches({ expectedApplyUrl, row, card, storedDetails }))
    return false;
  if (listingDescription !== text(row.description)) return false;
  // Compare card metadata semantically for one-time legacy JSON migration
  // and verbatim for already-clean cards so eligibility/deadline edits never
  // slip past migration.
  const storedCardText = storedDetails?.cardText;
  if (storedCardText) {
    if (storedCardText.trimStart().startsWith("{")) {
      if (!legacyJsonMetadataMatchesCard(storedCardText, card.text))
        return false;
    } else if (
      normalizeCardText(storedCardText) !== normalizeCardText(card.text)
    ) {
      return false;
    }
  }
  return true;
}

export function legacyNeedsRead(
  card: ListingCard,
  row: StoredListing,
): boolean {
  const description = text(row.description);
  const providerOmitsApplyUrl =
    card.providerFacts !== undefined &&
    sanitizeApplyUrl(card.providerFacts.applyUrl) === null;
  if (
    !row.full_read ||
    !description ||
    (!row.apply_url && !providerOmitsApplyUrl)
  )
    return true;
  // Older readers could mark a description assembled from only the title
  // and location as complete. A new sighting should fetch the posting text.
  if (
    description === text(row.title) ||
    description === text([row.title, row.location].join(" "))
  )
    return true;
  if (text(card.title) !== text(row.title)) return true;
  if (card.companyHint && text(card.companyHint) !== text(row.company))
    return true;
  if (card.locationHint && text(card.locationHint) !== text(row.location))
    return true;
  if (
    card.listingText !== undefined &&
    text(card.listingText) !== text(row.description)
  )
    return true;
  if (legacyProviderDiffers(card, row)) return true;
  return row.apply_url ? unboundApplyUrl(card, row.apply_url) : false;
}

function legacyProviderDiffers(card: ListingCard, row: StoredListing) {
  const facts = card.providerFacts;
  if (facts) {
    const expectedApplyUrl = sanitizeApplyUrl(facts.applyUrl);
    const applyDiffers =
      expectedApplyUrl !== null
        ? row.apply_url === null ||
          normalizeUrl(expectedApplyUrl) !== normalizeUrl(row.apply_url)
        : row.apply_url !== null &&
          normalizeUrl(row.apply_url) !== normalizeUrl(card.url);
    if (
      facts.company !== row.company ||
      facts.location !== row.location ||
      toWorkModeMask(facts.workModes) !== row.work_modes ||
      applyDiffers ||
      facts.salaryText !== row.salary_text ||
      facts.employmentType !== row.employment_type
    )
      return true;
  }

  return false;
}

function providerApplyMatches(input: {
  expectedApplyUrl: string | null;
  row: StoredListing;
  card: ListingCard;
  storedDetails:
    | { cardText: string | null; followedUrl: string | null }
    | undefined;
}) {
  const { expectedApplyUrl, row, card, storedDetails } = input;
  if (expectedApplyUrl !== null) {
    if (
      row.apply_url === null ||
      normalizeUrl(expectedApplyUrl) !== normalizeUrl(row.apply_url)
    )
      return false;
  } else if (row.apply_url !== null) {
    // Allow feeds that omit applyUrl when the saved row only points at the
    // listing URL itself or a followed board redirect; refresh if the feed
    // withdrew a previously supplied direct form URL.
    const sameAsListing =
      normalizeUrl(row.apply_url) === normalizeUrl(card.url);
    const sameAsFollowed =
      Boolean(storedDetails?.followedUrl) &&
      normalizeUrl(row.apply_url) === normalizeUrl(storedDetails!.followedUrl!);
    if (!sameAsListing && !sameAsFollowed) return false;
  }

  return true;
}
