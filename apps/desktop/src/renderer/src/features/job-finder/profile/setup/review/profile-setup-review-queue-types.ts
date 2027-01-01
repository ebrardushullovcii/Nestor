import type {
  CandidateProfile,
  ProfileSetupReviewActionOptions,
  ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import type { getProfileSetupReviewItemCopy } from "../profile-setup-screen-helpers";
import type { ProfileSetupReviewItemDisplay } from "../profile-setup-screen-helpers";

export type SetupReviewQueueProps = {
  compact?: boolean;
  title?: string;
  description?: string;
  getSavedValue?: (item: ProfileSetupReviewItemDisplay) => string | null;
  actionsDisabledReason?: string | null;
  isReviewItemPending: (reviewItemId: string) => boolean;
  items: readonly ProfileSetupReviewItemDisplay[];
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  onApplyReviewAction: (
    reviewItemId: string,
    action: "confirm" | "dismiss" | "clear_value",
    options?: ProfileSetupReviewActionOptions,
  ) => void;
  onEditReviewItem: (item: ProfileSetupReviewItemDisplay) => void;
  /**
   * The saved profile. A record suggestion whose target is not in it is a
   * new record to add, never a saved one to edit or clear.
   */
  profile?: CandidateProfile | null;
};

export type SetupReviewQueueActions = {
  props: SetupReviewQueueProps;
  isReviewActionPending: (
    reviewItemId: string,
    action?: "confirm" | "dismiss" | "clear_value",
    selectedConflictChoiceId?: string,
  ) => boolean;
  applyReviewAction: SetupReviewQueueProps["onApplyReviewAction"];
};

export type SetupReviewRowCopy = ReturnType<
  typeof getProfileSetupReviewItemCopy
>;
