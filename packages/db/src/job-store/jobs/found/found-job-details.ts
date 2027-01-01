import type { StatementSync } from "node:sqlite";
import type { FoundJob, SourcePostingDate } from "@nestor/contracts";
import { normalizeCompactFieldForCompare } from "../../postings/listing-text-normalize";
import {
  sameNavigationUrl,
  isEmployerOrAtsListingUrl,
} from "../../postings/apply-targets";
import type { SavedListingRecord } from "./own-listing-fields";

export function refreshFoundDetails(input: {
  preserveOwnFacts: boolean;
  existingRecord: SavedListingRecord | undefined;
  existingFullRead: number;
  repeatFullReadCoreUnchanged: boolean;
  job: FoundJob;
  hasFactsPatch: boolean;
  postingChanged: boolean;
  effectiveFactsPatch: { [k: string]: unknown };
  refreshDetails: StatementSync;
  replaces: number;
  posting: NonNullable<FoundJob["facts"]>["employerPosting"];
  id: number;
}) {
  const {
    preserveOwnFacts,
    existingRecord,
    existingFullRead,
    repeatFullReadCoreUnchanged,
    job,
    hasFactsPatch,
    postingChanged,
    effectiveFactsPatch,
    refreshDetails,
    replaces,
    posting,
    id,
  } = input;
  const { nextDescription, nextSummary, nextSeniority, nextEmploymentType } =
    chooseFoundListingText({
      preserveOwnFacts,
      existingRecord,
      existingFullRead,
      repeatFullReadCoreUnchanged,
      job,
    });
  const { nextSalaryMin, nextSalaryMax, nextSalaryCurrency } =
    chooseFoundSalary({
      preserveOwnFacts,
      repeatFullReadCoreUnchanged,
      existingRecord,
      job,
    });
  const { detailsChanged } = foundDetailsChanged({
    preserveOwnFacts,
    hasFactsPatch,
    repeatFullReadCoreUnchanged,
    postingChanged,
    existingRecord,
    nextDescription,
    nextSummary,
    nextSeniority,
    nextEmploymentType,
    nextSalaryMin,
    nextSalaryMax,
    nextSalaryCurrency,
  });
  if (detailsChanged) {
    const patch = hasFactsPatch ? JSON.stringify(effectiveFactsPatch) : "{}";
    refreshDetails.run(
      replaces,
      nextDescription,
      nextDescription,
      nextDescription,
      hasFactsPatch || postingChanged ? 1 : 0,
      postingChanged ? 1 : 0,
      postingChanged ? JSON.stringify(posting) : null,
      patch,
      ...[
        nextSummary,
        nextSeniority,
        nextEmploymentType,
        nextSalaryMin,
        nextSalaryMax,
        nextSalaryCurrency,
      ].flatMap((value) => [replaces, value, value]),
      id,
    );
  }
}

function updateAvailabilityFacts(input: {
  preserveOwnFacts: boolean;
  job: FoundJob;
  existingRecord: SavedListingRecord | undefined;
  effectiveApplyUrl: string | null;
  fullRead: 1 | 0;
  rawFactsPatch: Record<string, unknown>;
  existingFacts: Record<string, unknown>;
}) {
  const {
    preserveOwnFacts,
    job,
    existingRecord,
    effectiveApplyUrl,
    fullRead,
    rawFactsPatch,
    existingFacts,
  } = input;
  const { clearsStaleAvailability } = availabilityWasRefreshed({
    preserveOwnFacts,
    job,
    existingRecord,
    effectiveApplyUrl,
    fullRead,
  });
  if (job.facts?.atsAvailabilityEvidence) {
    rawFactsPatch.atsAvailabilityEvidence = job.facts.atsAvailabilityEvidence;
  } else if (
    clearsStaleAvailability &&
    existingFacts.atsAvailabilityEvidence !== undefined
  ) {
    rawFactsPatch.atsAvailabilityEvidence = null;
  }
  if (job.facts?.applyLinkRedirectEvidence) {
    rawFactsPatch.applyLinkRedirectEvidence =
      job.facts.applyLinkRedirectEvidence;
  } else if (
    clearsStaleAvailability &&
    existingFacts.applyLinkRedirectEvidence !== undefined
  ) {
    rawFactsPatch.applyLinkRedirectEvidence = null;
  }
  // A later card can carry an age even without another full body read.
  // Merge it independently, leaving the detail page's dated quote intact.
  if (!preserveOwnFacts && job.facts?.postingDateEvidence)
    rawFactsPatch.postingDateEvidence = job.facts.postingDateEvidence;
}

