import { useSetupLeaveSave } from "./use-setup-leave-save";
import { useEffect, useRef, useState } from "react";

import { type ResumeApplicationMode } from "@nestor/contracts";

import { useProfileSetupForms } from "../profile-setup-screen-hooks";
import { useProfileSetupScreenActions } from "../profile-setup-screen-actions";
import { focusProfileSetupStepHeading } from "../step-editor/profile-setup-step-focus";

import type { ProfileSetupScreenProps } from "../profile-setup-props";
export function useSetupStepActions(props: ProfileSetupScreenProps) {
  const defaultResumeApplicationMode: ResumeApplicationMode =
    "tailored_per_job";
  const {
    latestResumeImportReviewCandidates,
    onProfileSurfaceDirtyChange,
    onProfileSurfaceDraftEdited,
    onResumeSetup,
    onSaveSetupStep,
    profile,
    profileSetupState,
    resumeApplicationMode,
    searchPreferences,
  } = props;
  const savedResumeApplicationMode =
    resumeApplicationMode ?? defaultResumeApplicationMode;
  const [selectedResumeApplicationMode, setSelectedResumeApplicationMode] =
    useState<ResumeApplicationMode>(savedResumeApplicationMode);

  useEffect(() => {
    setSelectedResumeApplicationMode(savedResumeApplicationMode);
  }, [savedResumeApplicationMode]);

  const {
    forms: { backgroundArrays, experienceArray, preferencesForm, profileForm },
    draft: {
      draftAwareReviewItems,
      draftProfile,
      draftSearchPreferences,
      hasUserDraftChanges,
      hasUnsavedChanges,
    },
    save: { clearOwnSave, markOwnSave, reconcileOwnSave, saveBaseline },
    background: {
      message: backgroundMergeNotice,
      conflicted: hasBackgroundConflict,
      discardEditsAndReloadCanonical,
    },
    validation: {
      message: validationMessage,
      setMessage: setValidationMessage,
    },
  } = useProfileSetupForms({
    latestResumeImportReviewCandidates,
    ...(onProfileSurfaceDraftEdited
      ? { onDraftEdited: onProfileSurfaceDraftEdited }
      : {}),
    profile,
    profileSetupState,
    searchPreferences,
  });

  const hasUnsavedSetupChanges =
    hasUnsavedChanges ||
    selectedResumeApplicationMode !== savedResumeApplicationMode;

  // The shell's dirty signal (import guard, leave confirmation) must follow
  // actual user edits only. `hasUnsavedChanges` also becomes true when the
  // editor is pre-filled from imported review candidates, which made the
  // "save before importing" guard appear right after a fresh import with no
  // edits at all.
  const hasUserAuthoredSetupChanges =
    hasUserDraftChanges ||
    selectedResumeApplicationMode !== savedResumeApplicationMode;

  useEffect(() => {
    onProfileSurfaceDirtyChange(hasUserAuthoredSetupChanges);
    return () => onProfileSurfaceDirtyChange(false);
  }, [hasUserAuthoredSetupChanges, onProfileSurfaceDirtyChange]);

  const previousStepRef = useRef(profileSetupState.currentStep);
  useEffect(() => {
    const advancing = previousStepRef.current !== profileSetupState.currentStep;
    previousStepRef.current = profileSetupState.currentStep;
    const frameId = window.requestAnimationFrame(() => {
      focusProfileSetupStepHeading(document, advancing);
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [profileSetupState.currentStep]);

  const {
    currentStepReviewItems,
    focusedReviewItemId,
    focusedReviewRequestKey,
    goToStep,
    handleEditReviewItem,
    handleSaveCurrentStep,
    handleSaveStep,
  } = useProfileSetupScreenActions({
    draftAwareReviewItems,
    hasUnsavedChanges: hasUnsavedSetupChanges,
    onResumeSetup,
    onSaveSetupStep: async (
      nextProfile,
      nextPreferences,
      nextStep,
      options,
    ) => {
      markOwnSave(nextProfile, nextPreferences);
      const result = await onSaveSetupStep(
        nextProfile,
        nextPreferences,
        nextStep,
        {
          ...options,
          baseline: saveBaseline(),
        },
      );
      if (result === false) {
        clearOwnSave(nextProfile, nextPreferences);
      } else {
        reconcileOwnSave(nextProfile, nextPreferences);
      }
      return result !== false;
    },
    resumeApplicationMode: selectedResumeApplicationMode,
    preferencesFormValues: () => preferencesForm.getValues(),
    profile,
    profileFormValues: () => profileForm.getValues(),
    profileSetupCurrentStep: profileSetupState.currentStep,
    searchPreferences,
    setValidationMessage,
  });

  const { afterSavingPendingSite, registerPendingSourceFlush } =
    useSetupLeaveSave({
      setValidationMessage,
      handleSaveStep,
      currentStep: profileSetupState.currentStep,
      onLeaveSaveChange: props.onLeaveSaveChange,
    });

  return {
    forms: { backgroundArrays, experienceArray, preferencesForm, profileForm },
    draft: {
      draftProfile,
      draftSearchPreferences,
      draftAwareReviewItems,
      hasUserDraftChanges,
      hasUnsavedSetupChanges,
    },
    background: {
      backgroundMergeNotice,
      hasBackgroundConflict,
      discardEditsAndReloadCanonical,
    },
    review: {
      currentStepReviewItems,
      focusedReviewItemId,
      focusedReviewRequestKey,
      handleEditReviewItem,
    },
    actions: {
      afterSavingPendingSite,
      goToStep,
      handleSaveCurrentStep,
      handleSaveStep,
      registerPendingSourceFlush,
    },
    validationMessage: validationMessage ?? props.saveError ?? null,
  };
}
