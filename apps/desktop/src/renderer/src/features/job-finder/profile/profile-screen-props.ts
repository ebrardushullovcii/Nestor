import type { ReactNode } from "react";
import type {
  CandidateProfile,
  EditableSourceInstructionArtifact,
  JobSearchPreferences,
  ProfileSetupState,
  ProfileSetupReviewActionOptions,
  ProfileSetupStep,
  ResumeImportFieldCandidateSummary,
  ResumeImportProgressEvent,
  ResumeImportRun,
  ProfileOverview,
  ResumeTimelineRepairAction,
  SourceInstructionArtifact,
} from "@nestor/contracts";
import type { useProfileScreenForms } from "./profile-screen-hooks";
import type { SiteDebugActions } from "../job-sites/details/profile-discovery-target-row";

export type ProfileScreenPendingActions = {
  analyzeProfile: boolean;
  importResume: boolean;
  profileCopilotBusy: boolean;
  profileMutation: boolean;
  profileSetup: boolean;
  profileReviewItem: (reviewItemId: string) => boolean;
  sourceDebug: (targetId: string) => boolean;
  sourceInstruction: (targetId: string) => boolean;
};

export type ProfileScreenProps = {
  experienceOptions?: readonly { value: string; label: string }[];
  projectOptions?: readonly { value: string; label: string }[];
  recordPaging?: ReactNode;
  recordStatus?: ReactNode;
  recordSummary?: Pick<ProfileOverview, "counts">;
  sourceInfo?: { hasResumeText: boolean; hasSavedResumeFile: boolean };
  actionState: { message: string | null };
  /** Sticky refusal from the last failed resume upload/analysis. */
  importError?: string | null;
  onDismissImportError?: () => void;
  importResumeGuardMessage: string | null;
  pendingActions: ProfileScreenPendingActions;
  onApplyProfileSetupReviewAction: (
    reviewItemId: string,
    action: "confirm" | "dismiss" | "clear_value",
    options?: ProfileSetupReviewActionOptions,
  ) => void;
  onAnalyzeProfileFromResume: () => void;
  onImportResume: () => void;
  /** Imports again the file a stopped import saved; no file picker. */
  onRetryInterruptedImport?: () => void;
  onApplyResumeTimelineRepairAction: (
    runId: string,
    proposalId: string,
    action: ResumeTimelineRepairAction,
  ) => Promise<void>;
  onProfileSurfaceDirtyChange: (
    dirty: boolean,
    blockNavigation?: boolean,
  ) => void;
  /**
   * Hands the shell a way to save the current edits now (the leave dialog's
   * Save), or null when this screen goes away. The save resolves false when
   * the edits could not be saved; the screen says why.
   */
  onLeaveSaveChange?: (save: (() => Promise<boolean>) | null) => void;
  /**
   * Hands the shell a callback for "Discard and leave" so autosave does not
   * flush the discarded draft on unmount.
   */
  onLeaveDiscardChange?: (discard: (() => void) | null) => void;
  /**
   * Reports each user-authored draft edit so the shell can retire an
   * exact-request save retry captured before the edit.
   */
  onProfileSurfaceDraftEdited?: () => void;
  onResumeProfileSetup: (step?: ProfileSetupStep) => void;
  onRunSourceDebug: (
    targetId: string,
    options?: { readabilityTimeoutMs?: number },
  ) => void;
  onSaveSourceInstructionArtifact: (
    targetId: string,
    artifact: EditableSourceInstructionArtifact,
  ) => void;
  /** Job sites' Check selected: Profile's bulk site check for these sites. */
  onCheckSites?: SiteDebugActions["onCheckSites"];
  isSiteCheckRunning?: boolean | undefined;
  onDiscardEdits?: (() => Promise<void>) | undefined;
  onPreserveEdits?:
    | ((
        profile: CandidateProfile,
        goals: JobSearchPreferences,
        baseline: { profile: CandidateProfile; goals: JobSearchPreferences },
      ) => Promise<void>)
    | undefined;
  onSaveAll: (
    profile: CandidateProfile,
    searchPreferences: JobSearchPreferences,
    savedSection?: "sources",
    baseline?: { profile: CandidateProfile; goals: JobSearchPreferences },
  ) => Promise<boolean | void> | void;
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  latestResumeImportRun: ResumeImportRun | null;
  resumeImportProgress: ResumeImportProgressEvent | null;
  profile: CandidateProfile;
  profileSetupState: ProfileSetupState;
  searchPreferences: JobSearchPreferences;
  sourceInstructionArtifacts: readonly SourceInstructionArtifact[];
};

export type ProfileScreenForms = ReturnType<typeof useProfileScreenForms>;
