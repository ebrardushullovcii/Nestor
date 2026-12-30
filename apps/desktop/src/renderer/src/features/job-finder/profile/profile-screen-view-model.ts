import type { JobSiteCounts, ProfileSetupReadiness } from "@nestor/contracts";
import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "./editing/profile-editor";
import {
  combineSectionProgress,
  countFilledFields,
  countFilledRecordFields,
  withRequiredProgress,
  type ProfileSection,
  type SectionProgress,
} from "./profile-screen-progress";

interface BuildProfileScreenViewModelInput {
  applicationIdentityValues:
    | ProfileEditorValues["applicationIdentity"]
    | undefined;
  certificationValues:
    | ProfileEditorValues["records"]["certifications"]
    | undefined;
  companyBlacklist: SearchPreferencesEditorValues["companyBlacklist"];
  companyWhitelist: SearchPreferencesEditorValues["companyWhitelist"];
  educationValues: ProfileEditorValues["records"]["education"] | undefined;
  siteCounts: Pick<JobSiteCounts, "all" | "enabled"> | null;
  eligibilityValues: ProfileEditorValues["eligibility"] | undefined;
  employmentTypes: SearchPreferencesEditorValues["employmentTypes"];
  excludedLocations: SearchPreferencesEditorValues["excludedLocations"];
  experienceValues: ProfileEditorValues["records"]["experiences"] | undefined;
  identityValues: ProfileEditorValues["identity"] | undefined;
  jobFamilies: SearchPreferencesEditorValues["jobFamilies"];
  languageValues: ProfileEditorValues["languages"] | undefined;
  linkValues: ProfileEditorValues["links"] | undefined;
  locations: SearchPreferencesEditorValues["locations"];
  minimumSalaryUsd: SearchPreferencesEditorValues["minimumSalaryUsd"];
  narrativeValues: ProfileEditorValues["narrative"] | undefined;
  readiness: Pick<ProfileSetupReadiness, "hasCoreIdentity" | "hasContactPath">;
  profileSkillValues: ProfileEditorValues["profileSkills"] | undefined;
  proofBankValues: ProfileEditorValues["proofBank"] | undefined;
  projectValues: ProfileEditorValues["projects"] | undefined;
  seniorityLevels: SearchPreferencesEditorValues["seniorityLevels"];
  skillGroupValues: ProfileEditorValues["skillGroups"] | undefined;
  summaryValues: ProfileEditorValues["summary"] | undefined;
  tailoringMode: SearchPreferencesEditorValues["tailoringMode"];
  targetCompanyStages: SearchPreferencesEditorValues["targetCompanyStages"];
  targetIndustries: SearchPreferencesEditorValues["targetIndustries"];
  targetRoles: SearchPreferencesEditorValues["targetRoles"];
  targetSalaryUsd: SearchPreferencesEditorValues["targetSalaryUsd"];
  workModes: SearchPreferencesEditorValues["workModes"];
}

function buildJobSourceProgress(
  counts: Pick<JobSiteCounts, "all" | "enabled"> | null,
): SectionProgress {
  // An unread site list says nothing about whether a site is missing.
  if (!counts) return { filled: 0, total: 0, percent: 0 };
  const total = counts.all,
    filled = counts.enabled;

  return {
    filled,
    percent: total === 0 ? 0 : Math.round((filled / total) * 100),
    total,
    // One enabled, valid public source is the only requirement.
    required: { filled: filled > 0 ? 1 : 0, total: 1 },
  };
}

export function buildProfileScreenViewModel(
  input: BuildProfileScreenViewModelInput,
): {
  sections: Array<{
    id: ProfileSection;
    label: string;
    description: string;
    progress: SectionProgress;
    needsConfirmationCount?: number;
  }>;
} {
  const sectionProgress = buildProfileSectionProgress(input);

  return {
    sections: [
      {
        id: "basics",
        label: "Basics",
        description:
          "Review your contact info, summary, and skills in one place.",
        progress: sectionProgress.basics,
      },
      {
        id: "experience",
        // F83: setup calls this step "Work history", the tab called it
        // "Experience", and the card inside the tab is titled "Work history".
        // One name for one thing.
        label: "Work history",
        description:
          "Keep each role separate so resumes and forms stay accurate.",
        progress: sectionProgress.experience,
      },
      {
        id: "background",
        label: "Background",
        description:
          "Manage education, certifications, projects, links, and languages.",
        progress: sectionProgress.background,
      },
      {
        id: "preferences",
        label: "Preferences",
        description:
          "Set eligibility and preferences for future searches and applications.",
        progress: sectionProgress.preferences,
      },
      {
        id: "sources",
        label: "Job sites",
        description:
          "Manage the public careers pages and boards Job Finder can search.",
        progress: sectionProgress.sources,
      },
      {
        id: "files",
        label: "Files",
        description:
          "Extra files Job Finder may attach when an application asks for them.",
        progress: sectionProgress.files,
      },
      {
        id: "answers",
        label: "Answers",
        description:
          "Facts and saved answers Job Finder reuses on every application form.",
        progress: sectionProgress.answers,
      },
    ],
  };
}

