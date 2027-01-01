import {
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeImportFieldCandidate,
  savedCurrencyForResumeImport,
} from "@nestor/contracts";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  PROFILE_PLACEHOLDER_HEADLINE,
  PROFILE_PLACEHOLDER_SUMMARY,
  PROFILE_PLACEHOLDER_LOCATION,
} from "../../shared/workspace-defaults";

export function existingScalarValueForCandidate(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
): unknown {
  const key = `${candidate.target.section}.${candidate.target.key}`;
  return savedIdentityValue(profile, searchPreferences, key);
}

export function isEmptyWorkEligibilityValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (Array.isArray(value) && value.length === 0)
  );
}

export function isPlaceholderScalarValue(
  _profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
  currentValue: unknown,
): boolean {
  // A stored placeholder is empty no matter what else was saved since.
  // Requiring a fully fresh-start profile here stranded the placeholder
  // headline forever once the name alone had been written (a deferred
  // vision pass or a second import could never replace it).
  if (candidate.target.key === "yearsExperience") {
    return typeof currentValue === "number" && currentValue <= 0;
  }

  if (typeof currentValue !== "string") {
    return false;
  }

  switch (candidate.target.key) {
    case "firstName":
      return normalizeText(currentValue) === "new";
    case "lastName":
      return normalizeText(currentValue) === "candidate";
    case "fullName":
      return normalizeText(currentValue) === "new candidate";
    case "headline":
      return currentValue === PROFILE_PLACEHOLDER_HEADLINE;
    case "summary":
      return currentValue === PROFILE_PLACEHOLDER_SUMMARY;
    case "currentLocation":
      return currentValue === PROFILE_PLACEHOLDER_LOCATION;
    default:
      return false;
  }
}

function savedIdentityValue(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  key: string,
) {
  switch (key) {
    case "identity.fullName":
      return profile.fullName;
    case "identity.firstName":
      return profile.firstName;
    case "identity.middleName":
      return profile.middleName;
    case "identity.lastName":
      return profile.lastName;
    case "identity.headline":
      return profile.headline;
    case "identity.summary":
      return profile.summary;
    case "identity.yearsExperience":
      return profile.yearsExperience;
    case "location.currentCity":
      return profile.currentCity;
    case "location.currentRegion":
      return profile.currentRegion;
    case "location.currentCountry":
      return profile.currentCountry;
    case "location.currentLocation":
      return profile.currentLocation;
    case "location.timeZone":
    case "identity.timeZone":
      return profile.timeZone;
    case "location.streetAddress":
      return profile.streetAddress;
    case "location.postalCode":
      return profile.postalCode;
    case "identity.dateOfBirth":
      return profile.dateOfBirth;
    case "identity.citizenshipCountries":
      return profile.citizenshipCountries;
    default:
      return savedContactAndNarrativeValue(profile, searchPreferences, key);
  }
}

function savedContactAndNarrativeValue(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  key: string,
) {
  switch (key) {
    case "contact.email":
      return profile.email;
    case "contact.secondaryEmail":
      return profile.secondaryEmail;
    case "contact.phone":
      return profile.phone;
    case "contact.backupPhone":
      return profile.backupPhone;
    case "contact.portfolioUrl":
      return profile.portfolioUrl;
    case "contact.linkedinUrl":
      return profile.linkedinUrl;
    case "contact.githubUrl":
      return profile.githubUrl;
    case "contact.personalWebsiteUrl":
      return profile.personalWebsiteUrl;
    case "application_identity.preferredEmail":
      return profile.applicationIdentity.preferredEmail ?? profile.email;
    case "application_identity.preferredPhone":
      return profile.applicationIdentity.preferredPhone ?? profile.phone;
    case "narrative.professionalStory":
      return profile.narrative.professionalStory;
    case "narrative.nextChapterSummary":
      return profile.narrative.nextChapterSummary;
    case "narrative.careerTransitionSummary":
      return profile.narrative.careerTransitionSummary;
    default:
      return savedPreferenceAndEligibilityValue(
        profile,
        searchPreferences,
        key,
      );
  }
}

function savedPreferenceAndEligibilityValue(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  key: string,
) {
  switch (key) {
    case "search_preferences.targetRoles":
      return searchPreferences.targetRoles;
    case "search_preferences.locations":
      return searchPreferences.locations;
    case "search_preferences.workModes":
      return searchPreferences.workModes;
    case "search_preferences.employmentTypes":
      return searchPreferences.employmentTypes;
    case "search_preferences.compensation":
      return searchPreferences.compensation.minimum === null &&
        searchPreferences.compensation.maximum === null &&
        searchPreferences.compensation.currency === null
        ? null
        : searchPreferences.compensation;
    case "search_preferences.salaryCurrency":
      return savedCurrencyForResumeImport(searchPreferences);
    case "work_eligibility.authorizedWorkCountries":
      return profile.workEligibility.authorizedWorkCountries;
    case "work_eligibility.requiresVisaSponsorship":
      return profile.workEligibility.requiresVisaSponsorship;
    case "work_eligibility.limitedWorkPermissions":
      return profile.workEligibility.limitedWorkPermissions;
    case "work_eligibility.noticePeriodDays":
      return profile.workEligibility.noticePeriodDays;
    case "work_eligibility.availableStartDate":
      return profile.workEligibility.availableStartDate;
    default:
      return undefined;
  }
}