export function buildFoundFactsPatch(input: {
  preserveOwnFacts: boolean;
  fullRead: 1 | 0;
  job: FoundJob;
  mergedSourceDates: SourcePostingDate[];
  incomingSourceDates: SourcePostingDate[];
  existingRecord: SavedListingRecord | undefined;
  effectiveApplyUrl: string | null;
  existingFacts: Record<string, unknown>;
  cardChanged: boolean;
  cardText: string | undefined;
  locationChanged: boolean;
  listingLocation: string | undefined;
}) {
  const {
    preserveOwnFacts,
    fullRead,
    job,
    mergedSourceDates,
    incomingSourceDates,
    existingRecord,
    effectiveApplyUrl,
    existingFacts,
    cardChanged,
    cardText,
    locationChanged,
    listingLocation,
  } = input;
  const replaces = preserveOwnFacts ? 0 : fullRead;
  const rawFactsPatch: Record<string, unknown> = replaces
    ? { ...job.facts }
    : fullRead && job.facts?.applyLinkFollowedUrl !== undefined
      ? { applyLinkFollowedUrl: job.facts.applyLinkFollowedUrl }
      : {};
  // Preserve labeled per-source dates across boards regardless of ingest order.
  if (mergedSourceDates.length > 0 && incomingSourceDates.length > 0) {
    rawFactsPatch.sourcePostingDates = mergedSourceDates;
  }
  updateAvailabilityFacts({
    preserveOwnFacts,
    job,
    existingRecord,
    effectiveApplyUrl,
    fullRead,
    rawFactsPatch,
    existingFacts,
  });
  if (existingRecord) {
    if (
      typeof existingFacts.applyLinkFollowedUrl === "string" &&
      typeof rawFactsPatch.applyLinkFollowedUrl === "string" &&
      sameNavigationUrl(
        existingFacts.applyLinkFollowedUrl,
        rawFactsPatch.applyLinkFollowedUrl,
      )
    ) {
      delete rawFactsPatch.applyLinkFollowedUrl;
    }
    if (cardChanged) rawFactsPatch.listingCardText = cardText;
    else delete rawFactsPatch.listingCardText;
    if (locationChanged)
      rawFactsPatch.listingLocation = listingLocation ?? null;
    else delete rawFactsPatch.listingLocation;
  }
  // Each successful read is a complete employer snapshot. A merge patch
  // would retain an office or a custom field removed by the employer.
  delete rawFactsPatch.employerPosting;
  const effectiveFactsPatch = Object.fromEntries(
    Object.entries(rawFactsPatch).filter(
      ([key, value]) =>
        JSON.stringify(existingFacts[key]) !== JSON.stringify(value),
    ),
  );
  const hasFactsPatch = Object.keys(effectiveFactsPatch).length > 0;

  return { replaces, effectiveFactsPatch, hasFactsPatch };
}

function availabilityWasRefreshed(input: {
  preserveOwnFacts: boolean;
  job: FoundJob;
  existingRecord: SavedListingRecord | undefined;
  effectiveApplyUrl: string | null;
  fullRead: 0 | 1;
}) {
  const { preserveOwnFacts, job, existingRecord, effectiveApplyUrl, fullRead } =
    input;
  // Preserve typed employer ATS availability / redirect observations even when
  // a mirror sighting arrives after the primary read. Conversely, a fresh
  // live employer posting snapshot, a changed apply target URL, or a fresh
  // open read of an employer/ATS listing clears stale 404 or redirect
  // observations from earlier reads.
  const applyTargetChanged =
    !preserveOwnFacts &&
    !job.hiddenReason &&
    Boolean(existingRecord?.apply_url) &&
    Boolean(effectiveApplyUrl) &&
    !sameNavigationUrl(existingRecord!.apply_url!, effectiveApplyUrl!);
  const freshOpenEmployerRead =
    !preserveOwnFacts &&
    fullRead === 1 &&
    !job.hiddenReason &&
    isEmployerOrAtsListingUrl(job.url, job.company);
  const clearsStaleAvailability =
    Boolean(job.facts?.employerPosting) ||
    applyTargetChanged ||
    freshOpenEmployerRead;

  return { clearsStaleAvailability };
}

