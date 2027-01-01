import { summarizeSavedSetupReviewValue } from "../../profile/setup/profile-setup-screen-helpers";
import { ProfileSetupReviewQueueCard } from "../../profile/setup/profile-setup-screen-sections";

import type { ProfileSetupScreenProps } from "../profile-setup-props";
import type { useSetupStepActions } from "../drafts/use-setup-step-actions";
import type { useSetupImportStatus } from "./use-setup-import-status";

const unsavedSetupReviewActionsMessage =
  "Save this step before confirming, dismissing, or clearing review items so your current setup draft stays intact.";
/**
 * The same situation while Save itself cannot be pressed.
 *
 * A person met four greyed buttons under an instruction to press a fifth
 * greyed button. Naming the thing that is actually happening — and that it
 * ends by itself — is the difference between a dead end and a wait.
 */
const savingSetupReviewActionsMessage =
  "This step is saving. Its review items open again as soon as that finishes.";

export function ProfileSetupCurrentReview({
  props,
  model,
  resume,
}: {
  props: ProfileSetupScreenProps;
  model: Pick<ReturnType<typeof useSetupStepActions>, "draft" | "review">;
  resume: Pick<
    ReturnType<typeof useSetupImportStatus>,
    "setupMutationPending" | "setupActionsDisabledReason"
  >;
}) {
  const {
    profileSetupState,
    profile,
    searchPreferences,
    isReviewItemPending,
    latestResumeImportReviewCandidates,
    onApplyProfileSetupReviewAction,
  } = props;
  const { currentStepReviewItems, handleEditReviewItem } = model.review;
  const { hasUserDraftChanges } = model.draft;
  const { setupActionsDisabledReason, setupMutationPending } = resume;
  return (
    <ProfileSetupReviewQueueCard
      compact={profileSetupState.currentStep === "targeting"}
      getSavedValue={(item) =>
        summarizeSavedSetupReviewValue(profile, searchPreferences, item)
      }
      actionsDisabledReason={
        setupActionsDisabledReason ??
        (hasUserDraftChanges
          ? setupMutationPending
            ? savingSetupReviewActionsMessage
            : unsavedSetupReviewActionsMessage
          : null)
      }
      isReviewItemPending={isReviewItemPending}
      items={currentStepReviewItems}
      latestResumeImportReviewCandidates={latestResumeImportReviewCandidates}
      onApplyReviewAction={onApplyProfileSetupReviewAction}
      onEditReviewItem={handleEditReviewItem}
      profile={profile}
    />
  );
}
