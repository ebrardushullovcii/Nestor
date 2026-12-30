import type { CandidateProfile } from "@nestor/contracts";
import type { ProfileSetupReviewItem } from "./profile-setup-review-types";
import { isUnsavedRecordSuggestion } from "./profile-setup-review-target-value";

/**
 * A resume suggestion that suggests nothing: the import found no value for
 * the field. Older imports stored these as review items, which showed an
 * empty card whose Confirm saved nothing. A choice between readings still
 * has something to pick, so it stays.
 */
export function isEmptyImportSuggestionItem(
  item: Pick<ProfileSetupReviewItem, "proposedValue"> &
    Partial<Pick<ProfileSetupReviewItem, "sourceCandidateId">>,
  candidate?: { conflictChoices?: readonly unknown[] | null } | null,
): boolean {
  return (
    Boolean(item.sourceCandidateId) &&
    !item.proposedValue?.trim() &&
    (candidate?.conflictChoices?.length ?? 0) < 2
  );
}

export function isBlockingPendingReviewItem(
  item: Pick<ProfileSetupReviewItem, "severity" | "status">,
): boolean {
  return item.status === "pending" && item.severity !== "optional";
}

export type ProfileSetupFinishGateReviewItem = Pick<
  ProfileSetupReviewItem,
  "severity" | "status"
> &
  Partial<
    Pick<
      ProfileSetupReviewItem,
      | "step"
      | "proposedValue"
      | "sourceCandidateId"
      | "sourceRunId"
      | "sourceSnippet"
      | "target"
    >
  >;

/**
 * Finishing setup is gated only by what setup genuinely requires: a missing
 * required field (the "required setup item" drafts) or a critical pending
 * item. Pending RECOMMENDED imported suggestions still deserve a look, but a
 * person must never be forced back into a step to click Confirm/Dismiss
 * before they can finish; those stay optional to review.
 */
export function isFinishBlockingReviewItem(
  item: ProfileSetupFinishGateReviewItem,
): boolean {
  if (item.status !== "pending") {
    return false;
  }

  if (item.severity === "critical") {
    return true;
  }

  // ADR 0029 requires these answers at Finish. Older review drafts still
  // carry recommended severity, so present the missing answers consistently
  // with the footer without changing persisted review or completed setups.
  if (
    item.target?.domain === "work_eligibility" &&
    (item.target.key === "authorizedWorkCountries" ||
      item.target.key === "requiresVisaSponsorship") &&
    item.sourceCandidateId === null &&
    item.sourceRunId === null &&
    item.proposedValue === null
  ) {
    return true;
  }

  // Finishing needs a name, a way to be contacted, and a job source (ADR
  // 0024). Other recommended fields that the resume did not fill are hints,
  // not gates: they must not stand
  // between a person with a resume and their first search.
  return false;
}

/**
 * Missing-field drafts are required setup work, not imported values waiting
 * for confirmation. Keep this distinction visible anywhere setup counts or
 * describes pending work.
 */
export function isProfileSetupMissingFieldReviewItem(
  item: Pick<
    ProfileSetupReviewItem,
    | "proposedValue"
    | "sourceCandidateId"
    | "sourceRunId"
    | "sourceSnippet"
    | "target"
  >,
): boolean {
  return (
    item.target.recordId === null &&
    item.proposedValue === null &&
    item.sourceCandidateId === null &&
    item.sourceRunId === null &&
    item.sourceSnippet === null
  );
}

export function isOptionalPendingReviewItem(
  item: Pick<ProfileSetupReviewItem, "severity" | "status">,
): boolean {
  return item.status === "pending" && item.severity === "optional";
}

export function canConfirmReviewItem(item: ProfileSetupReviewItem): boolean {
  return item.sourceCandidateId !== null && item.status === "pending";
}

/**
 * `profile` is the saved profile: with it, a suggestion naming a record the
 * person has since removed is treated as the new record it is.
 */
export function canClearReviewItem(
  item: ProfileSetupReviewItem,
  profile?: CandidateProfile | null,
): boolean {
  const { domain, key, recordId } = item.target;
  if (key === "record" && !recordId) return false;
  if (isUnsavedRecordSuggestion(item, profile)) return false;
  return !(domain === "identity" && key === "yearsExperience");
}
