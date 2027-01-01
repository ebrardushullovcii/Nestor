import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  type CandidateProfile,
  type ResumeImportFieldCandidate,
  CandidateWorkEligibilitySchema,
  type JobSearchPreferences,
} from "@nestor/contracts";
import {
  existingScalarValueForCandidate,
  isPlaceholderScalarValue,
} from "../saved-profile/resume-import-saved-scalar-values";
import { isObject, toStringArray } from "./resume-import-common";
import { normalizedStringValuesMatch } from "../saved-profile/resume-import-list-comparison";
import {
  normalizeLinkForComparison,
  savedProfileLinkUrls,
} from "../saved-profile/resume-import-link-comparison";
import { isDocumentTextCandidate } from "../adjudication/resume-import-candidate-scoring";
import { hasSufficientEvidence } from "../adjudication/resume-import-candidate-scoring";

export function parseYearsExperienceValue(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === "string") {
    const match =
      /^\s*(\d+(?:\.\d+)?)\s*(?:\+|plus)?(?:\s*years?(?:\s+of\s+experience)?)?\s*$/i.exec(
        value,
      );
    if (!match?.[1]) {
      return null;
    }
    const parsed = Number.parseFloat(match[1]);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function normalizeLocationForComparison(value: string): string {
  return normalizeText(
    value
      .trim()
      .replace(/^Address:\s*/i, "")
      .replace(/\s*\([^)]*\)\s*$/u, "")
      .trim(),
  );
}

// Punctuation carries meaning in UTC offsets and IANA zone identifiers.
export function comparableScalar(key: string, value: string): string {
  return key === "timeZone" ? value.trim().toLowerCase() : normalizeText(value);
}

export function normalizePhoneDigits(value: string): string {
  return value.replace(/\D/gu, "");
}

function limitedWorkPermissionsMatch(
  saved: NonNullable<
    CandidateProfile["workEligibility"]["limitedWorkPermissions"]
  >,
  incoming: ResumeImportFieldCandidate["value"],
): boolean {
  const parsed =
    CandidateWorkEligibilitySchema.shape.limitedWorkPermissions.safeParse(
      incoming,
    );
  if (!parsed.success || !parsed.data) return false;
  const key = (permission: (typeof saved)[number]) =>
    JSON.stringify([
      normalizeText(permission.country),
      normalizeText(permission.conditions),
      permission.requiresFutureSponsorship,
    ]);
  const savedKeys = new Set(saved.map(key));
  const importedKeys = new Set(parsed.data.map(key));
  return (
    savedKeys.size === importedKeys.size &&
    [...importedKeys].every((entry) => savedKeys.has(entry))
  );
}

export function scalarValueConflictsWithWorkspace(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
): boolean {
  const currentValue = existingScalarValueForCandidate(
    profile,
    searchPreferences,
    candidate,
  );

  if (currentValue === undefined || currentValue === null) {
    return false;
  }

  if (isPlaceholderScalarValue(profile, candidate, currentValue)) {
    return false;
  }

  if (candidate.target.key === "limitedWorkPermissions") {
    const saved = profile.workEligibility.limitedWorkPermissions;
    return Boolean(
      saved?.length && !limitedWorkPermissionsMatch(saved, candidate.value),
    );
  }

  if (
    candidate.target.section === "identity" &&
    candidate.target.key === "yearsExperience"
  ) {
    const currentYears = parseYearsExperienceValue(currentValue);
    const candidateYears = parseYearsExperienceValue(candidate.value);
    if (currentYears !== null && candidateYears !== null) {
      return currentYears !== candidateYears;
    }
  }

  if (typeof currentValue === "string" && typeof candidate.value === "string") {
    return stringScalarConflicts(currentValue, candidate, candidate.value);
  }

  return nonStringScalarConflicts(currentValue, candidate);
}

export function scalarValueMatchesWorkspace(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
): boolean {
  if (
    candidate.target.section === "application_identity" &&
    candidate.target.key === "preferredLinkUrls"
  ) {
    const urls = toStringArray(candidate.value)
      .map((entry) => normalizeLinkForComparison(entry))
      .filter((entry): entry is string => Boolean(entry));
    if (urls.length === 0) {
      return false;
    }
    const savedLinks = savedProfileLinkUrls(profile);
    return urls.every((url) => savedLinks.has(url));
  }

  const currentValue = existingScalarValueForCandidate(
    profile,
    searchPreferences,
    candidate,
  );

  if (
    currentValue === undefined ||
    currentValue === null ||
    isPlaceholderScalarValue(profile, candidate, currentValue)
  ) {
    return false;
  }

  if (candidate.target.key === "limitedWorkPermissions") {
    const saved = profile.workEligibility.limitedWorkPermissions;
    return Boolean(
      saved && limitedWorkPermissionsMatch(saved, candidate.value),
    );
  }

  return scalarValueMatchesCandidate(
    currentValue,
    candidate,
    profile.currentCity,
  );
}

