import type { ProfileScreenFormInput } from "./editing/fields/profile-form-types";
import {
  useProfileFormNotices,
  useClearProfileValidation,
} from "./editing/fields/use-profile-form-notices";
import {
  useCanonicalFormBaselines,
  discardProfileDraft,
} from "./editing/drafts/use-profile-form-baselines";
import {
  useProfileEditorForms,
  useProfileFormDraft,
  usePreferencesFormDraft,
  useProfileDraftChanges,
} from "./editing/drafts/use-profile-form-drafts";
import { useProfileDraftSignal } from "./editing/drafts/use-profile-draft-signal";
import {
  useProfileFieldArrays,
  wrapProfileArrays,
} from "./editing/fields/use-profile-field-arrays";
import { useProfileFormProgress } from "./editing/fields/use-profile-form-progress";
import { useCanonicalProfileSync } from "./editing/drafts/use-canonical-profile-sync";
import { useCanonicalPreferencesSync } from "./editing/drafts/use-canonical-preferences-sync";

export function useProfileScreenForms(input: ProfileScreenFormInput) {
  const notices = useProfileFormNotices();
  const baseline = useCanonicalFormBaselines(input);
  const { latestProfileRef, latestSearchPreferencesRef, expectOwnSave } =
    baseline;
  const currentProfileBaseline = latestProfileRef.current;
  const currentSearchPreferencesBaseline = latestSearchPreferencesRef.current;
  const { profileForm, preferencesForm } = useProfileEditorForms(input);
  const {
    validationMessage,
    setValidationMessage,
    backgroundMergeNotice,
    backgroundConflictSurfaces,
  } = notices;
  useClearProfileValidation(
    profileForm,
    preferencesForm,
    validationMessage,
    setValidationMessage,
  );
  const signal = useProfileDraftSignal(
    profileForm,
    preferencesForm,
    input.onDraftEdited,
  );
  const arrays = useProfileFieldArrays(profileForm);
  const profileDraft = useProfileFormDraft(
    profileForm,
    currentProfileBaseline,
    input.latestResumeImportReviewCandidates,
  );
  const preferencesDraft = usePreferencesFormDraft(
    preferencesForm,
    currentSearchPreferencesBaseline,
  );
  const { draftProfileResult } = profileDraft;
  const { draftSearchPreferencesResult } = preferencesDraft;
  useCanonicalProfileSync({
    input,
    baseline,
    notices,
    profileForm,
    languageArray: arrays.languageArray,
    runWithoutDraftEditSignal: signal.runWithoutDraftEditSignal,
  });
  useCanonicalPreferencesSync({
    input,
    baseline,
    notices,
    preferencesForm,
    runWithoutDraftEditSignal: signal.runWithoutDraftEditSignal,
  });
  const {
    profileDraftDiffers,
    preferencesDraftDiffers,
    hasUnsavedChanges,
    hasUserDraftChanges,
  } = useProfileDraftChanges(
    {
      form: profileForm,
      baseline: currentProfileBaseline,
      payload: draftProfileResult.payload,
    },
    {
      form: preferencesForm,
      baseline: currentSearchPreferencesBaseline,
      payload: draftSearchPreferencesResult.payload,
    },
  );
  const { backgroundArrays, experienceArray } = wrapProfileArrays(
    arrays,
    signal.wrapUserFieldArray,
  );
  const { sections, readiness } = useProfileFormProgress(
    profileDraft,
    preferencesDraft,
    currentProfileBaseline,
    currentSearchPreferencesBaseline,
  );
  const discardEditsAndReloadCanonical = () =>
    discardProfileDraft(input, { profileForm, preferencesForm }, baseline, {
      ...notices,
      runWithoutDraftEditSignal: signal.runWithoutDraftEditSignal,
    });

  const hasBackgroundConflict =
    backgroundConflictSurfaces.preferences ||
    backgroundConflictSurfaces.profile;

  return {
    expectOwnSave,
    editBaseline: {
      profile: currentProfileBaseline,
      goals: currentSearchPreferencesBaseline,
    },
    backgroundArrays,
    backgroundMergeNotice,
    discardEditsAndReloadCanonical,
    draftProfileResult,
    draftDiffers: profileDraftDiffers || preferencesDraftDiffers,
    draftSearchPreferencesResult,
    experienceArray,
    hasBackgroundConflict,
    hasUnsavedChanges,
    hasUserDraftChanges,
    overviewProfile: draftProfileResult.payload ?? currentProfileBaseline,
    preferencesForm,
    profileForm,
    sections,
    readiness,
    setValidationMessage,
    validationMessage,
  };
}

export { buildCanonicalAwareProfilePayload } from "./editing/drafts/profile-form-payload";
