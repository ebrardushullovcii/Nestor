import { useEffect } from "react";

import { type ProfileSetupStep } from "@nestor/contracts";

import { useToast } from "@renderer/components/ui/toast";

import { useAssistantContextSource } from "../shared/tools/assistant-provider";
import {
  flattenDirtyFields,
  profileFieldForEditorPath,
} from "../shared/tools/assistant-context-capture";

import { formatProfileSetupStepLabel } from "../profile/setup/profile-setup-steps";

import type { useSetupStepActions } from "./drafts/use-setup-step-actions";

export function useSetupAssistantContext(
  currentStep: ProfileSetupStep,
  {
    profileForm,
    preferencesForm,
  }: ReturnType<typeof useSetupStepActions>["forms"],
) {
  // Guided setup as the person sees it, for the assistant (ADR 0037).
  useAssistantContextSource("profile-setup", () => {
    const dirtyPaths = [
      ...flattenDirtyFields(profileForm.formState.dirtyFields),
      ...flattenDirtyFields(preferencesForm.formState.dirtyFields),
    ];
    return {
      sectionLabel: formatProfileSetupStepLabel(currentStep),
      editor: {
        editor: "profile",
        savedRevision: null,
        draftVersion: dirtyPaths.length,
        dirtyFields: [
          ...new Set(dirtyPaths.map(profileFieldForEditorPath)),
        ].slice(0, 80),
        unsavedValues: {},
        section: currentStep,
        selection: null,
      },
    };
  });
}

export function useSetupMergeToast({
  backgroundMergeNotice,
  hasBackgroundConflict,
}: ReturnType<typeof useSetupStepActions>["background"]) {
  // A merge that kept the person's edits needs nothing from them, so it is
  // a toast; a conflict needs a choice and stays as a box (ADR 0042).
  const { showToast } = useToast();
  useEffect(() => {
    if (!backgroundMergeNotice || hasBackgroundConflict) return;
    showToast({
      id: "profile-background-merge",
      title: "Profile updated in the background",
      description:
        "Your unsaved edits were kept. Check the merged fields before saving.",
    });
  }, [backgroundMergeNotice, hasBackgroundConflict, showToast]);
}
