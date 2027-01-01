import { useMemo } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import type {
  CandidateProfile,
  JobSearchPreferences,
  ProfileSetupState,
} from "@nestor/contracts";
import {
  buildSearchPreferencesPayload,
  hasProfileDraftChanges,
  hasSearchPreferencesDraftChanges,
  type ProfileEditorValues,
  type SearchPreferencesEditorValues,
} from "../../profile/editing/profile-editor";
import { buildDraftAwareSetupReviewItems } from "../../profile/setup/profile-setup-screen-helpers";
import { buildProfileSetupPayload } from "./build-setup-profile-payload";

export function useSetupProfileDraft(
  profileForm: UseFormReturn<ProfileEditorValues>,
  currentProfileBaseline: CandidateProfile,
) {
  const [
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
  ] = useWatch({
    control: profileForm.control,
    name: [
      "identity",
      "summary",
      "narrative",
      "skillGroups",
      "profileSkills",
      "eligibility",
      "applicationIdentity",
      "records.experiences",
      "records.education",
      "records.certifications",
      "projects",
      "links",
      "languages",
      "proofBank",
    ],
  });
  const draftProfileResult = useMemo(
    () =>
      buildProfileSetupPayload(currentProfileBaseline, profileForm.getValues()),
    [
      applicationIdentityValues,
      certificationValues,
      currentProfileBaseline,
      educationValues,
      eligibilityValues,
      experienceValues,
      identityValues,
      languageValues,
      linkValues,
      narrativeValues,
      profileForm,
      profileSkillValues,
      proofBankValues,
      projectValues,
      skillGroupValues,
      summaryValues,
    ],
  );
  return draftProfileResult;
}

export function useSetupPreferencesDraft(
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>,
  currentSearchPreferencesBaseline: JobSearchPreferences,
) {
  const [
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
    salaryCurrency,
    compensationInterval,
    compensationBasis,
    compensationTaxBasis,
  ] = useWatch({
    control: preferencesForm.control,
    name: [
      "targetRoles",
      "jobFamilies",
      "seniorityLevels",
      "employmentTypes",
      "locations",
      "excludedLocations",
      "targetIndustries",
      "targetCompanyStages",
      "companyWhitelist",
      "companyBlacklist",
      "workModes",
      "tailoringMode",
      "minimumSalaryUsd",
      "targetSalaryUsd",
      "salaryCurrency",
      "compensationInterval",
      "compensationBasis",
      "compensationTaxBasis",
    ],
  });
  const draftPreferencesResult = useMemo(
    () =>
      buildSearchPreferencesPayload(
        currentSearchPreferencesBaseline,
        preferencesForm.getValues(),
      ),
    [
      companyBlacklist,
      companyWhitelist,
      compensationBasis,
      compensationInterval,
      compensationTaxBasis,
      currentSearchPreferencesBaseline,
      employmentTypes,
      excludedLocations,
      jobFamilies,
      locations,
      minimumSalaryUsd,
      preferencesForm,
      salaryCurrency,
      seniorityLevels,
      tailoringMode,
      targetCompanyStages,
      targetIndustries,
      targetRoles,
      targetSalaryUsd,
      workModes,
    ],
  );
  return draftPreferencesResult;
}

export function useSetupDraftReview(input: {
  profileForm: UseFormReturn<ProfileEditorValues>;
  preferencesForm: UseFormReturn<SearchPreferencesEditorValues>;
  currentProfileBaseline: CandidateProfile;
  currentSearchPreferencesBaseline: JobSearchPreferences;
  draftProfileResult: ReturnType<typeof useSetupProfileDraft>;
  draftPreferencesResult: ReturnType<typeof useSetupPreferencesDraft>;
  reviewItems: ProfileSetupState["reviewItems"];
}) {
  const {
    profileForm,
    preferencesForm,
    currentProfileBaseline,
    currentSearchPreferencesBaseline,
    draftProfileResult,
    draftPreferencesResult,
    reviewItems,
  } = input;
  const draftProfile = draftProfileResult.payload ?? currentProfileBaseline;
  const draftSearchPreferences =
    draftPreferencesResult.payload ?? currentSearchPreferencesBaseline;
  const hasUnsavedChanges =
    profileForm.formState.isDirty ||
    preferencesForm.formState.isDirty ||
    hasProfileDraftChanges(
      currentProfileBaseline,
      draftProfileResult.payload,
    ) ||
    hasSearchPreferencesDraftChanges(
      currentSearchPreferencesBaseline,
      draftPreferencesResult.payload,
    );
  const hasUserDraftChanges =
    profileForm.formState.isDirty || preferencesForm.formState.isDirty;
  const draftAwareReviewItems = useMemo(
    () =>
      buildDraftAwareSetupReviewItems({
        currentProfile: currentProfileBaseline,
        currentSearchPreferences: currentSearchPreferencesBaseline,
        draftProfile,
        draftSearchPreferences,
        reviewItems: reviewItems,
      }),
    [
      currentProfileBaseline,
      currentSearchPreferencesBaseline,
      draftProfile,
      draftSearchPreferences,
      reviewItems,
    ],
  );

  return {
    draftProfile,
    draftSearchPreferences,
    hasUnsavedChanges,
    hasUserDraftChanges,
    draftAwareReviewItems,
  };
}
