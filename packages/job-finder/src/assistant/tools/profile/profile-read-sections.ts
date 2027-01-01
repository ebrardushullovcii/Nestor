import { buildProfileSetupReviewItems } from "../../../profile/setup-review/profile-setup-review-items";

import { isFinishedResumeImportRunStatus } from "../../../profile/settings/profile-workspace-state";

import { type AssistantPersonalState } from "../../session-state/store-reads";

import {
  evaluateProfileSetupReadiness,
  formatProofBankForModel,
  getProfileSetupReadinessBlockers,
  isProfileSetupFinishBlockingReviewItem,
  type CandidateProfile,
  type JobSearchPreferences,
} from "@nestor/contracts";

export function basics(profile: CandidateProfile) {
  return {
    fullName: profile.fullName,
    firstName: profile.firstName,
    lastName: profile.lastName,
    headline: profile.headline,
    summary: profile.professionalSummary.fullSummary ?? profile.summary,
    shortValueProposition: profile.professionalSummary.shortValueProposition,
    email: profile.email,
    phone: profile.phone,
    backupPhone: profile.backupPhone,
    currentLocation: profile.currentLocation,
    streetAddress: profile.streetAddress,
    postalCode: profile.postalCode,
    dateOfBirth: profile.dateOfBirth,
    citizenshipCountries: profile.citizenshipCountries,
    timeZone: profile.timeZone,
    yearsExperience: profile.yearsExperience,
    linkedinUrl: profile.linkedinUrl,
    githubUrl: profile.githubUrl,
    portfolioUrl: profile.portfolioUrl,
    personalWebsiteUrl: profile.personalWebsiteUrl,
    skills: profile.skills,
    skillGroups: profile.skillGroups,
    targetRoles: profile.targetRoles,
    locations: profile.locations,
    workEligibility: profile.workEligibility,
  };
}

export function experience(profile: CandidateProfile) {
  return {
    experiences: profile.experiences.map((entry) => ({
      id: entry.id,
      isDraft: entry.isDraft,
      title: entry.title,
      companyName: entry.companyName,
      location: entry.location,
      startDate: entry.startDate,
      endDate: entry.endDate,
      isCurrent: entry.isCurrent,
      summary: entry.summary,
      achievements: entry.achievements,
      skills: entry.skills,
    })),
    education: profile.education,
    certifications: profile.certifications,
  };
}

export function background(profile: CandidateProfile) {
  return {
    projects: profile.projects,
    links: profile.links,
    spokenLanguages: profile.spokenLanguages,
    proofBank: formatProofBankForModel(profile),
    narrative: profile.narrative,
    applicationIdentity: profile.applicationIdentity,
  };
}

export function preferences(searchPreferences: JobSearchPreferences) {
  return {
    targetRoles: searchPreferences.targetRoles,
    jobFamilies: searchPreferences.jobFamilies,
    locations: searchPreferences.locations,
    excludedLocations: searchPreferences.excludedLocations,
    workModes: searchPreferences.workModes,
    seniorityLevels: searchPreferences.seniorityLevels,
    employmentTypes: searchPreferences.employmentTypes,
    targetIndustries: searchPreferences.targetIndustries,
    targetCompanyStages: searchPreferences.targetCompanyStages,
    companyBlacklist: searchPreferences.companyBlacklist,
    companyWhitelist: searchPreferences.companyWhitelist,
    salaryCurrency: searchPreferences.salaryCurrency,
    compensation: searchPreferences.compensation,
    tailoringMode: searchPreferences.tailoringMode,
  };
}

export function setupReadiness(snapshot: AssistantPersonalState) {
  const completed = snapshot.profileSetupState.status === "completed";
  const readiness = evaluateProfileSetupReadiness(
    snapshot.profile,
    snapshot.searchPreferences,
    snapshot.enabledSiteCount,
  );
  readiness.hasDiscoverySource = snapshot.enabledSiteCount > 0;
  const hasWorkAuthorizationLocation =
    snapshot.profile.workEligibility.authorizedWorkCountries.some(
      (country) => country.trim().length > 0,
    ) ||
    Boolean(
      snapshot.profile.workEligibility.limitedWorkPermissions?.some(
        (permission) =>
          permission.country.trim().length > 0 &&
          permission.conditions.trim().length > 0,
      ),
    ) ||
    Boolean(
      snapshot.profile.workEligibility.workAuthorizationInOwnWords?.trim()
        .length,
    );
  const missingEligibilityFacts = [
    ...(!hasWorkAuthorizationLocation
      ? [
          {
            field: "authorizedWorkCountries",
            label:
              "countries or regions where you are legally authorized to work",
          },
        ]
      : []),
    ...(snapshot.profile.workEligibility.requiresVisaSponsorship === null
      ? [
          {
            field: "requiresVisaSponsorship",
            label: "whether employer visa sponsorship is needed",
          },
        ]
      : []),
  ];
  if (completed) {
    return {
      status: snapshot.profileSetupState.status,
      completed: true,
      completedAt: snapshot.profileSetupState.completedAt,
      canFinish: true,
      blockers: [] as ReturnType<typeof getProfileSetupReadinessBlockers>,
      missingWorkEligibilityAnswers: [] as typeof missingEligibilityFacts,
      optionalMissingFacts: missingEligibilityFacts,
      requiredReviewItems: [] as {
        id: string;
        label: string;
        reason: string;
        step: string;
      }[],
      requiredReviewItemCount: 0,
      note:
        missingEligibilityFacts.length > 0
          ? "Guided setup is already completed; nothing is left or required to finish setup. Any items in optionalMissingFacts (as well as relocation, notice period, availability, remote eligibility and work-mode preferences) are optional Profile details you can fill in later for applications, not unfinished guided-setup steps. Search and application readiness are separate."
          : "Guided setup is already completed; nothing is left or required to finish setup. Relocation, notice period, availability, remote eligibility and work-mode preferences are optional. Search and application readiness are separate.",
    };
  }
  const blockers = getProfileSetupReadinessBlockers(readiness);
  // Built as the Profile screen builds them, from the latest import's open
  // candidates: without them a pending item on an empty field was dropped
  // and Finish looked possible.
  const requiredReviewItems = buildProfileSetupReviewItems({
    currentState: snapshot.profileSetupState,
    profile: snapshot.profile,
    searchPreferences: snapshot.searchPreferences,
    candidates: snapshot.latestResumeImportReviewCandidates,
    documentBundle: snapshot.latestResumeImportBundle,
    now: snapshot.generatedAt,
    currentRunId: isFinishedResumeImportRunStatus(
      snapshot.latestResumeImportRun?.status,
    )
      ? (snapshot.latestResumeImportRun?.id ?? null)
      : null,
  })
    .filter(isProfileSetupFinishBlockingReviewItem)
    .map((item) => ({
      id: item.id,
      label: item.label,
      reason: item.reason,
      step: item.step,
    }));
  return {
    status: snapshot.profileSetupState.status,
    completed: false,
    completedAt: null,
    canFinish: blockers.length === 0 && requiredReviewItems.length === 0,
    blockers,
    missingWorkEligibilityAnswers: missingEligibilityFacts,
    optionalMissingFacts: [] as typeof missingEligibilityFacts,
    requiredReviewItems: requiredReviewItems.slice(0, 40),
    requiredReviewItemCount: requiredReviewItems.length,
    note: "Guided setup is not finished yet. Only these canonical blockers and critical review items prevent finishing guided setup. The only eligibility answers that can block Finish are the missing authorization and sponsorship answers listed here. Relocation, notice period, availability, remote eligibility and work-mode preferences are optional. Search and application readiness are separate.",
  };
}
