import { canRetrySavedResumeImport } from "@nestor/contracts";
import { getRunningResumeImportProgress } from "../../profile/resume/profile-resume-panel-utils";

import { RESUME_IMPORT_INTERRUPTED_MESSAGE } from "@nestor/contracts";

import { isInterruptedResumeImport } from "./profile-setup-import-notice";

import { getUnreadImportSetupSteps } from "./profile-setup-import-sections";
import { useAiAccountRefusals } from "../../shared/notices/use-ai-account-needs";

import type { ProfileSetupScreenProps } from "../profile-setup-props";
export function useSetupImportStatus(
  props: Pick<
    ProfileSetupScreenProps,
    | "latestResumeImportRun"
    | "isImportResumePending"
    | "resumeImportProgress"
    | "isProfileSetupPending"
  >,
) {
  const {
    latestResumeImportRun,
    isImportResumePending: localImportPending,
    resumeImportProgress: localImportProgress,
    isProfileSetupPending,
  } = props;
  const runningImportProgress = getRunningResumeImportProgress(
    latestResumeImportRun,
  );
  const isImportResumePending =
    localImportPending || runningImportProgress !== null;
  const resumeImportProgress = localImportProgress ?? runningImportProgress;
  const interruptedImportMessage =
    latestResumeImportRun?.status === "failed" && !isImportResumePending
      ? isInterruptedResumeImport(latestResumeImportRun)
        ? RESUME_IMPORT_INTERRUPTED_MESSAGE
        : latestResumeImportRun.errorMessage
      : null;
  const interruptedImportFileName = canRetrySavedResumeImport(
    latestResumeImportRun,
  )
    ? (latestResumeImportRun?.sourceResumeFileName ?? null)
    : null;
  // A section the last read never reached is said as such on its step,
  // with what the read waits on when an AI account is refusing calls.
  const aiAccountRefusal = useAiAccountRefusals()[0] ?? null;
  const unreadImportSteps = isImportResumePending
    ? []
    : getUnreadImportSetupSteps(latestResumeImportRun, {
        aiAccountRefusing: aiAccountRefusal !== null,
      });
  // local pending lifecycle has gone stale). Keep editing/recovery available
  // in that phase; once the importer reports a real pipeline stage, protect
  // the draft from concurrent canonical writes.
  // Text has already populated the form during deferred vision. Keep setup
  // editable: scoped step saves rebase through the existing revision checks.
  const textImportSettled =
    latestResumeImportRun !== null &&
    ["applied", "review_ready"].includes(latestResumeImportRun.status);
  const isResumeImportProcessing =
    isImportResumePending &&
    resumeImportProgress !== null &&
    !textImportSettled;
  const setupMutationPending =
    isProfileSetupPending || isResumeImportProcessing;
  const setupActionsDisabledReason = isResumeImportProcessing
    ? "Resume import is updating this workspace. Wait for it to finish before editing or reviewing profile details."
    : null;

  return {
    isImportResumePending,
    resumeImportProgress,
    interruptedImportMessage,
    interruptedImportFileName,
    setupMutationPending,
    setupActionsDisabledReason,
    aiAccountRefusal,
    unreadImportSteps,
  };
}
