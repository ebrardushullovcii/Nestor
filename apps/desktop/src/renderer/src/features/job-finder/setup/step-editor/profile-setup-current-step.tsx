import { ProfileSetupStepEditor } from "./profile-setup-step-editor";

import type { ProfileSetupScreenProps } from "../profile-setup-props";
import type { useSetupStepActions } from "../drafts/use-setup-step-actions";
import type { useSetupImportStatus } from "../import-review/use-setup-import-status";

export function ProfileSetupCurrentStep({
  props,
  model,
  resume,
}: {
  props: ProfileSetupScreenProps;
  model: ReturnType<typeof useSetupStepActions>;
  resume: ReturnType<typeof useSetupImportStatus>;
}) {
  const { backgroundArrays, experienceArray, profileForm, preferencesForm } =
    model.forms;
  const { draftProfile, draftAwareReviewItems } = model.draft;
  const { focusedReviewItemId, focusedReviewRequestKey } = model.review;
  const { handleSaveStep, registerPendingSourceFlush } = model.actions;
  const {
    isImportResumePending,
    setupMutationPending,
    resumeImportProgress,
    interruptedImportMessage,
    interruptedImportFileName,
  } = resume;
  const {
    profileSetupState,
    importResumeGuardMessage,
    importError = null,
    onDismissImportError,
    onRetryInterruptedImport,
    latestResumeImportReviewCandidates,
    latestResumeImportRun,
    onContinueToProfile,
    onImportResume,
    profile,
  } = props;
  return (
    <ProfileSetupStepEditor
      backgroundArrays={backgroundArrays}
      currentStep={profileSetupState.currentStep}
      experienceArray={experienceArray}
      draftProfile={draftProfile}
      focusedReviewItemId={focusedReviewItemId}
      focusedReviewRequestKey={focusedReviewRequestKey}
      importDisabledReason={importResumeGuardMessage ?? null}
      importError={importError}
      {...(onDismissImportError ? { onDismissImportError } : {})}
      interruptedImportMessage={interruptedImportMessage}
      interruptedImportFileName={interruptedImportFileName}
      {...(onRetryInterruptedImport ? { onRetryInterruptedImport } : {})}
      isImportResumePending={isImportResumePending}
      isProfileSetupPending={setupMutationPending}
      latestResumeImportReviewCandidates={latestResumeImportReviewCandidates}
      latestResumeImportRun={latestResumeImportRun}
      resumeImportProgress={resumeImportProgress}
      onContinueToProfile={onContinueToProfile}
      onImportResume={onImportResume}
      onSaveAndGoToStep={(step) => void handleSaveStep(step)}
      registerPendingSourceFlush={registerPendingSourceFlush}
      profile={profile}
      profileForm={profileForm}
      profileSetupReviewItems={draftAwareReviewItems}
      preferencesForm={preferencesForm}
    />
  );
}
