import {
  hasMeaningfulText,
  hasPlaceholderAwareIdentityValue,
  type TargetDomain,
  type TargetKey,
} from "./profile-setup-review-target-values";
import {
  type CandidateProfile,
  hasProfileSetupPlaceholderValue,
  type JobSearchPreferences,
} from "@nestor/contracts";
import type { DerivedReviewDraft } from "./profile-setup-review-mapping";

function hasMeaningfulStringList(
  values: readonly string[] | null | undefined,
): boolean {
  return values?.some((value) => hasMeaningfulText(value)) ?? false;
}

/**
 * True when the person has said where they are, in whichever place the app
 * offered them.
 *
 * Guided setup writes one compact line; Profile Basics writes city, region and
 * country. Reading only the compact line left a person who filled in
 * "Budapest" and "Hungary" on Basics staring at "Add your current location"
 * with no way to clear it.
 */
function hasStatedCurrentLocation(profile: CandidateProfile): boolean {
  return (
    hasPlaceholderAwareIdentityValue(
      profile.currentLocation,
      "currentLocation",
    ) ||
    hasMeaningfulText(profile.currentCity) ||
    hasMeaningfulText(profile.currentRegion) ||
    hasMeaningfulText(profile.currentCountry)
  );
}

/**
 * True when the stored full name is a real fact rather than missing or a
 * stale first-run placeholder. Split name fields only count as covered when
 * this real assembled identity exists.
 */
function hasPlaceholderAwareFullNameValue(profile: CandidateProfile): boolean {
  return Boolean(
    hasMeaningfulText(profile.fullName) &&
    !hasProfileSetupPlaceholderValue("fullName", profile.fullName),
  );
}

/**
 * A split name field needs its own critical review item when no real assembled
 * full name already carries identity and this field is either missing or only
 * feeds the stale first-run placeholder name.
 */
function needsSplitIdentityNameDraft(
  profile: CandidateProfile,
  partValue: string | null,
): boolean {
  if (hasPlaceholderAwareFullNameValue(profile)) {
    return false;
  }

  return (
    !hasMeaningfulText(partValue) ||
    hasProfileSetupPlaceholderValue("fullName", profile.fullName)
  );
}

function hasDraftForTarget(
  candidateDrafts: readonly DerivedReviewDraft[],
  domain: TargetDomain,
  key?: TargetKey,
): boolean {
  return candidateDrafts.some(
    (draft) =>
      draft.target.domain === domain &&
      (key === undefined || draft.target.key === key),
  );
}

export function buildMissingFieldDrafts(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidateDrafts: readonly DerivedReviewDraft[],
): DerivedReviewDraft[] {
  const drafts: DerivedReviewDraft[] = [];
  addMissingIdentityDrafts(profile, candidateDrafts, drafts);

  if (
    !profile.experiences.some(
      (experience) =>
        hasMeaningfulText(experience.companyName) ||
        hasMeaningfulText(experience.title),
    ) &&
    !hasDraftForTarget(candidateDrafts, "experience", "record")
  ) {
    drafts.push({
      step: "background",
      target: { domain: "experience", key: "record", recordId: null },
      label: "Work history",
      reason:
        "Add work history if you have it so resumes and fit scoring can use your background. You can finish setup without a previous role.",
      severity: "recommended",
      proposedValue: null,
      sourceSnippet: null,
    });
  }

  const hasEligibility =
    hasMeaningfulStringList(profile.workEligibility.authorizedWorkCountries) ||
    profile.workEligibility.requiresVisaSponsorship !== null ||
    profile.workEligibility.willingToRelocate !== null ||
    profile.workEligibility.willingToTravel !== null ||
    profile.workEligibility.remoteEligible !== null ||
    profile.workEligibility.noticePeriodDays !== null ||
    hasMeaningfulText(profile.workEligibility.availableStartDate) ||
    hasMeaningfulStringList(searchPreferences.locations) ||
    hasMeaningfulStringList(searchPreferences.workModes);

  if (
    !hasEligibility &&
    !(
      hasDraftForTarget(candidateDrafts, "work_eligibility") ||
      hasDraftForTarget(candidateDrafts, "search_preferences", "locations") ||
      hasDraftForTarget(candidateDrafts, "search_preferences", "workModes")
    )
  ) {
    drafts.push({
      step: "targeting",
      target: {
        domain: "work_eligibility",
        key: "authorizedWorkCountries",
        recordId: null,
      },
      label: "Work eligibility",
      reason:
        "Capture work eligibility or location preferences so discovery and application defaults reflect real constraints.",
      severity: "recommended",
      proposedValue: null,
      sourceSnippet: null,
    });
  }

  if (
    (searchPreferences.compensation.minimum !== null ||
      searchPreferences.compensation.maximum !== null) &&
    !searchPreferences.compensation.currency &&
    searchPreferences.compensation.currencyStatus === "needs_clarification" &&
    !hasDraftForTarget(candidateDrafts, "search_preferences", "salaryCurrency")
  ) {
    drafts.push({
      step: "targeting",
      target: {
        domain: "search_preferences",
        key: "salaryCurrency",
        recordId: null,
      },
      label: "Salary currency",
      reason:
        "Your desired pay does not have a confirmed currency yet (for example, an ambiguous symbol such as $ or an older salary entry). Confirm the three-letter currency code (for example USD, CAD, or AUD) so compensation matching uses the right currency.",
      severity: "recommended",
      proposedValue: null,
      sourceSnippet: null,
    });
  }

  return drafts;
}

