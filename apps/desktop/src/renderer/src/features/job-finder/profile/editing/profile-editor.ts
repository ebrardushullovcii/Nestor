import {
  normalizePublicLinkUrl,
  CandidateProfileSchema,
  followPrimaryContacts,
  type CandidateProfile,
  type JobSearchPreferences,
} from "@nestor/contracts";
import type { CandidateProfile } from "@nestor/contracts";
import {
  buildFullName,
  parseListInput,
  parseRequiredNonNegativeInteger,
  parseTokenListInput,
  selectToBoolean,
} from "../../shared/job-finder-utils";
import type { ProfileEditorValues } from "./fields/profile-editor-types";
import { mainSkillsInput } from "./fields/profile-editor-values";
import { validateProfileEditorFields } from "./fields/profile-editor-validation";
import {
  buildTimelineRecords,
  buildSupportingRecords,
} from "./drafts/profile-payload-records";
import { buildComparableValueFingerprint } from "./review/profile-editor-review-candidates";

export function buildProfilePayload(
  profile: CandidateProfile,
  values: ProfileEditorValues,
): { payload?: CandidateProfile; validationMessage?: string } {
  const validationMessage = validateProfileEditorFields(values);
  if (validationMessage) return { validationMessage };

  const parsedYearsExperience = parseRequiredNonNegativeInteger(
    values.identity.yearsExperience,
  );
  if (
    parsedYearsExperience === null &&
    values.identity.yearsExperience.trim() !== ""
  ) {
    return {
      validationMessage:
        "Years of experience must be a whole number greater than or equal to 0.",
    };
  }

  const parsedNoticePeriodDays = parseRequiredNonNegativeInteger(
    values.eligibility.noticePeriodDays,
  );
  if (
    values.eligibility.noticePeriodDays.trim() &&
    parsedNoticePeriodDays === null
  ) {
    return {
      validationMessage:
        "Notice period must be a whole number greater than or equal to 0.",
    };
  }

  const records = buildTimelineRecords(values);

  const payload: CandidateProfile = {
    ...profile,
    ...buildProfileIdentity(profile, values, parsedYearsExperience),
    ...buildProfileEligibility(profile, values, parsedNoticePeriodDays),
    ...buildProfileNarrative(profile, values),
    ...records,
    ...buildSupportingRecords(values),
  };

  const parsedPayload = CandidateProfileSchema.safeParse(payload);
  if (!parsedPayload.success) {
    return {
      validationMessage:
        parsedPayload.error.issues[0]?.message ?? "Profile data is invalid.",
    };
  }

  return { payload: followPrimaryContacts(profile, parsedPayload.data) };
}

function buildProfileIdentity(
  profile: CandidateProfile,
  values: ProfileEditorValues,
  parsedYearsExperience: number | null,
) {
  const draftFirstName = values.identity.firstName.trim();
  const draftMiddleName = values.identity.middleName.trim();
  const draftLastName = values.identity.lastName.trim();
  // A stored name may include spelling or parts absent from the split fields.
  const preservesStoredFullName =
    draftFirstName === (profile.firstName ?? "") &&
    draftMiddleName === (profile.middleName ?? "") &&
    draftLastName === (profile.lastName ?? "");

  return {
    firstName: draftFirstName || null,
    middleName: draftMiddleName || null,
    lastName: draftLastName || null,
    preferredDisplayName: values.identity.preferredDisplayName.trim() || null,
    fullName: preservesStoredFullName
      ? profile.fullName
      : buildFullName({
          firstName: values.identity.firstName,
          middleName: values.identity.middleName,
          lastName: values.identity.lastName,
        }) || null,
    headline: values.identity.headline.trim() || null,
    summary:
      values.summary.fullSummary !==
      (profile.professionalSummary.fullSummary ?? "")
        ? values.summary.fullSummary.trim() || null
        : values.identity.summary.trim() || null,
    ...buildProfileLocation(profile, values, parsedYearsExperience),
    ...buildProfileContacts(profile, values),
    baseResume: {
      ...profile.baseResume,
      textContent: values.identity.resumeText.trim() || null,
    },
  };
}

