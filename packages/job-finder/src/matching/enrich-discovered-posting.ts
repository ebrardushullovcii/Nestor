import {
  jobPostingDetailQualityValues,
  type JobPosting,
  type JobPostingDetailQuality,
  type SavedJob,
} from "@nestor/contracts";
import { parseNormalizedCompensation } from "./matching-compensation";
import { hasEquivalentListingContentIdentity } from "./job-identity";
import { prepareDiscoveryPosting } from "./discovery-posting-preparation";
import { assessJobPostingDetailQuality } from "./job-posting-detail-quality";
import { isLikelyAccessGateListingUrl } from "./listing-sightings";
import { normalizeText, uniqueStrings } from "../shared/shared";
import { detectAtsProvider } from "./posting-ats-provider";
import {
  buildKeywordSignals,
  buildScreeningHints,
  mergeKeywordSignals,
} from "./posting-screening-signals";

function selectLatestProviderUpdate(
  incoming: string | null,
  existing: string | null | undefined,
): string | null {
  if (!incoming) {
    return existing ?? null;
  }
  if (!existing) {
    return incoming;
  }
  return Date.parse(incoming) >= Date.parse(existing) ? incoming : existing;
}

function jobPostingDetailQualityRank(quality: JobPostingDetailQuality): number {
  return jobPostingDetailQualityValues.indexOf(quality);
}

function strongestDetailQuality(
  left: JobPostingDetailQuality,
  right: JobPostingDetailQuality,
): JobPostingDetailQuality {
  return jobPostingDetailQualityRank(left) >= jobPostingDetailQualityRank(right)
    ? left
    : right;
}

// Historical quality metadata remains evidence even if the current rubric
// cannot reconstruct it. Incoming strength is grounded in current content.
function hasWeakerIncomingDetailEvidence(
  posting: JobPosting,
  existingJob: SavedJob,
): boolean {
  const incomingRank = jobPostingDetailQualityRank(
    assessJobPostingDetailQuality(posting),
  );
  if (incomingRank === jobPostingDetailQualityValues.length - 1) return false;
  const existingQuality = strongestDetailQuality(
    existingJob.detailQuality,
    assessJobPostingDetailQuality(existingJob),
  );

  return incomingRank < jobPostingDetailQualityRank(existingQuality);
}

// Preserved groups cover every resume-affecting content field verbatim so a
// weaker recrawl leaves the stored resume-staleness signature untouched.
// Card-level freshness (lastSeenAt, providerUpdatedAt, provenance) still flows;
// nullable evidence links only fall back when the thinner recrawl dropped them.
function preserveRicherExistingDetail(
  enrichedPosting: JobPosting,
  existingJob: SavedJob,
): JobPosting {
  const existingQuality = strongestDetailQuality(
    existingJob.detailQuality,
    assessJobPostingDetailQuality(existingJob),
  );

  return {
    ...enrichedPosting,
    title: existingJob.title,
    company: existingJob.company,
    location: existingJob.location,
    workMode: [...existingJob.workMode],
    summary: existingJob.summary,
    description: existingJob.description,
    keySkills: [...existingJob.keySkills],
    responsibilities: [...existingJob.responsibilities],
    minimumQualifications: [...existingJob.minimumQualifications],
    preferredQualifications: [...existingJob.preferredQualifications],
    benefits: [...existingJob.benefits],
    seniority: existingJob.seniority,
    employmentType: existingJob.employmentType,
    department: existingJob.department,
    team: existingJob.team,
    salaryText: enrichedPosting.salaryText ?? existingJob.salaryText,
    employerWebsiteUrl:
      enrichedPosting.employerWebsiteUrl ?? existingJob.employerWebsiteUrl,
    employerDomain:
      enrichedPosting.employerDomain ?? existingJob.employerDomain,
    detailQuality: existingQuality,
    keywordSignals: [...existingJob.keywordSignals],
  };
}

export function enrichDiscoveredPosting(
  posting: JobPosting,
  existingJob: SavedJob | undefined,
): JobPosting {
  const normalizedCompensation = parseNormalizedCompensation(
    posting.salaryText,
  );
  const screeningHints = buildScreeningHints(posting);
  const existingCompensation = existingJob?.normalizedCompensation;
  const postingKeywordSignals = posting.keywordSignals ?? [];

  const enrichedPosting: JobPosting = {
    ...posting,
    title:
      existingJob &&
      normalizeText(existingJob.title).length >
        normalizeText(posting.title).length &&
      hasEquivalentListingContentIdentity(posting, existingJob)
        ? existingJob.title
        : posting.title,
    ...mergePostingHistory(posting, existingJob),
    normalizedCompensation: mergePostingCompensation(
      posting,
      existingJob,
      existingCompensation,
      normalizedCompensation,
    ),
    atsProvider:
      posting.atsProvider ??
      existingJob?.atsProvider ??
      detectAtsProvider(posting),
    screeningHints: mergeScreeningHints(screeningHints, existingJob),
    keywordSignals: mergeKeywordSignals(
      existingJob?.keywordSignals ?? [],
      postingKeywordSignals.length > 0
        ? postingKeywordSignals
        : buildKeywordSignals(posting),
    ),
  };

  if (
    existingJob &&
    isLikelyAccessGateListingUrl(posting.canonicalUrl) &&
    !isLikelyAccessGateListingUrl(existingJob.canonicalUrl)
  ) {
    return prepareDiscoveryPosting(
      {
        ...preserveRicherExistingDetail(enrichedPosting, existingJob),
        title: existingJob.title,
        canonicalUrl: existingJob.canonicalUrl,
        applicationUrl: existingJob.applicationUrl,
      },
      existingJob,
    );
  }

  if (existingJob && hasWeakerIncomingDetailEvidence(posting, existingJob)) {
    return prepareDiscoveryPosting(
      preserveRicherExistingDetail(enrichedPosting, existingJob),
      existingJob,
    );
  }

  return prepareDiscoveryPosting(enrichedPosting);
}

