import type { CandidateProfile, JobSearchPreferences } from "@nestor/contracts";
import { savedCurrencyForResumeImport } from "@nestor/contracts";
import type { ProfileSetupReviewItem } from "./profile-setup-review-types";

function hasMeaningfulText(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function isObjectRecord(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getPreferredApplicationLinkUrls(profile: CandidateProfile): string[] {
  return Array.from(
    new Set(
      profile.applicationIdentity.preferredLinkIds.flatMap((linkId) => {
        const url = profile.links.find((entry) => entry.id === linkId)?.url;
        return typeof url === "string" && url.trim().length > 0 ? [url] : [];
      }),
    ),
  );
}

type ReviewRecordTargetFields = Pick<
  ProfileSetupReviewItem,
  "sourceCandidateId" | "target"
>;

export function getSavedRecordCollection(
  profile: CandidateProfile,
  domain: ProfileSetupReviewItem["target"]["domain"],
): readonly { id: string }[] | null {
  switch (domain) {
    case "experience":
      return profile.experiences;
    case "education":
      return profile.education;
    case "certification":
      return profile.certifications;
    case "project":
      return profile.projects;
    case "link":
      return profile.links;
    case "language":
      return profile.spokenLanguages;
    case "proof_point":
      return profile.proofBank;
    default:
      return null;
  }
}

/** Domains whose imported record suggestions get a drafted editor row. */
export function hasDraftedSuggestionRow(
  domain: ProfileSetupReviewItem["target"]["domain"],
): boolean {
  return domain === "experience" || domain === "education";
}

/**
 * The form row an imported record suggestion is drafted in. The editor drafts
 * an unsaved suggestion under its target record id, or under the suggestion's
 * own id when it names no record (`applyReviewCandidates`).
 */
export function getReviewItemFormRecordId(
  item: ReviewRecordTargetFields,
): string | null {
  if (item.target.key !== "record" || !item.sourceCandidateId) {
    return item.target.recordId;
  }
  return item.target.recordId ?? item.sourceCandidateId;
}

/**
 * An imported record that is not in the saved profile: a new role, school or
 * other record waiting for Confirm, not an edit to one the person has. A
 * target record id is not proof the record exists — a replacement import can
 * name a record the person has since removed. Without a profile, only a
 * suggestion that names no record is known to be new.
 */
export function isUnsavedRecordSuggestion(
  item: ReviewRecordTargetFields,
  profile?: CandidateProfile | null,
): boolean {
  if (item.target.key !== "record" || !item.sourceCandidateId) {
    return false;
  }
  if (!item.target.recordId) {
    return true;
  }
  const records = profile
    ? getSavedRecordCollection(profile, item.target.domain)
    : null;
  return records
    ? !records.some((record) => record.id === item.target.recordId)
    : false;
}

export function getCurrentTargetValue(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  target: ProfileSetupReviewItem["target"],
): unknown {
  switch (target.domain) {
    case "identity": {
      if (target.key === "contactPath") {
        return [profile.email ?? "", profile.phone ?? ""].filter((value) =>
          hasMeaningfulText(value),
        );
      }

      return (profile as Record<string, unknown>)[target.key] ?? null;
    }
    case "application_identity":
      if (target.key === "preferredLinkUrls") {
        return getPreferredApplicationLinkUrls(profile);
      }

      return (
        (profile.applicationIdentity as Record<string, unknown>)[target.key] ??
        null
      );
    case "work_eligibility":
      return (
        (profile.workEligibility as Record<string, unknown>)[target.key] ?? null
      );
    case "professional_summary":
      return (
        (profile.professionalSummary as Record<string, unknown>)[target.key] ??
        null
      );
    case "search_preferences":
      if (target.key === "salaryCurrency")
        return savedCurrencyForResumeImport(searchPreferences);
      return (searchPreferences as Record<string, unknown>)[target.key] ?? null;
    case "narrative":
      return (profile.narrative as Record<string, unknown>)[target.key] ?? null;
    case "answer_bank":
      return null;
    default:
      return getCurrentRecordTargetValue(profile, target);
  }
}

export function hasCurrentTargetValue(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  target: ProfileSetupReviewItem["target"],
): boolean {
  const value = getCurrentTargetValue(profile, searchPreferences, target);

  if (typeof value === "string") {
    return hasMeaningfulText(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return true;
  }

  if (Array.isArray(value)) {
    return value.length > 0;
  }

  if (isObjectRecord(value)) {
    return Object.values(value).some((entry) => {
      if (typeof entry === "string") {
        return hasMeaningfulText(entry);
      }

      if (typeof entry === "number" || typeof entry === "boolean") {
        return true;
      }

      return Array.isArray(entry) ? entry.length > 0 : false;
    });
  }

  return false;
}

function getCurrentRecordTargetValue(
  profile: CandidateProfile,
  target: ProfileSetupReviewItem["target"],
): unknown {
  const collection = getSavedRecordCollection(profile, target.domain);
  const record = target.recordId
    ? (collection?.find((entry) => entry.id === target.recordId) ?? null)
    : collection;
  return target.key === "record" || !isObjectRecord(record)
    ? record
    : ((record as Record<string, unknown>)[target.key] ?? null);
}