function buildProfileEligibility(
  profile: CandidateProfile,
  values: ProfileEditorValues,
  parsedNoticePeriodDays: number | null,
) {
  return {
    workEligibility: {
      ...(values.eligibility.limitedWorkPermissions.length > 0 ||
      profile.workEligibility.limitedWorkPermissions
        ? {
            limitedWorkPermissions:
              values.eligibility.limitedWorkPermissions.map((permission) => ({
                country: permission.country.trim(),
                conditions: permission.conditions.trim(),
                requiresFutureSponsorship: selectToBoolean(
                  permission.requiresFutureSponsorship,
                ),
              })),
          }
        : {}),
      authorizedWorkCountries: parseListInput(
        values.eligibility.authorizedWorkCountries,
      ),
      requiresVisaSponsorship: selectToBoolean(
        values.eligibility.requiresVisaSponsorship,
      ),
      willingToRelocate: selectToBoolean(values.eligibility.willingToRelocate),
      preferredRelocationRegions: parseListInput(
        values.eligibility.preferredRelocationRegions,
      ),
      willingToTravel: selectToBoolean(values.eligibility.willingToTravel),
      remoteEligible: selectToBoolean(values.eligibility.remoteEligible),
      noticePeriodDays: parsedNoticePeriodDays,
      availableStartDate: values.eligibility.availableStartDate.trim() || null,
      securityClearance: values.eligibility.securityClearance.trim() || null,
      workAuthorizationInOwnWords:
        values.eligibility.workAuthorizationInOwnWords.trim() || null,
    },
  };
}

function buildProfileNarrative(
  profile: CandidateProfile,
  values: ProfileEditorValues,
) {
  // Main skills stay independently authoritative: the editor must never
  // resurrect a skill the user deleted from this field just because it also
  // appears in a skill group. Downstream consumers that need the full skill
  // pool derive that union themselves from `skills` plus `skillGroups`.
  const mainSkills =
    values.profileSkills === mainSkillsInput(profile.skills)
      ? profile.skills
      : parseListInput(values.profileSkills).map((skill) =>
          skill.replace(/\.+$/u, ""),
        );

  return {
    applicationIdentity: {
      preferredEmail: values.applicationIdentity.preferredEmail.trim() || null,
      preferredPhone: values.applicationIdentity.preferredPhone.trim() || null,
      preferredLinkIds: parseListInput(
        values.applicationIdentity.preferredLinkIds,
      ),
    },
    professionalSummary: {
      shortValueProposition:
        values.summary.shortValueProposition.trim() || null,
      fullSummary: values.summary.fullSummary.trim() || null,
      careerThemes: parseListInput(values.summary.careerThemes),
      leadershipSummary: values.summary.leadershipSummary.trim() || null,
      domainFocusSummary: values.summary.domainFocusSummary.trim() || null,
      strengths: parseListInput(values.summary.strengths),
    },
    narrative: {
      professionalStory: values.narrative.professionalStory.trim() || null,
      nextChapterSummary: values.narrative.nextChapterSummary.trim() || null,
      careerTransitionSummary:
        values.narrative.careerTransitionSummary.trim() || null,
      differentiators: parseListInput(values.narrative.differentiators),
      motivationThemes: parseListInput(values.narrative.motivationThemes),
    },
    proofBank: values.proofBank
      .filter((entry) => entry.title.trim() && entry.claim.trim())
      .map((entry) => ({
        id: entry.id,
        title: entry.title.trim(),
        claim: entry.claim.trim(),
        heroMetric: entry.heroMetric.trim() || null,
        supportingContext: entry.supportingContext.trim() || null,
        experienceId: entry.experienceId.trim() || null,
        employerName: entry.employerName.trim() || null,
        roleTitle: entry.roleTitle.trim() || null,
        roleFamilies: parseTokenListInput(entry.roleFamilies),
        projectIds: parseListInput(entry.projectIds),
        linkIds: parseListInput(entry.linkIds),
      })),
    skillGroups: {
      coreSkills: parseListInput(values.skillGroups.coreSkills),
      tools: parseListInput(values.skillGroups.tools),
      languagesAndFrameworks: parseListInput(
        values.skillGroups.languagesAndFrameworks,
      ),
      softSkills: parseListInput(values.skillGroups.softSkills),
      highlightedSkills: parseListInput(values.skillGroups.highlightedSkills),
    },
    skills: mainSkills,
  };
}

export type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "./fields/profile-editor-types";

