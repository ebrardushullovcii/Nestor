import type {
  ProfileSetupState,
  ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import { isActionableResumeImportCandidate } from "../profile-resume-panel";
import { getProfileImportSuggestionDestination } from "./profile-import-suggestion-navigation";
import { ProfileSetupReviewQueueCard } from "../../setup/profile-setup-screen-sections";
import {
  formatProfileSetupReviewValue,
  isEmptyImportSuggestionItem,
} from "../../setup/profile-setup-screen-helpers";
import { getSavedValueForImportSuggestion } from "./profile-import-suggestion-saved-value";
import {
  areEquivalentExperienceRecords,
  areEquivalentEducationRecords,
} from "@nestor/job-finder/resume-record-identity";
import type { ProfileSection } from "../../profile-screen-progress";
import type { ProfileSetupReviewItem } from "../../setup/profile-setup-screen-helpers";
import type {
  ProfileScreenPendingActions,
  ProfileScreenProps,
} from "../../profile-screen-props";

export function buildProfileSectionReview(
  profileSetupState: ProfileSetupState,
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[],
  activeSection: ProfileSection,
) {
  const pendingSetupItems = profileSetupState.reviewItems.filter(
    (item) => item.status === "pending",
  );
  const importCandidateById = new Map(
    latestResumeImportReviewCandidates.map((candidate) => [
      candidate.id,
      candidate,
    ]),
  );
  // The resume strip counts only suggestions with something to confirm; the
  // "N of M" sentence counts the same set.
  const actionableReviewCandidateCount =
    latestResumeImportReviewCandidates.filter(
      isActionableResumeImportCandidate,
    ).length;
  const sectionReviewItems = pendingSetupItems
    .filter((item) => {
      const candidate = item.sourceCandidateId
        ? importCandidateById.get(item.sourceCandidateId)
        : null;
      return (
        candidate &&
        // Older imports stored suggestions with no value as review items;
        // they are not cards to confirm.
        !isEmptyImportSuggestionItem(item, candidate) &&
        getProfileImportSuggestionDestination(candidate).section ===
          activeSection
      );
    })
    .map((item) => ({
      ...item,
      savedStatus: item.status,
      statusSource: "saved" as const,
    }));

  return {
    pendingSetupItems,
    importCandidateById,
    actionableReviewCandidateCount,
    sectionReviewItems,
  };
}

type ProfileSectionReview = ReturnType<typeof buildProfileSectionReview>;

export function getReviewDisabledReason(
  hasUserDraftChanges: boolean,
  pendingActions: ProfileScreenPendingActions,
  resumeAnalysisPending: boolean,
) {
  return hasUserDraftChanges
    ? "Save your profile changes before reviewing imported suggestions."
    : pendingActions.profileMutation ||
        pendingActions.profileSetup ||
        resumeAnalysisPending
      ? "Wait for the current profile update to finish."
      : null;
}

function savedProfileSuggestionValue(
  item: ProfileSetupReviewItem,
  props: Pick<
    ProfileScreenProps,
    | "pendingActions"
    | "latestResumeImportReviewCandidates"
    | "profile"
    | "searchPreferences"
    | "onApplyProfileSetupReviewAction"
  >,
  importCandidateById: ProfileSectionReview["importCandidateById"],
) {
  const { profile, searchPreferences } = props;

  const candidate = item.sourceCandidateId
    ? importCandidateById.get(item.sourceCandidateId)
    : null;
  if (candidate?.target.section === "experience") {
    const saved = profile.experiences.find(
      (record) =>
        record.id === candidate.target.recordId ||
        areEquivalentExperienceRecords(record, candidate.value),
    );
    return saved
      ? formatProfileSetupReviewValue({
          ...saved,
          isDraft: null,
        })
      : "No saved role matches this suggestion.";
  }
  if (candidate?.target.section === "education") {
    const saved = profile.education.find(
      (record) =>
        record.id === candidate.target.recordId ||
        areEquivalentEducationRecords(record, candidate.value),
    );
    return saved
      ? formatProfileSetupReviewValue({
          ...saved,
          isDraft: null,
        })
      : "No saved education matches this suggestion.";
  }
  return candidate
    ? getSavedValueForImportSuggestion(candidate, profile, searchPreferences)
    : null;
}

export function ProfileSectionImportSuggestions({
  props,
  review,
  disabledReason,
  onEdit,
}: {
  props: Pick<
    ProfileScreenProps,
    | "pendingActions"
    | "latestResumeImportReviewCandidates"
    | "profile"
    | "searchPreferences"
    | "onApplyProfileSetupReviewAction"
  >;
  review: ProfileSectionReview;
  disabledReason: string | null;
  onEdit: (candidate: ResumeImportFieldCandidateSummary) => void;
}) {
  const {
    sectionReviewItems,
    actionableReviewCandidateCount,
    importCandidateById,
  } = review;
  const { latestResumeImportReviewCandidates, pendingActions, profile } = props;
  return sectionReviewItems.length > 0 ? (
    <div className="mb-4">
      <ProfileSetupReviewQueueCard
        compact
        title="Review imported suggestions"
        // Counts agree with the resume strip: it counts every
        // suggestion; this card says how many are on this tab.
        description={`${
          sectionReviewItems.length < actionableReviewCandidateCount
            ? `${sectionReviewItems.length} of the ${actionableReviewCandidateCount} suggestions from your resume ${sectionReviewItems.length === 1 ? "is" : "are"} on this tab. `
            : ""
        }Compare each with your saved profile, then confirm or dismiss it.`}
        actionsDisabledReason={disabledReason}
        isReviewItemPending={pendingActions.profileReviewItem}
        items={sectionReviewItems}
        latestResumeImportReviewCandidates={latestResumeImportReviewCandidates}
        profile={profile}
        onApplyReviewAction={props.onApplyProfileSetupReviewAction}
        getSavedValue={(item) =>
          savedProfileSuggestionValue(item, props, importCandidateById)
        }
        onEditReviewItem={(item) => {
          const candidate = item.sourceCandidateId
            ? importCandidateById.get(item.sourceCandidateId)
            : null;
          if (candidate) onEdit(candidate);
        }}
      />
    </div>
  ) : null;
}
