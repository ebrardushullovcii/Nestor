import { useMemo } from "react";
import { buildProfileSetupPayload } from "./drafts/build-setup-profile-payload";
import { useSetupReviewFocus } from "./import-review/use-setup-review-focus";
import type {
  CandidateProfile,
  JobSearchPreferences,
  ProfileSetupStep,
  ResumeApplicationMode,
} from "@nestor/contracts";

import type {
  ProfileEditorValues,
  SearchPreferencesEditorValues,
} from "../profile/editing/profile-editor";
import { buildSearchPreferencesPayload } from "../profile/editing/profile-editor";
import { getJobFinderScrollBehavior } from "../shared/navigation/job-finder-scroll-behavior";

import {
  PROFILE_SETUP_VALIDATION_ALERT_ID,
  type ProfileSetupReviewItemDisplay,
} from "../profile/setup/profile-setup-screen-helpers";

/** A pending review item the current draft already resolved by editing its field. */
export interface ProfileSetupResolvedReviewItem {
  id: string;
  status: "confirmed" | "edited";
}

/**
 * Bring the one canonical validation alert into view after an aborted
 * save-and-move so the failure is visible next to the control the person just
 * used, instead of only at the bottom of a long step. The role="alert" element
 * already announces itself; this only makes it visible, so screen readers
 * never hear the message twice.
 */
function revealProfileSetupValidationAlert(): void {
  const reveal = () => {
    document.getElementById(PROFILE_SETUP_VALIDATION_ALERT_ID)?.scrollIntoView({
      behavior: getJobFinderScrollBehavior(),
      block: "center",
    });
  };

  if (document.getElementById(PROFILE_SETUP_VALIDATION_ALERT_ID)) {
    reveal();
    return;
  }

  // The alert renders only after the validation message state commits.
  window.requestAnimationFrame(reveal);
}

export function useProfileSetupScreenActions(input: {
  draftAwareReviewItems: readonly ProfileSetupReviewItemDisplay[];
  hasUnsavedChanges: boolean;
  onResumeSetup: (step: ProfileSetupStep) => void;
  onSaveSetupStep: (
    profile: CandidateProfile,
    searchPreferences: JobSearchPreferences,
    nextStep: ProfileSetupStep,
    options?: {
      finishSetup?: boolean;
      message?: string;
      openProfile?: boolean;
      resolvedReviewItems?: readonly ProfileSetupResolvedReviewItem[];
      resumeApplicationMode?: ResumeApplicationMode;
      stayOnCurrentStep?: boolean;
      leaving?: boolean;
    },
  ) => Promise<boolean> | void;
  profile: CandidateProfile;
  profileFormValues: () => ProfileEditorValues;
  profileSetupCurrentStep: ProfileSetupStep;
  resumeApplicationMode?: ResumeApplicationMode;
  searchPreferences: JobSearchPreferences;
  preferencesFormValues: () => SearchPreferencesEditorValues;
  setValidationMessage: (message: string | null) => void;
}) {
  const currentStepReviewItems = useMemo(
    () =>
      input.draftAwareReviewItems.filter(
        (item) => item.step === input.profileSetupCurrentStep,
      ),
    [input.draftAwareReviewItems, input.profileSetupCurrentStep],
  );

  function validateDraft() {
    const profileResult = buildProfileSetupPayload(
      input.profile,
      input.profileFormValues(),
    );
    if (!profileResult.payload) {
      input.setValidationMessage(
        profileResult.validationMessage ?? "Profile data is invalid.",
      );
      revealProfileSetupValidationAlert();
      return null;
    }

    const preferencesResult = buildSearchPreferencesPayload(
      input.searchPreferences,
      input.preferencesFormValues(),
    );
    if (!preferencesResult.payload) {
      input.setValidationMessage(
        preferencesResult.validationMessage ??
          "Search preferences are invalid.",
      );
      revealProfileSetupValidationAlert();
      return null;
    }

    return {
      profile: profileResult.payload,
      preferences: preferencesResult.payload,
    };
  }

  /** Saves the draft; resolves false when it is invalid or was refused. */
  async function handleSaveStep(
    nextStep: ProfileSetupStep,
    options?: {
      finishSetup?: boolean;
      message?: string;
      openProfile?: boolean;
      resumeApplicationMode?: ResumeApplicationMode;
      stayOnCurrentStep?: boolean;
      leaving?: boolean;
    },
  ): Promise<boolean> {
    const payload = validateDraft();
    if (!payload) return false;
    input.setValidationMessage(null);
    const resumeApplicationMode =
      input.resumeApplicationMode ?? options?.resumeApplicationMode;
    // The draft-aware queue already knows which pending suggestions this
    // draft edits or confirms. Carry those resolutions with the save so the
    // persisted setup state matches what the person just saved instead of
    // asking them to come back and click Confirm on a field they edited.
    const resolvedReviewItems = input.draftAwareReviewItems.flatMap((item) =>
      item.statusSource === "draft" &&
      (item.status === "confirmed" || item.status === "edited")
        ? [{ id: item.id, status: item.status }]
        : [],
    );
    const saveOptions = {
      ...options,
      ...(resumeApplicationMode ? { resumeApplicationMode } : {}),
      ...(resolvedReviewItems.length > 0 ? { resolvedReviewItems } : {}),
    };
    return (
      (await input.onSaveSetupStep(
        payload.profile,
        payload.preferences,
        nextStep,
        saveOptions,
      )) !== false
    );
  }

  function goToStep(step: ProfileSetupStep) {
    if (step === input.profileSetupCurrentStep) {
      return;
    }

    if (input.hasUnsavedChanges) {
      if (!validateDraft()) return;

      // Valid dirty setup draft: retain the exact draft object across steps.
      // Moving between setup steps shares the same profile/preferences forms,
      // so no draft is lost and no Stay/Leave prompt is needed. The unsaved
      // confirmation remains armed for any shell navigation that would unmount
      // the draft (Home, Profile, Find jobs, etc.).
      input.setValidationMessage(null);
      input.onResumeSetup(step);
      return;
    }

    input.onResumeSetup(step);
  }

  const reviewFocus = useSetupReviewFocus(
    input.profileSetupCurrentStep,
    goToStep,
  );

  function handleSaveCurrentStep() {
    void handleSaveStep(input.profileSetupCurrentStep, {
      message: "Saved this step.",
      stayOnCurrentStep: true,
    });
  }

  return {
    currentStepReviewItems,
    ...reviewFocus,
    goToStep,
    handleSaveCurrentStep,
    handleSaveStep,
  };
}
