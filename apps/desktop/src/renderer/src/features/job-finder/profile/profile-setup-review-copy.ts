import type { CandidateProfile } from "@nestor/contracts";
import type { ProfileSetupReviewItem } from "./profile-setup-review-types";
import {
  hasDraftedSuggestionRow,
  isUnsavedRecordSuggestion,
} from "./profile-setup-review-target-value";

/**
 * Reasons stored with older review items, in the system's words rather than
 * the person's. Items saved before the rewording still carry them, so they
 * are shown in the current wording.
 */
const LEGACY_IMPORT_REVIEW_REASONS: Readonly<Record<string, string>> = {
  "Imported profile details need confirmation before discovery, resumes, and applications rely on them everywhere.":
    "Found in your resume — confirm if this matches your profile.",
  "Targeting details need review so discovery avoids generic or mismatched searches.":
    "Found in your resume — check if you want to use this for job searches.",
  "This imported suggestion should be reviewed before setup is complete.":
    "Found in your resume — check it before saving.",
};

export function getProfileSetupReviewItemCopy(
  item: Pick<ProfileSetupReviewItem, "label" | "reason" | "target"> &
    Partial<Pick<ProfileSetupReviewItem, "sourceCandidateId">>,
): { label: string; reason: string } {
  const reason = LEGACY_IMPORT_REVIEW_REASONS[item.reason];
  if (reason) {
    return getProfileSetupReviewItemCopy({ ...item, reason });
  }
  // The control is called Hours (the person's word for part-time or full
  // time); a suggestion for it says the same, so card and field match.
  if (
    item.target.domain === "search_preferences" &&
    item.target.key === "employmentTypes" &&
    item.label !== "Hours"
  ) {
    return getProfileSetupReviewItemCopy({ ...item, label: "Hours" });
  }
  if (item.target.domain === "work_eligibility") {
    if (item.sourceCandidateId) {
      return { label: item.label, reason: item.reason };
    }
    if (
      item.target.key === "authorizedWorkCountries" ||
      item.target.key === "requiresVisaSponsorship"
    ) {
      return {
        label: "Work eligibility",
        reason:
          "Answer where you can work and whether you need visa sponsorship before finishing setup. Nothing is inferred from where you live.",
      };
    }
    return {
      label: "Work details",
      reason:
        "Optional. Relocation, travel, and remote eligibility help matching and applications. Leave anything you do not know as Not set; nothing here is guessed.",
    };
  }

  return { label: item.label, reason: item.reason };
}

export function formatProfileSetupRequiredItemCount(count: number): string {
  return `${count} required setup item${count === 1 ? "" : "s"}`;
}

export function formatReviewStatus(
  status: ProfileSetupReviewItem["status"],
): string {
  return status.replace("_", " ");
}

export function formatReviewSeverity(
  severity: ProfileSetupReviewItem["severity"],
): string {
  return severity === "critical"
    ? "Critical"
    : severity === "recommended"
      ? "Recommended"
      : "Optional";
}

export function badgeVariantForSeverity(
  severity: ProfileSetupReviewItem["severity"],
): "destructive" | "status" | "outline" {
  if (severity === "critical") {
    return "destructive";
  }

  return severity === "recommended" ? "status" : "outline";
}

export function getReviewItemEditHint(
  item: ProfileSetupReviewItem,
  profile?: CandidateProfile | null,
): string | null {
  if (item.target.domain === "experience") {
    if (
      item.target.key === "record" &&
      (!item.target.recordId || isUnsavedRecordSuggestion(item, profile))
    ) {
      return item.sourceCandidateId
        ? "Compare this suggestion with Work history. If the role is already there, edit the saved role or dismiss this suggestion."
        : "Add a role in Work history. You can fill in the dates and location there.";
    }

    return item.target.key === "workMode"
      ? "Use the role's Work mode field in Work history to choose Remote, Hybrid, or Onsite."
      : "Edit the saved role in Work history.";
  }

  if (
    item.target.domain === "search_preferences" ||
    item.target.domain === "work_eligibility"
  ) {
    return "Edit this in the Job targets step — preferences say what you want, work details say what you can accept.";
  }

  if (
    item.target.domain === "identity" &&
    item.target.key === "currentLocation"
  ) {
    return "Edit this in Basics. Displayed location is the location shown on your profile and generated resumes, not your remote-job preference.";
  }

  return null;
}

export function getReviewItemEditActionLabel(
  item: Pick<ProfileSetupReviewItem, "target"> &
    Partial<Pick<ProfileSetupReviewItem, "sourceCandidateId">>,
  profile?: CandidateProfile | null,
): string {
  const suggestion = {
    target: item.target,
    sourceCandidateId: item.sourceCandidateId ?? null,
  };
  // A suggested record is not saved yet: editing it is how the person
  // corrects it before it is added, not an edit to a role they have.
  if (
    hasDraftedSuggestionRow(item.target.domain) &&
    isUnsavedRecordSuggestion(suggestion, profile)
  ) {
    return "Edit before adding";
  }
  return item.target.domain === "experience" &&
    item.target.key === "record" &&
    !item.target.recordId
    ? "Add a role"
    : "Edit this";
}
