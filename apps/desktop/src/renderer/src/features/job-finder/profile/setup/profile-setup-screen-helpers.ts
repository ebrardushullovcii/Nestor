import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";
import {
  getSavedRecordCollection,
  getReviewItemFormRecordId,
  isUnsavedRecordSuggestion,
  getCurrentTargetValue,
  hasCurrentTargetValue,
} from "./review/profile-setup-review-target-value";
import { summarizeValue } from "./review/profile-setup-review-value-copy";
import type {
  ProfileSetupReviewItem,
  ProfileSetupReviewItemDisplay,
} from "./review/profile-setup-review-types";

/** Stable id of the single canonical setup validation alert element. */
export const PROFILE_SETUP_VALIDATION_ALERT_ID =
  "profile-setup-validation-alert";

function normalizeComparableSummary(value: string | null): string | null {
  return value ? value.trim().replace(/\s+/g, " ").toLowerCase() : null;
}

/** Whitespace-normalised but case-preserving: "Nico" and "NICO" differ. */
function normalizeExactSummary(value: string | null): string | null {
  return value ? value.trim().replace(/\s+/g, " ") : null;
}

export function buildDraftAwareSetupReviewItems(input: {
  currentProfile: CandidateProfile;
  currentSearchPreferences: JobSearchPreferences;
  draftProfile: CandidateProfile;
  draftSearchPreferences: JobSearchPreferences;
  reviewItems: readonly ProfileSetupReviewItem[];
}): ProfileSetupReviewItemDisplay[] {
  return input.reviewItems.map((item) => {
    // A new record suggestion is adopted only through its own drafted row.
    // Comparing the whole collection marked it "edited" (and resolved it on
    // save) whenever the person changed any other role or school.
    if (
      item.status === "pending" &&
      isUnsavedRecordSuggestion(item, input.currentProfile)
    ) {
      const formRecordId = getReviewItemFormRecordId(item);
      const hasRecord = (profile: CandidateProfile) =>
        formRecordId !== null &&
        (getSavedRecordCollection(profile, item.target.domain)?.some(
          (record) => record.id === formRecordId,
        ) ??
          false);
      const adoptedInDraft =
        hasRecord(input.draftProfile) && !hasRecord(input.currentProfile);
      return adoptedInDraft
        ? {
            ...item,
            savedStatus: item.status,
            status: "edited",
            statusSource: "draft",
          }
        : { ...item, savedStatus: item.status, statusSource: "saved" };
    }

    if (
      item.status !== "pending" ||
      (item.target.domain === "experience" &&
        item.target.key === "record" &&
        item.target.recordId &&
        item.sourceCandidateId)
    ) {
      return {
        ...item,
        savedStatus: item.status,
        statusSource: "saved",
      };
    }

    const previousValue = getCurrentTargetValue(
      input.currentProfile,
      input.currentSearchPreferences,
      item.target,
    );
    const draftValue = getCurrentTargetValue(
      input.draftProfile,
      input.draftSearchPreferences,
      item.target,
    );

    if (
      !hasCurrentTargetValue(
        input.draftProfile,
        input.draftSearchPreferences,
        item.target,
      )
    ) {
      return {
        ...item,
        savedStatus: item.status,
        statusSource: "saved",
      };
    }

    const previousSummary = normalizeComparableSummary(
      summarizeValue(previousValue),
    );
    const draftSummary = normalizeComparableSummary(summarizeValue(draftValue));

    if (!draftSummary || previousSummary === draftSummary) {
      return {
        ...item,
        savedStatus: item.status,
        statusSource: "saved",
      };
    }

    // Exact match only: a person who retypes "NICO TURNER" as "Nico Turner"
    // has edited the value. Treating that as a confirmation re-applied the
    // imported spelling on save while the toast said "Saved".
    const proposedExact = normalizeExactSummary(item.proposedValue ?? null);
    const draftExact = normalizeExactSummary(summarizeValue(draftValue));

    return {
      ...item,
      savedStatus: item.status,
      status:
        proposedExact && proposedExact === draftExact ? "confirmed" : "edited",
      statusSource: "draft",
    };
  });
}

export function summarizeSavedSetupReviewValue(
  profile: CandidateProfile,
  preferences: JobSearchPreferences,
  item: ProfileSetupReviewItem,
): string | null {
  // An unlinked suggestion is not a replacement for the entire collection.
  if (item.target.key === "record" && !item.target.recordId) return null;
  return summarizeValue(
    getCurrentTargetValue(profile, preferences, item.target),
  );
}

export {
  getProfileSetupReadinessBlockerLabel,
  getProfileSetupReadinessBlockerStep,
  isReadinessCoveredSetupReviewItem,
  buildProfileSetupReadinessPresentation,
  isProfileSetupPathStepComplete,
  hasProfileSetupStepReadinessBlocker,
} from "./profile-setup-readiness";

export type { ProfileSetupPathStepReadiness } from "./profile-setup-readiness";

export {
  getProfileSetupReviewItemCopy,
  formatReviewStatus,
  formatReviewSeverity,
  getReviewItemEditHint,
  getReviewItemEditActionLabel,
  formatProfileSetupRequiredItemCount,
} from "./review/profile-setup-review-copy";

export {
  isEmptyImportSuggestionItem,
  isBlockingPendingReviewItem,
  isFinishBlockingReviewItem,
  isProfileSetupMissingFieldReviewItem,
  isOptionalPendingReviewItem,
  canConfirmReviewItem,
  canClearReviewItem,
} from "./review/profile-setup-review-status";

export {
  getReviewItemFormRecordId,
  isUnsavedRecordSuggestion,
} from "./review/profile-setup-review-target-value";

export { formatProfileSetupReviewValue } from "./review/profile-setup-review-value-copy";

export type {
  ProfileSetupReviewItem,
  ProfileSetupReviewItemDisplay,
} from "./review/profile-setup-review-types";
