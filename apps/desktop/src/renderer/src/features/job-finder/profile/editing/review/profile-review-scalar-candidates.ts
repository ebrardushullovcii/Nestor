import { hasProfileSetupPlaceholderValue } from "@nestor/contracts";
import type {
  CandidateProfile,
  ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import type { ProfileEditorValues } from "../fields/profile-editor-types";

const PROFILE_FRESH_START_ID = "candidate_fresh_start";

const REVIEW_TEXT_FIELDS = {
  "identity.firstName": "firstName",
  "identity.middleName": "middleName",
  "identity.lastName": "lastName",
  "identity.dateOfBirth": "dateOfBirth",
  "location.currentCity": "currentCity",
  "location.currentRegion": "currentRegion",
  "location.currentCountry": "currentCountry",
  "location.streetAddress": "streetAddress",
  "location.postalCode": "postalCode",
  "location.timeZone": "timeZone",
  "identity.timeZone": "timeZone",
  "contact.email": "email",
  "contact.secondaryEmail": "secondaryEmail",
  "contact.phone": "phone",
  "contact.backupPhone": "backupPhone",
  "contact.linkedinUrl": "linkedinUrl",
  "contact.githubUrl": "githubUrl",
  "contact.portfolioUrl": "portfolioUrl",
  "contact.personalWebsiteUrl": "personalWebsiteUrl",
} as const;

export function applyScalarReviewCandidate(
  nextValues: ProfileEditorValues,
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidateSummary,
) {
  const target = candidate.target.section + "." + candidate.target.key;
  if (Object.hasOwn(REVIEW_TEXT_FIELDS, target)) {
    const field = REVIEW_TEXT_FIELDS[target as keyof typeof REVIEW_TEXT_FIELDS];
    const saved = profile[field];
    if (
      typeof candidate.value === "string" &&
      !(typeof saved === "string" && saved.trim())
    ) {
      nextValues.identity[field] = candidate.value;
    }
    return;
  }
  if (target === "identity.citizenshipCountries") {
    applyCitizenshipSuggestion(nextValues, profile, candidate.value);
    return;
  }
  switch (target) {
    case "identity.headline":
      if (
        (profile.headline === null ||
          hasProfileSetupPlaceholderValue("headline", profile.headline)) &&
        typeof candidate.value === "string"
      ) {
        nextValues.identity.headline = candidate.value;
      }
      break;
    case "identity.summary":
      if (
        (profile.summary === null ||
          hasProfileSetupPlaceholderValue("summary", profile.summary)) &&
        typeof candidate.value === "string"
      ) {
        nextValues.identity.summary = candidate.value;
        nextValues.summary.fullSummary = candidate.value;
      }
      break;
    case "identity.yearsExperience":
      applyYearsExperienceSuggestion(nextValues, profile, candidate.value);
      break;
    case "location.currentLocation":
      if (
        (profile.currentLocation === null ||
          hasProfileSetupPlaceholderValue(
            "currentLocation",
            profile.currentLocation,
          )) &&
        typeof candidate.value === "string"
      ) {
        nextValues.identity.currentLocation = candidate.value;
      }
      break;
  }
}

function applyCitizenshipSuggestion(
  nextValues: ProfileEditorValues,
  profile: CandidateProfile,
  value: unknown,
) {
  if (profile.citizenshipCountries.length > 0 || !Array.isArray(value)) return;
  const countries = value
    .filter(
      (entry): entry is string =>
        typeof entry === "string" && entry.trim().length > 0,
    )
    .map((entry) => entry.trim());
  if (countries.length > 0)
    nextValues.identity.citizenshipCountries = countries.join(", ");
}

function applyYearsExperienceSuggestion(
  nextValues: ProfileEditorValues,
  profile: CandidateProfile,
  value: unknown,
) {
  if (
    profile.id === PROFILE_FRESH_START_ID &&
    profile.yearsExperience === 0 &&
    typeof value === "number"
  ) {
    nextValues.identity.yearsExperience = String(value);
  }
}
