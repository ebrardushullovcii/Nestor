import { isInterruptedResumeImportRun } from "@nestor/contracts";
import { ChevronDown } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { getRunningResumeImportProgress } from "./resume/profile-resume-panel-utils";
import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import { ProfileResumePanel } from "./resume/profile-resume-panel";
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

/**
 * Where the resume shows on a Profile tab: the whole strip where the file is
 * the subject (Basics, Files) or a tab waits for one, a small link in the tab
 * row on the other tabs, and nothing on Job sites. An import that is running
 * or stopped shows the strip on every tab but Job sites.
 */
export function getProfileResumePlacement(
  props: Pick<
    ProfileScreenProps,
    "sourceInfo" | "profile" | "importError" | "latestResumeImportRun"
  >,
  section: ProfileSection,
  importPending: boolean,
): "strip" | "link" | "none" {
  if (section === "sources") return "none";
  if (section === "basics" || section === "files") return "strip";
  const hasResumeText =
    props.sourceInfo?.hasResumeText ??
    Boolean(props.profile.baseResume.textContent?.trim());
  const filledByResume = section === "experience" || section === "background";
  return importPending ||
    props.importError ||
    isInterruptedResumeImportRun(props.latestResumeImportRun) ||
    (filledByResume && !hasResumeText)
    ? "strip"
    : "link";
}

/** Opens the resume's details from a tab that does not show the strip. */
export function ProfileResumeLink({
  reviewCount,
  open,
  onToggle,
}: {
  reviewCount: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      aria-expanded={open}
      data-profile-resume-link
      onClick={onToggle}
      size="compact"
      type="button"
      variant="ghost"
    >
      {reviewCount > 0 ? `Resume · ${reviewCount} to review` : "Resume"}
      <ChevronDown
        aria-hidden
        className={cn("size-4 transition-transform", open && "rotate-180")}
      />
    </Button>
  );
}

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
    placement: ReturnType<typeof getProfileResumePlacement>;
    open: boolean;
    toggle: () => void;
    onReview: (candidate: ResumeImportFieldCandidateSummary) => void;
  },
  importState: ProfileResumeImportState,
  forms: Pick<ProfileScreenForms, "profileForm" | "overviewProfile">,
) {
  const {
    placement,
    open: resumeDetailsOpen,
    toggle,
    onReview: handleReviewImportSuggestion,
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
  const hidden =
    placement === "none" || (placement === "link" && !resumeDetailsOpen);
  return hidden ? null : (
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
