import { getRunningResumeImportProgress } from "./profile-resume-panel-utils";
import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { ProfileResumePanel } from "./profile-resume-panel";
import type { ProfileSection } from "./profile-screen-progress";
import type {
  ProfileScreenProps,
  ProfileScreenForms,
} from "./profile-screen-props";

export function buildProfileResumeImportState({
  latestResumeImportRun,
  resumeImportProgress,
  pendingActions,
}: Pick<
  ProfileScreenProps,
  "latestResumeImportRun" | "resumeImportProgress" | "pendingActions"
>) {
  // The renderer receives no progress event until a native picker has
  // returned a file. Treat that picker-only phase as recoverable rather than
  // freezing every profile field behind an unresolved local pending flag.
  const runningImportProgress = getRunningResumeImportProgress(
    latestResumeImportRun,
  );
  const importProgress = resumeImportProgress ?? runningImportProgress;
  const importPending =
    pendingActions.importResume || runningImportProgress !== null;
  const isResumeImportProcessing = importPending && importProgress !== null;
  const resumeAnalysisPending =
    isResumeImportProcessing || pendingActions.analyzeProfile;

  return { importProgress, importPending, resumeAnalysisPending };
}

type ProfileResumeImportState = ReturnType<
  typeof buildProfileResumeImportState
>;

export function buildProfileResumePanel(
  props: Pick<
    ProfileScreenProps,
    | "sourceInfo"
    | "importError"
    | "importResumeGuardMessage"
    | "onDismissImportError"
    | "profileSetupState"
    | "pendingActions"
    | "latestResumeImportReviewCandidates"
    | "latestResumeImportRun"
    | "onAnalyzeProfileFromResume"
    | "onApplyResumeTimelineRepairAction"
    | "onImportResume"
    | "onRetryInterruptedImport"
  >,
  panel: {
    activeSection: ProfileSection;
    open: boolean;
    toggle: () => void;
    onReview: (candidate: ResumeImportFieldCandidateSummary) => void;
    candidateCount: number;
  },
  importState: ProfileResumeImportState,
  forms: Pick<ProfileScreenForms, "profileForm" | "overviewProfile">,
) {
  const {
    activeSection,
    open: resumeDetailsOpen,
    toggle,
    onReview: handleReviewImportSuggestion,
    candidateCount: actionableReviewCandidateCount,
  } = panel;
  const { importPending, importProgress } = importState;
  const { profileForm, overviewProfile } = forms;
  const {
    importResumeGuardMessage,
    profileSetupState,
    pendingActions,
    latestResumeImportReviewCandidates,
    latestResumeImportRun,
    onAnalyzeProfileFromResume,
    onApplyResumeTimelineRepairAction,
    onImportResume,
  } = props;
  // F80/F17: the resume strip belongs to the tabs its resume fills (Basics,
  // Work history, Background, Files), not to Job sites, Preferences, or Saved
  // answers unless an import, error, or pending suggestion needs attention.
  const hasResumeImportActivity =
    importPending ||
    Boolean(props.importError) ||
    actionableReviewCandidateCount > 0 ||
    resumeDetailsOpen;
  const hideResumePanelForTab =
    activeSection === "sources" ||
    ((activeSection === "preferences" || activeSection === "answers") &&
      !hasResumeImportActivity);
  return hideResumePanelForTab ? null : (
    <ProfileResumePanel
      {...(props.sourceInfo ? { sourceInfo: props.sourceInfo } : {})}
      // The resume is shown once: this strip, which swaps in
      // the full import summary (imported details, timeline
      // repairs) on Details instead of repeating it at the foot
      // of Basics.
      compact={!resumeDetailsOpen}
      onToggleDetails={toggle}
      importDisabledReason={importResumeGuardMessage}
      importError={props.importError ?? null}
      {...(props.onDismissImportError
        ? { onDismissImportError: props.onDismissImportError }
        : {})}
      isProfileReady={profileSetupState.status === "completed"}
      isAnalyzeProfilePending={pendingActions.analyzeProfile}
      isImportResumePending={importPending}
      latestResumeImportReviewCandidates={latestResumeImportReviewCandidates}
      latestResumeImportRun={latestResumeImportRun}
      resumeImportProgress={importProgress}
      onAnalyzeProfileFromResume={onAnalyzeProfileFromResume}
      onApplyTimelineRepairAction={(proposalId, action) => {
        if (!latestResumeImportRun) {
          return Promise.reject(
            new Error("The resume import run is no longer available."),
          );
        }
        return onApplyResumeTimelineRepairAction(
          latestResumeImportRun.id,
          proposalId,
          action,
        );
      }}
      onImportResume={onImportResume}
      {...(props.onRetryInterruptedImport
        ? {
            onRetryInterruptedImport: props.onRetryInterruptedImport,
          }
        : {})}
      onReviewImportSuggestion={handleReviewImportSuggestion}
      profileForm={profileForm}
      profile={overviewProfile}
    />
  );
}