/** Use the same comparison for a saved value and an earlier reading of the document. */
export function scalarValueMatchesCandidate(
  currentValue: unknown,
  candidate: ResumeImportFieldCandidate,
  currentCity?: string | null,
): boolean {
  if (
    candidate.target.section === "identity" &&
    candidate.target.key === "yearsExperience"
  ) {
    const currentYears = parseYearsExperienceValue(currentValue);
    const candidateYears = parseYearsExperienceValue(candidate.value);
    if (currentYears !== null && candidateYears !== null) {
      return currentYears === candidateYears;
    }
  }

  if (typeof currentValue === "string" && typeof candidate.value === "string") {
    return stringScalarMatches(currentValue, candidate, {
      value: candidate.value,
      currentCity,
    });
  }

  if (
    typeof currentValue === "boolean" &&
    typeof candidate.value === "boolean"
  ) {
    return currentValue === candidate.value;
  }

  if (
    (candidate.target.section === "work_eligibility" ||
      candidate.target.key === "employmentTypes" ||
      candidate.target.key === "citizenshipCountries") &&
    Array.isArray(currentValue) &&
    currentValue.length > 0
  ) {
    return normalizedStringValuesMatch(
      currentValue.filter(
        (entry): entry is string => typeof entry === "string",
      ),
      toStringArray(candidate.value),
    );
  }

  if (
    candidate.target.key === "compensation" &&
    isObject(currentValue) &&
    isObject(candidate.value)
  ) {
    return Object.entries(candidate.value).every(
      ([key, value]) => currentValue[key] === value,
    );
  }
  return (
    typeof currentValue === "number" &&
    typeof candidate.value === "number" &&
    currentValue === candidate.value
  );
}

export function shouldPreferCandidateOverExistingValue(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
): boolean {
  const currentValue = existingScalarValueForCandidate(
    profile,
    searchPreferences,
    candidate,
  );

  if (currentValue === undefined || currentValue === null) {
    return true;
  }

  if (isPlaceholderScalarValue(profile, candidate, currentValue)) {
    return true;
  }

  if (isDocumentTextCandidate(candidate) && hasSufficientEvidence(candidate)) {
    if (
      typeof currentValue === "string" &&
      typeof candidate.value === "string"
    ) {
      return (
        comparableScalar(candidate.target.key, currentValue) !==
        comparableScalar(candidate.target.key, candidate.value)
      );
    }

    return currentValue !== candidate.value;
  }

  return !scalarValueConflictsWithWorkspace(
    profile,
    searchPreferences,
    candidate,
  );
}

function stringScalarConflicts(
  currentValue: string,
  candidate: ResumeImportFieldCandidate,
  value: string,
) {
  if (
    candidate.target.section === "contact" &&
    ["linkedinUrl", "githubUrl", "portfolioUrl", "personalWebsiteUrl"].includes(
      candidate.target.key,
    )
  ) {
    const currentLink = normalizeLinkForComparison(currentValue);
    const candidateLink = normalizeLinkForComparison(value);
    if (currentLink && candidateLink) {
      return currentLink !== candidateLink;
    }
  }
  if (
    candidate.target.key === "phone" ||
    candidate.target.key === "backupPhone" ||
    candidate.target.key === "preferredPhone"
  ) {
    const currentDigits = normalizePhoneDigits(currentValue);
    const candidateDigits = normalizePhoneDigits(value);
    if (currentDigits && candidateDigits) {
      return currentDigits !== candidateDigits;
    }
  }
  if (
    candidate.target.section === "location" &&
    candidate.target.key === "currentLocation"
  ) {
    return (
      normalizeLocationForComparison(currentValue) !==
      normalizeLocationForComparison(value)
    );
  }
  return (
    comparableScalar(candidate.target.key, currentValue) !==
    comparableScalar(candidate.target.key, value)
  );
}

function stringScalarMatches(
  currentValue: string,
  candidate: ResumeImportFieldCandidate,
  {
    value,
    currentCity,
  }: { value: string; currentCity: string | null | undefined },
) {
  if (
    candidate.target.section === "contact" &&
    ["linkedinUrl", "githubUrl", "portfolioUrl", "personalWebsiteUrl"].includes(
      candidate.target.key,
    )
  ) {
    const currentLink = normalizeLinkForComparison(currentValue);
    const candidateLink = normalizeLinkForComparison(value);
    return Boolean(
      currentLink && candidateLink && currentLink === candidateLink,
    );
  }
  if (
    candidate.target.key === "phone" ||
    candidate.target.key === "backupPhone" ||
    candidate.target.key === "preferredPhone"
  ) {
    const currentDigits = normalizePhoneDigits(currentValue);
    const candidateDigits = normalizePhoneDigits(value);
    if (currentDigits && candidateDigits) {
      return currentDigits === candidateDigits;
    }
  }
  if (
    candidate.target.section === "location" &&
    candidate.target.key === "currentLocation"
  ) {
    const normalizedCurrent = normalizeLocationForComparison(currentValue);
    const normalizedCandidate = normalizeLocationForComparison(value);
    if (!normalizedCurrent || !normalizedCandidate) {
      return false;
    }
    if (normalizedCurrent === normalizedCandidate) {
      return true;
    }
    const savedCity = currentCity
      ? normalizeLocationForComparison(currentCity)
      : "";
    return Boolean(savedCity && normalizedCandidate === savedCity);
  }
  return (
    comparableScalar(candidate.target.key, currentValue) ===
    comparableScalar(candidate.target.key, value)
  );
}

function nonStringScalarConflicts(
  currentValue: unknown,
  candidate: ResumeImportFieldCandidate,
) {
  if (typeof currentValue === "number" && typeof candidate.value === "number") {
    return currentValue !== candidate.value;
  }
  if (
    candidate.target.key === "compensation" &&
    isObject(currentValue) &&
    isObject(candidate.value)
  ) {
    return Object.entries(candidate.value).some(
      ([key, value]) => currentValue[key] !== value,
    );
  }

  if (
    (candidate.target.key === "employmentTypes" ||
      candidate.target.key === "citizenshipCountries") &&
    Array.isArray(currentValue) &&
    currentValue.length > 0
  ) {
    return !normalizedStringValuesMatch(
      toStringArray(currentValue),
      toStringArray(candidate.value),
    );
  }
  return false;
}
