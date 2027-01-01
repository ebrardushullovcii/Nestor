import {
  type ProfileSetupState,
  type ProfileSetupStep,
} from "@nestor/contracts";

import { flattenDirtyFields } from "../shared/tools/assistant-context-capture";

import { ProfileSetupPathCard } from "../profile/setup/profile-setup-screen-sections";

import { formatUnreadImportStepLabel } from "./import-review/profile-setup-import-sections";

import type { useSetupStepActions } from "./drafts/use-setup-step-actions";
import type { useSetupReadiness } from "./use-setup-readiness";
import type { useSetupImportStatus } from "./import-review/use-setup-import-status";

export function ProfileSetupPath({
  profileSetupState,
  hasImportedResume,
  model,
  readiness,
  resume,
}: {
  profileSetupState: ProfileSetupState;
  hasImportedResume: boolean;
  model: Pick<
    ReturnType<typeof useSetupStepActions>,
    "forms" | "draft" | "actions"
  >;
  readiness: ReturnType<typeof useSetupReadiness>;
  resume: ReturnType<typeof useSetupImportStatus>;
}) {
  const { profileForm, preferencesForm } = model.forms;
  const { draftAwareReviewItems } = model.draft;
  const { afterSavingPendingSite, goToStep } = model.actions;
  const { pathReadiness } = readiness;
  const { setupMutationPending, aiAccountRefusal, unreadImportSteps } = resume;
  return (
    <ProfileSetupPathCard
      currentStep={profileSetupState.currentStep}
      disabled={setupMutationPending}
      hasImportedResume={hasImportedResume}
      onGoToStep={(step) => {
        afterSavingPendingSite(() => goToStep(step));
      }}
      profileSetupState={profileSetupState}
      unsavedSteps={[
        ...flattenDirtyFields(profileForm.formState.dirtyFields).map(
          (path): ProfileSetupStep =>
            path.startsWith("identity.") || path.startsWith("summary.")
              ? "essentials"
              : path.startsWith("records.")
                ? "background"
                : path.startsWith("eligibility.")
                  ? "targeting"
                  : "extras",
        ),
        ...(preferencesForm.formState.isDirty ? ["targeting" as const] : []),
      ]}
      readiness={pathReadiness}
      reviewItems={draftAwareReviewItems}
      unreadImportLabel={formatUnreadImportStepLabel(aiAccountRefusal)}
      unreadImportSteps={unreadImportSteps}
    />
  );
}