export { createProfileEditorValues } from "./fields/profile-editor-values";

export {
  createSearchPreferencesEditorValues,
  buildSearchPreferencesPayload,
} from "../preferences/profile-preferences-editor";

export {
  hasProfileDraftChanges,
  hasSearchPreferencesDraftChanges,
} from "./profile-editor";

export {
  getProfileEmailValidationMessage,
  getProfileLinkValidationMessage,
} from "./fields/profile-editor-validation";

export { formatProofBankExperienceOptions } from "../background/proof/proof-bank-experience-options";

export type { ProofBankExperienceOption } from "../background/proof/proof-bank-experience-options";

function buildProfileLocation(
  profile: CandidateProfile,
  values: ProfileEditorValues,
  parsedYearsExperience: number | null,
) {
  // The imported line may contain extra detail. Only changing its parts
  // rebuilds it, even when the last part was deliberately emptied.
  const locationUnchanged =
    values.identity.currentCity.trim() === (profile.currentCity ?? "").trim() &&
    values.identity.currentRegion.trim() ===
      (profile.currentRegion ?? "").trim() &&
    values.identity.currentCountry.trim() ===
      (profile.currentCountry ?? "").trim();
  const builtLocation = locationUnchanged
    ? values.identity.currentLocation.trim()
    : [
        values.identity.currentCity,
        values.identity.currentRegion,
        values.identity.currentCountry,
      ]
        .map((part) => part.trim())
        .filter(Boolean)
        .join(", ");

  return {
    currentLocation: builtLocation || null,
    currentCity: values.identity.currentCity.trim() || null,
    currentRegion: values.identity.currentRegion.trim() || null,
    currentCountry: values.identity.currentCountry.trim() || null,
    streetAddress: values.identity.streetAddress.trim() || null,
    postalCode: values.identity.postalCode.trim() || null,
    dateOfBirth: values.identity.dateOfBirth.trim() || null,
    citizenshipCountries: [
      ...new Set(parseTokenListInput(values.identity.citizenshipCountries)),
    ],
    timeZone: values.identity.timeZone.trim() || null,
    yearsExperience: parsedYearsExperience,
  };
}
function buildProfileContacts(
  profile: CandidateProfile,
  values: ProfileEditorValues,
) {
  return {
    email: values.identity.email.trim() || null,
    secondaryEmail: values.identity.secondaryEmail.trim() || null,
    phone: values.identity.phone.trim() || null,
    backupPhone: values.identity.backupPhone.trim() || null,
    portfolioUrl:
      values.identity.portfolioUrl === (profile.portfolioUrl ?? "")
        ? profile.portfolioUrl
        : normalizePublicLinkUrl(values.identity.portfolioUrl) || null,
    linkedinUrl: values.identity.linkedinUrl.trim() || null,
    githubUrl: values.identity.githubUrl.trim() || null,
    personalWebsiteUrl: values.identity.personalWebsiteUrl.trim() || null,
  };
}

// The saved profile and preferences are the same object until the workspace
// changes them, and fingerprinting about 900 job sources each time a tab
// mounted its fields cost a Profile tab switch about 0.1 s.
const savedValueFingerprints = new WeakMap<object, string>();

function savedValueFingerprint(value: object): string {
  let fingerprint = savedValueFingerprints.get(value);
  if (fingerprint === undefined) {
    fingerprint = buildComparableValueFingerprint(value);
    savedValueFingerprints.set(value, fingerprint);
  }
  return fingerprint;
}

function hasProfileDraftChanges(
  profile: CandidateProfile,
  draftProfile: CandidateProfile | undefined,
): boolean {
  // An untouched form saves the profile it was given.
  if (!draftProfile || draftProfile === profile) {
    return false;
  }

  return (
    savedValueFingerprint(profile) !==
    buildComparableValueFingerprint(draftProfile)
  );
}

function hasSearchPreferencesDraftChanges(
  searchPreferences: JobSearchPreferences,
  draftSearchPreferences: JobSearchPreferences | undefined,
): boolean {
  if (!draftSearchPreferences || draftSearchPreferences === searchPreferences) {
    return false;
  }

  return (
    savedValueFingerprint(searchPreferences) !==
    buildComparableValueFingerprint(draftSearchPreferences)
  );
}