function foundDetailsChanged(input: {
  preserveOwnFacts: boolean;
  hasFactsPatch: boolean;
  repeatFullReadCoreUnchanged: boolean;
  postingChanged: boolean;
  existingRecord: SavedListingRecord | undefined;
  nextDescription: string;
  nextSummary: string | null;
  nextSeniority: string | null;
  nextEmploymentType: string | null;
  nextSalaryMin: number | null;
  nextSalaryMax: number | null;
  nextSalaryCurrency: string | null;
}) {
  const {
    preserveOwnFacts,
    hasFactsPatch,
    repeatFullReadCoreUnchanged,
    postingChanged,
    existingRecord,
    nextDescription,
    nextSummary,
    nextSeniority,
    nextEmploymentType,
    nextSalaryMin,
    nextSalaryMax,
    nextSalaryCurrency,
  } = input;
  const detailsChanged = preserveOwnFacts
    ? hasFactsPatch
    : !repeatFullReadCoreUnchanged ||
      postingChanged ||
      !existingRecord ||
      nextDescription !== existingRecord.description ||
      hasFactsPatch ||
      nextSummary !== existingRecord.summary ||
      nextSeniority !== existingRecord.seniority ||
      nextEmploymentType !== existingRecord.employment_type ||
      nextSalaryMin !== existingRecord.salary_min ||
      nextSalaryMax !== existingRecord.salary_max ||
      nextSalaryCurrency !== existingRecord.salary_currency;

  return { detailsChanged };
}

function chooseFoundSalary(input: {
  preserveOwnFacts: boolean;
  repeatFullReadCoreUnchanged: boolean;
  existingRecord: SavedListingRecord | undefined;
  job: FoundJob;
}) {
  const { preserveOwnFacts, repeatFullReadCoreUnchanged, existingRecord, job } =
    input;
  const nextSalaryMin = preserveOwnFacts
    ? null
    : repeatFullReadCoreUnchanged && existingRecord
      ? (job.salaryMin ?? existingRecord.salary_min)
      : job.salaryMin;
  const nextSalaryMax = preserveOwnFacts
    ? null
    : repeatFullReadCoreUnchanged && existingRecord
      ? (job.salaryMax ?? existingRecord.salary_max)
      : job.salaryMax;
  const nextSalaryCurrency = preserveOwnFacts
    ? null
    : repeatFullReadCoreUnchanged && existingRecord
      ? (job.salaryCurrency ?? existingRecord.salary_currency)
      : job.salaryCurrency;

  return { nextSalaryMin, nextSalaryMax, nextSalaryCurrency };
}

function chooseFoundListingText(input: {
  preserveOwnFacts: boolean;
  existingRecord: SavedListingRecord | undefined;
  existingFullRead: number;
  repeatFullReadCoreUnchanged: boolean;
  job: FoundJob;
}) {
  const {
    preserveOwnFacts,
    existingRecord,
    existingFullRead,
    repeatFullReadCoreUnchanged,
    job,
  } = input;
  const nextDescription =
    preserveOwnFacts && existingRecord && existingFullRead === 1
      ? existingRecord.description
      : repeatFullReadCoreUnchanged && existingRecord
        ? existingRecord.description
        : job.description;
  const nextSummary = preserveOwnFacts
    ? null
    : repeatFullReadCoreUnchanged && existingRecord
      ? existingRecord.summary !== null
        ? existingRecord.summary
        : job.summary
      : job.summary;
  const nextSeniority = preserveOwnFacts
    ? null
    : repeatFullReadCoreUnchanged && existingRecord
      ? job.seniority !== null &&
        normalizeCompactFieldForCompare(job.seniority) !==
          normalizeCompactFieldForCompare(existingRecord.seniority ?? "")
        ? job.seniority
        : existingRecord.seniority
      : job.seniority;
  const nextEmploymentType = preserveOwnFacts
    ? null
    : repeatFullReadCoreUnchanged && existingRecord
      ? job.employmentType !== null &&
        normalizeCompactFieldForCompare(job.employmentType) !==
          normalizeCompactFieldForCompare(existingRecord.employment_type ?? "")
        ? job.employmentType
        : existingRecord.employment_type
      : job.employmentType;

  return { nextDescription, nextSummary, nextSeniority, nextEmploymentType };
}
