import {
  type CandidateProfile,
  type JobSearchPreferences,
  type ProfileSetupReviewActionOptions,
  type ProfileSetupState,
  type ProfileSetupStep,
  type ResumeApplicationMode,
  type ResumeImportFieldCandidateSummary,
  type ResumeImportRun,
  type ResumeImportProgressEvent,
} from "@nestor/contracts";

import { type ProfileSetupResolvedReviewItem } from "./profile-setup-screen-actions";

export interface ProfileSetupScreenProps {
  actionState: { message: string | null };
  /** Sticky refusal from the last failed resume upload/analysis. */
  importError?: string | null;
  onDismissImportError?: () => void;
  importResumeGuardMessage: string | null;
  isImportResumePending: boolean;
  isProfileSetupPending: boolean;
  isReviewItemPending: (reviewItemId: string) => boolean;
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  latestResumeImportRun: ResumeImportRun | null;
  resumeImportProgress: ResumeImportProgressEvent | null;
  onApplyProfileSetupReviewAction: (
    reviewItemId: string,
    action: "confirm" | "dismiss" | "clear_value",
    options?: ProfileSetupReviewActionOptions,
  ) => void;
  onContinueToProfile: () => void;
  onImportResume: () => void;
  /** Imports a resume dropped on the setup card, without the picker. */
  onDropResume?: (file: File) => void;
  /** Imports again the file a stopped import saved; no file picker. */
  onRetryInterruptedImport?: () => void;
  /** Reads the saved resume again, for an import the AI never read. */
  onAnalyzeProfileFromResume?: () => void;
  isAnalyzeProfilePending?: boolean;
  onCancelImportResume: () => void;
  onProfileSurfaceDirtyChange: (dirty: boolean) => void;
  /**
   * Reports each user-authored draft edit so the shell can retire an
   * exact-request save retry captured before the edit.
   */
  onProfileSurfaceDraftEdited?: () => void;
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
      /** Saved from the leave dialog; see `SetupStepOptions.leaving`. */
      leaving?: boolean;
      /** What the draft was built on; see `saveBaseline`. */
      baseline?: { profile: CandidateProfile; goals: JobSearchPreferences };
    },
  ) => Promise<boolean> | void;
  /**
   * Hands the shell a way to save the current step's edits now (the leave
   * dialog's Save), or null when this screen goes away. Resolves false when
   * they could not be saved; the step says why.
   */
  onLeaveSaveChange?: (save: (() => Promise<boolean>) | null) => void;
  /** Why the last step did not save, shown on the step. */
  saveError?: string | null;
  profile: CandidateProfile;
  profileSetupState: ProfileSetupState;
  resumeApplicationMode?: ResumeApplicationMode;
  searchPreferences: JobSearchPreferences;
}
