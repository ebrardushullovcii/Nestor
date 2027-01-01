import { hasProfileSetupPlaceholderValue } from "@nestor/contracts";
import type {
  ResumeImportFieldCandidateSummary,
  CandidateProfile,
} from "@nestor/contracts";
import type { ProofBankEntryFormEntry } from "../../../shared/job-finder-types";
import {
  booleanToSelect,
  joinListInput,
  toCertificationFormEntries,
  toEducationFormEntries,
  toExperienceFormEntries,
  toLanguageFormEntries,
  toLinkFormEntries,
  toProjectFormEntries,
} from "../../../shared/job-finder-utils";
import { applyReviewCandidates } from "../review/profile-editor-review-candidates";
import type { ProfileEditorValues } from "./profile-editor-types";

function toProofBankFormEntries(
  profile: CandidateProfile,
): ProofBankEntryFormEntry[] {
  return profile.proofBank.map((entry) => ({
    id: entry.id,
    title: entry.title,
    claim: entry.claim,
    heroMetric: entry.heroMetric ?? "",
    supportingContext: entry.supportingContext ?? "",
    experienceId: entry.experienceId ?? "",
    employerName: entry.employerName ?? "",
    roleTitle: entry.roleTitle ?? "",
    roleFamilies: joinListInput(entry.roleFamilies),
    projectIds: joinListInput(entry.projectIds),
    linkIds: joinListInput(entry.linkIds),
  }));
}

export function mainSkillsInput(skills: readonly string[]): string {
  return joinListInput(skills.map((skill) => skill.replace(/\.+$/u, "")));
}

function createEditorIdentity(
  profile: CandidateProfile,
): ProfileEditorValues["identity"] {
  return {
    // One line, "Kosovo, Albania": a country name has no comma in it.
    backupPhone: profile.backupPhone ?? "",
    citizenshipCountries: profile.citizenshipCountries.join(", "),
    currentCity: profile.currentCity ?? "",
    currentCountry: profile.currentCountry ?? "",
    currentLocation: profile.currentLocation ?? "",
    currentRegion: profile.currentRegion ?? "",
    dateOfBirth: profile.dateOfBirth ?? "",
    email: profile.email ?? "",
    firstName: profile.firstName ?? "",
    ...(profile.fullName &&
    !hasProfileSetupPlaceholderValue("fullName", profile.fullName) &&
    !profile.firstName &&
    !profile.middleName &&
    !profile.lastName
      ? { storedFullName: profile.fullName }
      : {}),
    ...createEditorContactAndResume(profile),
  };
}

function createEditorEligibility(
  profile: CandidateProfile,
): ProfileEditorValues["eligibility"] {
  return {
    limitedWorkPermissions: (
      profile.workEligibility.limitedWorkPermissions ?? []
    ).map((permission) => ({
      ...permission,
      requiresFutureSponsorship: booleanToSelect(
        permission.requiresFutureSponsorship,
      ),
    })),
    authorizedWorkCountries: joinListInput(
      profile.workEligibility.authorizedWorkCountries,
    ),
    availableStartDate: profile.workEligibility.availableStartDate ?? "",
    noticePeriodDays:
      profile.workEligibility.noticePeriodDays?.toString() ?? "",
    preferredRelocationRegions: joinListInput(
      profile.workEligibility.preferredRelocationRegions,
    ),
    remoteEligible: booleanToSelect(profile.workEligibility.remoteEligible),
    requiresVisaSponsorship: booleanToSelect(
      profile.workEligibility.requiresVisaSponsorship,
    ),
    securityClearance: profile.workEligibility.securityClearance ?? "",
    willingToRelocate: booleanToSelect(
      profile.workEligibility.willingToRelocate,
    ),
    willingToTravel: booleanToSelect(profile.workEligibility.willingToTravel),
    workAuthorizationInOwnWords:
      profile.workEligibility.workAuthorizationInOwnWords ?? "",
  };
}

export function createProfileEditorValues(
  profile: CandidateProfile,
  reviewCandidates: readonly ResumeImportFieldCandidateSummary[] = [],
): ProfileEditorValues {
  const values: ProfileEditorValues = {
    identity: createEditorIdentity(profile),
    eligibility: createEditorEligibility(profile),
    applicationIdentity: {
      preferredEmail: profile.applicationIdentity.preferredEmail ?? "",
      preferredLinkIds: joinListInput(
        profile.applicationIdentity.preferredLinkIds,
      ),
      preferredPhone: profile.applicationIdentity.preferredPhone ?? "",
    },
    languages: toLanguageFormEntries(profile),
    links: toLinkFormEntries(profile),
    narrative: {
      careerTransitionSummary: profile.narrative.careerTransitionSummary ?? "",
      differentiators: joinListInput(profile.narrative.differentiators),
      motivationThemes: joinListInput(profile.narrative.motivationThemes),
      nextChapterSummary: profile.narrative.nextChapterSummary ?? "",
      professionalStory: profile.narrative.professionalStory ?? "",
    },
    profileSkills: mainSkillsInput(profile.skills),
    proofBank: toProofBankFormEntries(profile),
    projects: toProjectFormEntries(profile),
    records: {
      certifications: toCertificationFormEntries(profile),
      education: toEducationFormEntries(profile),
      experiences: toExperienceFormEntries(profile),
    },
    skillGroups: {
      coreSkills: joinListInput(profile.skillGroups.coreSkills),
      highlightedSkills: joinListInput(profile.skillGroups.highlightedSkills),
      languagesAndFrameworks: joinListInput(
        profile.skillGroups.languagesAndFrameworks,
      ),
      softSkills: joinListInput(profile.skillGroups.softSkills),
      tools: joinListInput(profile.skillGroups.tools),
    },
    summary: {
      careerThemes: joinListInput(profile.professionalSummary.careerThemes),
      domainFocusSummary: profile.professionalSummary.domainFocusSummary ?? "",
      fullSummary: profile.professionalSummary.fullSummary ?? "",
      leadershipSummary: profile.professionalSummary.leadershipSummary ?? "",
      shortValueProposition:
        profile.professionalSummary.shortValueProposition ?? "",
      strengths: joinListInput(profile.professionalSummary.strengths),
    },
  };

  return applyReviewCandidates(values, profile, reviewCandidates);
}

function createEditorContactAndResume(profile: CandidateProfile) {
  return {
    githubUrl: profile.githubUrl ?? "",
    headline: profile.headline ?? "",
    lastName: profile.lastName ?? "",
    linkedinUrl: profile.linkedinUrl ?? "",
    middleName: profile.middleName ?? "",
    personalWebsiteUrl: profile.personalWebsiteUrl ?? "",
    phone: profile.phone ?? "",
    portfolioUrl: profile.portfolioUrl ?? "",
    postalCode: profile.postalCode ?? "",
    preferredDisplayName: profile.preferredDisplayName ?? "",
    resumeText: profile.baseResume.textContent ?? "",
    secondaryEmail: profile.secondaryEmail ?? "",
    streetAddress: profile.streetAddress ?? "",
    summary: profile.summary ?? "",
    timeZone: profile.timeZone ?? "",
    yearsExperience: profile.yearsExperience?.toString() ?? "",
  };
}
