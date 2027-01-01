import {
  type ProfileReviewItem,
  type CandidateProfile,
  type JobSearchPreferences,
  savedCurrencyForResumeImport,
  hasProfileSetupPlaceholderValue,
} from "@nestor/contracts";
import {
  uniqueStrings,
  normalizeText,
} from "../../shared/job-finder-text-and-ids";

export type TargetDomain = ProfileReviewItem["target"]["domain"];
export type TargetKey = ProfileReviewItem["target"]["key"];

function getPreferredApplicationLinkUrls(profile: CandidateProfile): string[] {
  return uniqueStrings(
    profile.applicationIdentity.preferredLinkIds.flatMap((linkId) => {
      const url = profile.links.find((entry) => entry.id === linkId)?.url;
      return typeof url === "string" && url.trim().length > 0 ? [url] : [];
    }),
  );
}

export function getCurrentTargetValue(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  target: ProfileReviewItem["target"],
): unknown {
  switch (target.domain) {
    case "identity":
      if (target.key === "contactPath") {
        return uniqueStrings([profile.email ?? "", profile.phone ?? ""]);
      }

      return (profile as Record<string, unknown>)[target.key] ?? null;
    case "application_identity":
      if (target.key === "preferredLinkUrls") {
        return getPreferredApplicationLinkUrls(profile);
      }

      return (
        (profile.applicationIdentity as Record<string, unknown>)[target.key] ??
        null
      );
    case "work_eligibility":
      return getWorkEligibilityTargetValue(profile, target);
    case "professional_summary":
      return profile.professionalSummary[
        target.key as keyof CandidateProfile["professionalSummary"]
      ];
    case "search_preferences":
      if (target.key === "salaryCurrency")
        return savedCurrencyForResumeImport(searchPreferences);
      return searchPreferences[target.key as keyof JobSearchPreferences];
    case "narrative":
      return profile.narrative[
        target.key as keyof CandidateProfile["narrative"]
      ];
    case "answer_bank":
      return null;
    default:
      return getRecordTargetValue(profile, target);
  }
}

function getRecordTargetValue(
  profile: CandidateProfile,
  target: ProfileReviewItem["target"],
): unknown {
  switch (target.domain) {
    case "experience":
      if (target.key !== "record") {
        return null;
      }
      return target.recordId
        ? (profile.experiences.find(
            (record) => record.id === target.recordId,
          ) ?? null)
        : profile.experiences;
    case "education":
      if (target.key !== "record") {
        return null;
      }
      return target.recordId
        ? (profile.education.find((record) => record.id === target.recordId) ??
            null)
        : profile.education;
    default:
      return getSupportingRecordTargetValue(profile, target);
  }
}

export function hasCurrentTargetValue(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  target: ProfileReviewItem["target"],
): boolean {
  const value = getCurrentTargetValue(profile, searchPreferences, target);

  if (typeof value === "string") {
    if (
      target.domain === "identity" &&
      target.key === "headline" &&
      !hasPlaceholderAwareIdentityValue(value, "headline")
    ) {
      return false;
    }

    if (
      target.domain === "identity" &&
      target.key === "currentLocation" &&
      !hasPlaceholderAwareIdentityValue(value, "currentLocation")
    ) {
      return false;
    }

    return hasMeaningfulText(value);
  }

  if (typeof value === "number") {
    if (target.domain === "identity" && target.key === "yearsExperience") {
      // Zero is a valid, intentional answer for a first-job profile. The
      // editor rejects empty/invalid values before they reach this canonical
      // review pipeline, while the profile schema keeps the stored value a
      // non-negative integer.
      return value >= 0;
    }

    return true;
  }

  if (typeof value === "boolean") {
    return true;
  }

  if (Array.isArray(value)) {
    return value.length > 0;
  }

  if (value && typeof value === "object") {
    return Object.values(value).some((entry) => {
      if (typeof entry === "string") {
        return hasMeaningfulText(entry);
      }

      if (typeof entry === "number" || typeof entry === "boolean") {
        return true;
      }

      return Array.isArray(entry) ? entry.length > 0 : false;
    });
  }

  return false;
}

export function normalizeComparableSummary(
  value: string | null,
): string | null {
  return value ? normalizeText(value) : null;
}

export function hasMeaningfulText(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function hasPlaceholderAwareIdentityValue(
  value: string | null | undefined,
  field: "headline" | "currentLocation",
): boolean {
  return Boolean(
    hasMeaningfulText(value) && !hasProfileSetupPlaceholderValue(field, value),
  );
}

function getWorkEligibilityTargetValue(
  profile: CandidateProfile,
  target: ProfileReviewItem["target"],
): unknown {
  switch (target.key) {
    case "authorizedWorkCountries":
      return profile.workEligibility.authorizedWorkCountries;
    case "requiresVisaSponsorship":
      return profile.workEligibility.requiresVisaSponsorship;
    case "willingToRelocate":
      return profile.workEligibility.willingToRelocate;
    case "willingToTravel":
      return profile.workEligibility.willingToTravel;
    case "remoteEligible":
      return profile.workEligibility.remoteEligible;
    case "availableStartDate":
      return profile.workEligibility.availableStartDate;
    case "noticePeriodDays":
      return profile.workEligibility.noticePeriodDays;
    default:
      return null;
  }
}

function getSupportingRecordTargetValue(
  profile: CandidateProfile,
  target: ProfileReviewItem["target"],
): unknown {
  switch (target.domain) {
    case "certification":
      return getCertificationTargetValue(profile, target);
    case "project":
      if (target.key !== "record") {
        return null;
      }
      return target.recordId
        ? (profile.projects.find((record) => record.id === target.recordId) ??
            null)
        : profile.projects;
    case "link":
      if (target.key !== "record") {
        return null;
      }
      return target.recordId
        ? (profile.links.find((record) => record.id === target.recordId) ??
            null)
        : profile.links;
    case "language":
      if (target.key !== "record") {
        return null;
      }
      return target.recordId
        ? (profile.spokenLanguages.find(
            (record) => record.id === target.recordId,
          ) ?? null)
        : profile.spokenLanguages;
    case "proof_point":
      if (target.key !== "record") {
        return null;
      }
      return target.recordId
        ? (profile.proofBank.find((record) => record.id === target.recordId) ??
            null)
        : profile.proofBank;
    default:
      return null;
  }
}

function getCertificationTargetValue(
  profile: CandidateProfile,
  target: ProfileReviewItem["target"],
): unknown {
  if (target.key !== "record") {
    return null;
  }
  return target.recordId
    ? (profile.certifications.find((record) => record.id === target.recordId) ??
        null)
    : profile.certifications;
}
