import type { useNavigate } from "react-router-dom";
import { type ProfileSetupStep } from "@nestor/contracts";

import { ProfileSetupSummaryCards } from "../../profile/setup/profile-setup-screen-sections";

import { ProfileSetupImportNotice } from "./profile-setup-import-notice";

import type { ProfileSetupScreenProps } from "../profile-setup-props";
import type { useSetupImportStatus } from "./use-setup-import-status";

export function SetupLastImportNotice({
  props,
  resume,
  navigate,
}: {
  props: ProfileSetupScreenProps;
  resume: ReturnType<typeof useSetupImportStatus>;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const {
    importError = null,
    onDismissImportError,
    onImportResume,
    importResumeGuardMessage,
    isAnalyzeProfilePending = false,
    latestResumeImportRun,
    onAnalyzeProfileFromResume,
    onRetryInterruptedImport,
    profile,
  } = props;
  const { isImportResumePending, resumeImportProgress } = resume;
  return (
    <ProfileSetupImportNotice
      importError={importError}
      {...(onDismissImportError ? { onDismissImportError } : {})}
      onImportResume={onImportResume}
      onOpenNeedsYou={() => void navigate("/job-finder/actions")}
      resumeImportProgress={resumeImportProgress}
      importDisabledReason={importResumeGuardMessage}
      isAnalyzeProfilePending={isAnalyzeProfilePending}
      isImportResumePending={isImportResumePending}
      latestResumeImportRun={latestResumeImportRun}
      {...(onAnalyzeProfileFromResume ? { onAnalyzeProfileFromResume } : {})}
      {...(onRetryInterruptedImport ? { onRetryInterruptedImport } : {})}
      profile={profile}
    />
  );
}

export function SetupFirstRun({
  props,
  resume,
  hasImportedResume,
  goToStep,
}: {
  props: ProfileSetupScreenProps;
  resume: ReturnType<typeof useSetupImportStatus>;
  hasImportedResume: boolean;
  goToStep: (step: ProfileSetupStep) => void;
}) {
  const {
    actionState,
    importError = null,
    onDismissImportError,
    onRetryInterruptedImport,
    importResumeGuardMessage,
    isProfileSetupPending,
    onImportResume,
    onDropResume,
    onCancelImportResume,
    profileSetupState,
  } = props;
  const {
    isImportResumePending,
    resumeImportProgress,
    interruptedImportMessage,
    interruptedImportFileName,
  } = resume;
  return (
    <div
      className="grid min-w-0 w-full gap-6"
      data-profile-setup-summary-layout="pristine"
    >
      <ProfileSetupSummaryCards
        actionMessage={actionState.message}
        importError={importError}
        {...(onDismissImportError ? { onDismissImportError } : {})}
        interruptedImportMessage={interruptedImportMessage}
        interruptedImportFileName={interruptedImportFileName}
        {...(onRetryInterruptedImport ? { onRetryInterruptedImport } : {})}
        importDisabledReason={importResumeGuardMessage}
        isImportResumePending={isImportResumePending}
        isProfileSetupPending={isProfileSetupPending}
        resumeImportProgress={resumeImportProgress}
        hasImportedResume={hasImportedResume}
        onImportResume={onImportResume}
        {...(onDropResume ? { onDropResume } : {})}
        onStartManually={() => {
          if (isImportResumePending) {
            onCancelImportResume();
          }
          goToStep("essentials");
        }}
        profileSetupState={profileSetupState}
      />
    </div>
  );
}
