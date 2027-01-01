import { useSitePage } from "../../../job-sites/details/use-site-page";
import { useMemo } from "react";
import { evaluateProfileSetupReadiness } from "@nestor/contracts";
import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";
import { buildProfileScreenViewModel } from "../../profile-screen-view-model";
import type {
  ProfileFormDraft,
  PreferencesFormDraft,
} from "../drafts/use-profile-form-drafts";

export function useProfileFormProgress(
  profileDraft: ProfileFormDraft,
  preferencesDraft: PreferencesFormDraft,
  currentProfileBaseline: CandidateProfile,
  currentSearchPreferencesBaseline: JobSearchPreferences,
) {
  const {
    draftProfileResult,
    values: {
      identityValues,
      summaryValues,
      narrativeValues,
      skillGroupValues,
      profileSkillValues,
      eligibilityValues,
      applicationIdentityValues,
      experienceValues,
      educationValues,
      certificationValues,
      projectValues,
      linkValues,
      languageValues,
      proofBankValues,
    },
  } = profileDraft;
  const {
    draftSearchPreferencesResult,
    values: {
      targetRoles,
      jobFamilies,
      seniorityLevels,
      employmentTypes,
      locations,
      excludedLocations,
      targetIndustries,
      targetCompanyStages,
      companyWhitelist,
      companyBlacklist,
      workModes,
      tailoringMode,
      minimumSalaryUsd,
      targetSalaryUsd,
    },
  } = preferencesDraft;
  const sitePage = useSitePage({ limit: 1 });
  const siteCounts = sitePage.loaded ? sitePage.counts : null;
  const readiness = useMemo(
    () =>
      evaluateProfileSetupReadiness(
        draftProfileResult.payload ?? currentProfileBaseline,
        draftSearchPreferencesResult.payload ??
          currentSearchPreferencesBaseline,
        siteCounts?.enabled,
      ),
    [
      currentProfileBaseline,
      currentSearchPreferencesBaseline,
      draftProfileResult.payload,
      draftSearchPreferencesResult.payload,
      siteCounts?.enabled,
    ],
  );
  const { sections } = useMemo(
    () =>
      buildProfileScreenViewModel({
        readiness,
        applicationIdentityValues,
        certificationValues,
        companyBlacklist,
        companyWhitelist,
        siteCounts,
        educationValues,
        eligibilityValues,
        employmentTypes,
        excludedLocations,
        experienceValues,
        identityValues,
        jobFamilies,
        languageValues,
        linkValues,
        locations,
        minimumSalaryUsd,
        narrativeValues,
        profileSkillValues,
        proofBankValues,
        projectValues,
        seniorityLevels,
        skillGroupValues,
        summaryValues,
        tailoringMode,
        targetCompanyStages,
        targetIndustries,
        targetRoles,
        targetSalaryUsd,
        workModes,
      }),
    [
      applicationIdentityValues,
      certificationValues,
      companyBlacklist,
      companyWhitelist,
      readiness,
      siteCounts,
      educationValues,
      eligibilityValues,
      employmentTypes,
      excludedLocations,
      experienceValues,
      identityValues,
      jobFamilies,
      languageValues,
      linkValues,
      locations,
      minimumSalaryUsd,
      narrativeValues,
      profileSkillValues,
      proofBankValues,
      projectValues,
      seniorityLevels,
      skillGroupValues,
      summaryValues,
      tailoringMode,
      targetCompanyStages,
      targetIndustries,
      targetRoles,
      targetSalaryUsd,
      workModes,
    ],
  );

  return { sections, readiness };
}
