import { useState } from "react";
import { useForm } from "react-hook-form";
import type {
  CandidateProfile,
  JobSearchPreferences,
  ProfileSetupState,
  ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import {
  createProfileEditorValues,
  createSearchPreferencesEditorValues,
  type ProfileEditorValues,
  type SearchPreferencesEditorValues,
} from "../profile/editing/profile-editor";
import { useSetupBackgroundNotice } from "./import-review/use-setup-background-notice";
import { useSetupDraftEdits } from "./drafts/use-setup-draft-edits";
import { useSetupFieldArrays } from "./drafts/use-setup-field-arrays";
import {
  useSetupDraftReview,
  useSetupProfileDraft,
  useSetupPreferencesDraft,
} from "./drafts/use-setup-drafts";
import { useSetupSaveEcho } from "./drafts/use-setup-save-echo";
import {
  useSetupProfileSnapshot,
  useSyncSetupProfile,
} from "./drafts/use-setup-profile-snapshot";
import {
  useSetupPreferencesSnapshot,
  useSyncSetupPreferences,
} from "./drafts/use-setup-preferences-snapshot";

export function useProfileSetupForms(input: {
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  onDraftEdited?: () => void;
  profile: CandidateProfile;
  profileSetupState: ProfileSetupState;
  searchPreferences: JobSearchPreferences;
}) {
  const [validationMessage, setValidationMessage] = useState<string | null>(
    null,
  );

  const background = useSetupBackgroundNotice(setValidationMessage);
  const profileSnapshot = useSetupProfileSnapshot(input);
  const preferencesSnapshot = useSetupPreferencesSnapshot(
    input.searchPreferences,
  );
  const currentProfileBaseline = profileSnapshot.latestProfileRef.current;
  const currentSearchPreferencesBaseline =
    preferencesSnapshot.latestSearchPreferencesRef.current;
  const profileForm = useForm<ProfileEditorValues>({
    defaultValues: createProfileEditorValues(
      input.profile,
      input.latestResumeImportReviewCandidates,
    ),
  });
  const preferencesForm = useForm<SearchPreferencesEditorValues>({
    defaultValues: createSearchPreferencesEditorValues(input.searchPreferences),
  });

  const save = useSetupSaveEcho();
  const { notifyDraftEdited, runWithoutDraftEditSignal } = useSetupDraftEdits(
    profileForm,
    preferencesForm,
    input,
    save.forgetDraftSave,
  );
  const arrays = useSetupFieldArrays(profileForm.control, notifyDraftEdited);
  const draftProfileResult = useSetupProfileDraft(
    profileForm,
    currentProfileBaseline,
  );
  const draftPreferencesResult = useSetupPreferencesDraft(
    preferencesForm,
    currentSearchPreferencesBaseline,
  );
  const draft = useSetupDraftReview({
    profileForm,
    preferencesForm,
    currentProfileBaseline,
    currentSearchPreferencesBaseline,
    draftProfileResult,
    draftPreferencesResult,
    reviewItems: input.profileSetupState.reviewItems,
  });

  const syncTools = { background, save, runWithoutDraftEditSignal };
  const profileSync = useSyncSetupProfile(
    input,
    profileForm,
    profileSnapshot,
    syncTools,
  );
  const preferencesSync = useSyncSetupPreferences(
    input.searchPreferences,
    preferencesForm,
    preferencesSnapshot,
    syncTools,
  );

  function reconcileOwnSave(
    profile: CandidateProfile,
    preferences: JobSearchPreferences,
  ) {
    profileSync.reconcile(profile);
    preferencesSync.reconcile(preferences);
  }

  // Keep the adopted baseline while a conflicting background change is held
  // back. The stale-save check compares against the draft's real baseline.
  const saveBaseline = () => ({
    profile: profileSnapshot.latestProfileRef.current,
    goals: preferencesSnapshot.latestSearchPreferencesRef.current,
  });

  // Explicit recovery drops both drafts and advances their baselines to the
  // latest canonical data. Saving instead is the deliberate overwrite.
  function discardEditsAndReloadCanonical() {
    save.clearBoth();
    profileSync.discard();
    preferencesSync.discard();
    background.clear();
  }

  return {
    forms: { ...arrays, profileForm, preferencesForm },
    draft,
    save: {
      markOwnSave: save.markOwnSave,
      clearOwnSave: save.clearOwnSave,
      reconcileOwnSave,
      saveBaseline,
    },
    background: {
      message: background.message,
      conflicted: background.conflicted,
      discardEditsAndReloadCanonical,
    },
    validation: {
      message: validationMessage,
      setMessage: setValidationMessage,
    },
  };
}