function mergePostingHistory(
  posting: JobPosting,
  existingJob: SavedJob | undefined,
) {
  return {
    providerUpdatedAt: selectLatestProviderUpdate(
      posting.providerUpdatedAt,
      existingJob?.providerUpdatedAt,
    ),
    applicationUrl:
      posting.applicationUrl ??
      existingJob?.applicationUrl ??
      (posting.applyPath === "external_redirect"
        ? posting.employerWebsiteUrl
        : null),
    firstSeenAt:
      existingJob?.firstSeenAt ?? posting.firstSeenAt ?? posting.discoveredAt,
    lastSeenAt: posting.lastSeenAt ?? posting.discoveredAt,
    // A re-sighting from a listing card has not read the page. Dropping the
    // earlier read's record made every later search read every saved page
    // again, which is also how a board that rate-limits got asked twice.
    listingDetailFetch:
      posting.listingDetailFetch ?? existingJob?.listingDetailFetch ?? null,
    lastVerifiedActiveAt: posting.lastVerifiedActiveAt ?? posting.discoveredAt,
    // Salary the listing stated, kept across re-sightings so a card-only
    // re-read does not silently drop what a detail page published.
    salaryText: posting.salaryText ?? existingJob?.salaryText ?? null,
  };
}

function mergePostingCompensation(
  posting: JobPosting,
  existingJob: SavedJob | undefined,
  existingCompensation: SavedJob["normalizedCompensation"] | undefined,
  normalizedCompensation: JobPosting["normalizedCompensation"],
): JobPosting["normalizedCompensation"] {
  // A band may only survive while some sighting of this listing actually
  // stated a salary. Carrying an earlier band onto a posting that states
  // none is how a figure no employer published reached the screen.
  return existingCompensation &&
    (posting.salaryText ?? existingJob?.salaryText) &&
    (existingCompensation.minAmount !== null ||
      existingCompensation.maxAmount !== null)
    ? {
        ...existingCompensation,
        ...normalizedCompensation,
        currency:
          normalizedCompensation.currency ?? existingCompensation.currency,
        interval:
          normalizedCompensation.interval ?? existingCompensation.interval,
        minAmount:
          normalizedCompensation.minAmount ?? existingCompensation.minAmount,
        maxAmount:
          normalizedCompensation.maxAmount ?? existingCompensation.maxAmount,
        minAnnualUsd:
          normalizedCompensation.minAnnualUsd ??
          existingCompensation.minAnnualUsd,
        maxAnnualUsd:
          normalizedCompensation.maxAnnualUsd ??
          existingCompensation.maxAnnualUsd,
      }
    : normalizedCompensation;
}

function mergeScreeningHints(
  screeningHints: SavedJob["screeningHints"],
  existingJob: SavedJob | undefined,
): SavedJob["screeningHints"] {
  return {
    sponsorshipText:
      screeningHints.sponsorshipText ??
      existingJob?.screeningHints.sponsorshipText ??
      null,
    requiresSecurityClearance:
      screeningHints.requiresSecurityClearance ??
      existingJob?.screeningHints.requiresSecurityClearance ??
      null,
    relocationText:
      screeningHints.relocationText ??
      existingJob?.screeningHints.relocationText ??
      null,
    travelText:
      screeningHints.travelText ??
      existingJob?.screeningHints.travelText ??
      null,
    remoteGeographies: uniqueStrings([
      ...(existingJob?.screeningHints.remoteGeographies ?? []),
      ...screeningHints.remoteGeographies,
    ]),
    ...mergeConsentHints(screeningHints, existingJob),
  };
}

function mergeConsentHints(
  screeningHints: SavedJob["screeningHints"],
  existingJob: SavedJob | undefined,
) {
  return {
    requiresConsentInterrupt:
      screeningHints.requiresConsentInterrupt ??
      existingJob?.screeningHints.requiresConsentInterrupt ??
      null,
    requiresConsentInterruptKind:
      screeningHints.requiresConsentInterruptKind ??
      existingJob?.screeningHints.requiresConsentInterruptKind ??
      null,
  };
}