function buildProfileSectionProgress(
  input: BuildProfileScreenViewModelInput,
): Record<ProfileSection, SectionProgress> {
  const basics = buildBasicsProgress(input);
  const experienceRecords = input.experienceValues ?? [];

  const experience = countFilledRecordFields(experienceRecords, [
    "id",
    "isCurrent",
  ]);

  const background = buildBackgroundProgress(input);
  const preferences = buildPreferencesProgress(input);
  const sources = buildJobSourceProgress(input.siteCounts);

  // Files are never required and never counted: a portfolio is not progress.
  const files = { filled: 0, percent: 0, total: 0 };
  // Saved answers grow from applications; none are required up front.
  const answers = { filled: 0, percent: 0, total: 0 };

  return {
    basics,
    experience,
    background,
    preferences,
    sources,
    files,
    answers,
  };
}

function buildBasicsProgress(input: BuildProfileScreenViewModelInput) {
  // Use the same name and contact requirements as Finish. A stored name
  // does not have to be split, and history and targeting are optional.
  const basicsRequired = [
    input.readiness.hasCoreIdentity ? "name" : "",
    input.readiness.hasContactPath ? "contact" : "",
  ];
  const basicsOverall = countFilledFields([
    ...countedIdentityFields(input.identityValues),
    input.summaryValues?.shortValueProposition,
    input.summaryValues?.fullSummary,
    input.narrativeValues?.professionalStory,
    input.narrativeValues?.nextChapterSummary,
    input.narrativeValues?.careerTransitionSummary,
    input.narrativeValues?.differentiators,
    input.summaryValues?.strengths,
    input.summaryValues?.leadershipSummary,
    input.summaryValues?.domainFocusSummary,
    input.profileSkillValues,
    input.skillGroupValues?.highlightedSkills,
    input.skillGroupValues?.coreSkills,
    input.skillGroupValues?.tools,
    input.skillGroupValues?.languagesAndFrameworks,
    input.skillGroupValues?.softSkills,
  ]);
  return withRequiredProgress(basicsOverall, basicsRequired);
}
function countedIdentityFields(
  identityValues: BuildProfileScreenViewModelInput["identityValues"],
) {
  return [
    identityValues?.firstName,
    identityValues?.lastName,
    identityValues?.preferredDisplayName,
    identityValues?.headline,
    identityValues?.yearsExperience,
    identityValues?.email,
    identityValues?.phone,
    identityValues?.currentCity,
    identityValues?.currentRegion,
    identityValues?.currentCountry,
    identityValues?.currentLocation,
    identityValues?.streetAddress,
    identityValues?.postalCode,
    identityValues?.dateOfBirth,
    identityValues?.citizenshipCountries,
    identityValues?.linkedinUrl,
    identityValues?.portfolioUrl,
    identityValues?.githubUrl,
  ];
}
function buildBackgroundProgress(input: BuildProfileScreenViewModelInput) {
  return combineSectionProgress(
    countFilledRecordFields(input.educationValues ?? [], ["id"]),
    countFilledRecordFields(input.certificationValues ?? [], ["id"]),
    countFilledRecordFields(input.projectValues ?? [], ["id"]),
    countFilledRecordFields(input.linkValues ?? [], ["id"]),
    countFilledRecordFields(input.languageValues ?? [], [
      "id",
      "interviewPreference",
    ]),
    countFilledRecordFields(input.proofBankValues ?? [], ["id"]),
  );
}
function buildPreferencesProgress(input: BuildProfileScreenViewModelInput) {
  return combineSectionProgress(
    countFilledFields([
      ...countedEligibilityFields(input),
      input.targetRoles,
      input.jobFamilies,
      input.seniorityLevels,
      input.employmentTypes,
      input.locations,
      input.excludedLocations,
      input.targetIndustries,
      input.targetCompanyStages,
      input.companyWhitelist,
      input.companyBlacklist,
      input.workModes,
      input.tailoringMode,
      input.minimumSalaryUsd,
      input.targetSalaryUsd,
    ]),
  );
}
function countedEligibilityFields(input: BuildProfileScreenViewModelInput) {
  return [
    input.eligibilityValues?.authorizedWorkCountries,
    input.eligibilityValues?.requiresVisaSponsorship,
    input.eligibilityValues?.remoteEligible,
    input.eligibilityValues?.securityClearance,
    input.eligibilityValues?.workAuthorizationInOwnWords,
    input.eligibilityValues?.willingToRelocate,
    input.eligibilityValues?.willingToTravel,
    input.eligibilityValues?.preferredRelocationRegions,
    input.eligibilityValues?.noticePeriodDays,
    input.eligibilityValues?.availableStartDate,
    input.applicationIdentityValues?.preferredEmail,
    input.applicationIdentityValues?.preferredPhone,
    input.applicationIdentityValues?.preferredLinkIds,
  ];
}
