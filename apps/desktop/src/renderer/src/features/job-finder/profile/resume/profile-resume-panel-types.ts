import type {
  CandidateProfile,
  ResumeImportFieldCandidateSummary,
  ResumeImportProgressEvent,
  ResumeImportRun,
  ResumeTimelineRepairAction,
} from "@nestor/contracts";
import type { UseFormReturn } from "react-hook-form";
import type { ProfileEditorValues } from "../editing/profile-editor";

export interface ProfileResumePanelProps {
  sourceInfo?: { hasResumeText: boolean; hasSavedResumeFile: boolean };
  compact?: boolean;
  /**
   * The strip and the full panel are one surface: the strip offers Details,
   * which swaps in the full panel; the full panel offers Hide details.
   */
  onToggleDetails?: () => void;
  importDisabledReason?: string | null;
  importError?: string | null;
  onDismissImportError?: () => void;
  isProfileReady?: boolean;
  isAnalyzeProfilePending: boolean;
  isImportResumePending: boolean;
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  resumeImportProgress: ResumeImportProgressEvent | null;
  latestResumeImportRun: ResumeImportRun | null;
  onAnalyzeProfileFromResume: () => void;
  onApplyTimelineRepairAction: (
    proposalId: string,
    action: ResumeTimelineRepairAction,
  ) => Promise<void>;
  onImportResume: () => void;
  /** Imports again the file a stopped import saved; no file picker. */
  onRetryInterruptedImport?: () => void;
  onReviewImportSuggestion?: (
    candidate: ResumeImportFieldCandidateSummary,
  ) => void;
  profileForm: UseFormReturn<ProfileEditorValues>;
  profile: CandidateProfile;
}
