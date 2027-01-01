import { useMemo } from "react";
import { useForm, useWatch } from "react-hook-form";
import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";
import {
  buildSearchPreferencesPayload,
  createProfileEditorValues,
  createSearchPreferencesEditorValues,
  hasProfileDraftChanges,
  hasSearchPreferencesDraftChanges,
} from "../profile-editor";
import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "../profile-editor";
import { buildCanonicalAwareProfilePayload } from "./profile-form-payload";
import type {
  ProfileScreenFormInput,
  ProfileForm,
  PreferencesForm,
} from "../fields/profile-form-types";

export function useProfileEditorForms(input: ProfileScreenFormInput) {
  // Rebuilt only when the saved values change, not on every render.
  const profileDefaultValues = useMemo(
    () =>
      createProfileEditorValues(
        input.profile,
        input.latestResumeImportReviewCandidates,
      ),
    [input.profile, input.latestResumeImportReviewCandidates],
  );
  const preferencesDefaultValues = useMemo(
    () => createSearchPreferencesEditorValues(input.searchPreferences),
    [input.searchPreferences],
  );
  const profileForm = useForm<ProfileEditorValues>({
    defaultValues: profileDefaultValues,
  });
  const preferencesForm = useForm<SearchPreferencesEditorValues>({
    defaultValues: preferencesDefaultValues,
  });

  return { profileForm, preferencesForm };
}

export function useProfileFormDraft(
  profileForm: ProfileForm,
  currentProfileBaseline: CandidateProfile,
  latestResumeImportReviewCandidates: ProfileScreenFormInput["latestResumeImportReviewCandidates"],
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
    // Use the same payload as Save: untouched imported values stay canonical.
    // A normalized editor round trip can differ even when nothing needs saving.
    () =>
      buildCanonicalAwareProfilePayload({
        draftValues: profileForm.getValues(),
        dirtyFields: profileForm.formState.dirtyFields,
        latestResumeImportReviewCandidates: latestResumeImportReviewCandidates,
        profile: currentProfileBaseline,
      }),
    [
      applicationIdentityValues,
      certificationValues,
      currentProfileBaseline,
      educationValues,
      eligibilityValues,
      experienceValues,
      identityValues,
      latestResumeImportReviewCandidates,
      languageValues,
      linkValues,
      narrativeValues,
      profileForm,
      profileForm.formState.dirtyFields,
      profileSkillValues,
      proofBankValues,
      projectValues,
      skillGroupValues,
      summaryValues,
    ],
  );

  return {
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
  };
}

export type ProfileFormDraft = ReturnType<typeof useProfileFormDraft>;

export function usePreferencesFormDraft(
  preferencesForm: PreferencesForm,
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
    shiftPreference,
    minimumWeeklyHours,
    maximumWeeklyHours,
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
      "shiftPreference",
      "minimumWeeklyHours",
      "maximumWeeklyHours",
      "compensationBasis",
      "compensationTaxBasis",
    ],
  });
  // An untouched form saves the preferences it was given; building and
  // validating the payload from ~900 job sources cost every Profile visit
  // about 45 ms for nothing.
  const preferencesFormDirty = preferencesForm.formState.isDirty;
  const draftSearchPreferencesResult = useMemo(
    () =>
      preferencesFormDirty
        ? buildSearchPreferencesPayload(
            currentSearchPreferencesBaseline,
            preferencesForm.getValues(),
          )
        : { payload: currentSearchPreferencesBaseline },
    [
      preferencesFormDirty,
      companyBlacklist,
      companyWhitelist,
      compensationInterval,
      compensationBasis,
      compensationTaxBasis,
      shiftPreference,
      minimumWeeklyHours,
      maximumWeeklyHours,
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

  return {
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
  };
}

export type PreferencesFormDraft = ReturnType<typeof usePreferencesFormDraft>;

export function useProfileDraftChanges(
  profile: {
    form: ProfileForm;
    baseline: CandidateProfile;
    payload: CandidateProfile | undefined;
  },
  preferences: {
    form: PreferencesForm;
    baseline: JobSearchPreferences;
    payload: JobSearchPreferences | undefined;
  },
) {
  // Each check fingerprints a whole profile or every job source; they change
  // only when the draft or its baseline does, so they are not redone per render.
  const profileDraftDiffers = useMemo(
    () => hasProfileDraftChanges(profile.baseline, profile.payload),
    [profile.baseline, profile.payload],
  );
  const preferencesDraftDiffers = useMemo(
    () =>
      hasSearchPreferencesDraftChanges(
        preferences.baseline,
        preferences.payload,
      ),
    [preferences.baseline, preferences.payload],
  );
  const hasUnsavedChanges =
    profile.form.formState.isDirty ||
    preferences.form.formState.isDirty ||
    profileDraftDiffers ||
    preferencesDraftDiffers;
  const hasUserDraftChanges =
    profile.form.formState.isDirty || preferences.form.formState.isDirty;

  return {
    profileDraftDiffers,
    preferencesDraftDiffers,
    hasUnsavedChanges,
    hasUserDraftChanges,
  };
}