function addMissingIdentityDrafts(
  profile: CandidateProfile,
  candidateDrafts: readonly DerivedReviewDraft[],
  drafts: DerivedReviewDraft[],
): void {
  // Canonical readiness requires a real full name assembled from the split
  // name fields, so missing first or last names are critical field-targeted
  // gaps. Separate first and last names let Job Finder prepare profile and
  // application fields; a preferred display name only controls how the app
  // may address or show the person.
  if (
    !hasDraftForTarget(candidateDrafts, "identity", "fullName") &&
    !hasDraftForTarget(candidateDrafts, "identity", "firstName") &&
    needsSplitIdentityNameDraft(profile, profile.firstName)
  ) {
    drafts.push({
      step: "essentials",
      target: { domain: "identity", key: "firstName", recordId: null },
      label: "First name",
      reason:
        "Add your first name so profile and application fields can be prepared correctly; your preferred display name remains how Job Finder addresses you.",
      severity: "critical",
      proposedValue: null,
      sourceSnippet: null,
    });
  }

  if (
    !hasDraftForTarget(candidateDrafts, "identity", "fullName") &&
    !hasDraftForTarget(candidateDrafts, "identity", "lastName") &&
    needsSplitIdentityNameDraft(profile, profile.lastName)
  ) {
    drafts.push({
      step: "essentials",
      target: { domain: "identity", key: "lastName", recordId: null },
      label: "Last name",
      reason:
        "Add your last name so profile and application fields can be prepared correctly; your preferred display name remains how Job Finder addresses you.",
      severity: "critical",
      proposedValue: null,
      sourceSnippet: null,
    });
  }

  if (
    !hasPlaceholderAwareIdentityValue(profile.headline, "headline") &&
    !hasDraftForTarget(candidateDrafts, "identity", "headline")
  ) {
    drafts.push({
      step: "essentials",
      target: { domain: "identity", key: "headline", recordId: null },
      label: "Headline",
      reason:
        "Add a headline so discovery, resume exports, and profile reviews can describe your target focus clearly.",
      severity: "critical",
      proposedValue: null,
      sourceSnippet: null,
    });
  }

  if (
    !hasStatedCurrentLocation(profile) &&
    !hasDraftForTarget(candidateDrafts, "identity", "currentLocation")
  ) {
    drafts.push({
      step: "essentials",
      target: { domain: "identity", key: "currentLocation", recordId: null },
      label: "Location",
      reason:
        "Add your current location so searches and applications can respect where you can realistically work.",
      // Recommended, not blocking: a person who could not get the card to
      // clear was locked out of finishing setup over a field the search
      // plan's own locations already cover.
      severity: "recommended",
      proposedValue: null,
      sourceSnippet: null,
    });
  }

  if (
    (profile.yearsExperience === null || profile.yearsExperience <= 0) &&
    !hasDraftForTarget(candidateDrafts, "identity", "yearsExperience")
  ) {
    // Recommended, never blocking: zero is a true answer for a first job.
    drafts.push({
      step: "essentials",
      target: { domain: "identity", key: "yearsExperience", recordId: null },
      label: "Years of experience",
      reason:
        "Add your years of experience so search results and resumes match your level. Zero is fine if this is your first job.",
      severity: "recommended",
      proposedValue: null,
      sourceSnippet: null,
    });
  }

  if (
    !hasMeaningfulText(profile.email) &&
    !hasMeaningfulText(profile.phone) &&
    !hasDraftForTarget(candidateDrafts, "identity", "email") &&
    !hasDraftForTarget(candidateDrafts, "identity", "phone")
  ) {
    drafts.push({
      step: "essentials",
      target: { domain: "identity", key: "contactPath", recordId: null },
      label: "Contact details",
      reason:
        "Add at least one contact path before applications and recruiter follow-up flows can work reliably.",
      severity: "critical",
      proposedValue: null,
      sourceSnippet: null,
    });
  }
}
