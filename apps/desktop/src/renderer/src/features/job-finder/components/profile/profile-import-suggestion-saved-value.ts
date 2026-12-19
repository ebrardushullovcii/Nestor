import {
  savedCurrencyForResumeImport,
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import { formatProfileSetupReviewValue } from "./setup/profile-setup-screen-helpers";

/** Shown when the profile has nothing for the field yet. */
export const NOTHING_SAVED_YET = "Nothing saved yet.";

function readOwn(source: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(source, key)
    ? (source as Record<string, unknown>)[key]
    : undefined;
}

function comparableText(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function comparableUrl(value: unknown): string {
  return comparableText(value)
    .replace(/^[a-z][a-z0-9+.-]*:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/\/+$/u, "");
}

function candidateField(
  candidate: ResumeImportFieldCandidateSummary,
  key: string,
): unknown {
  const value = candidate.value;
  return value && typeof value === "object" && !Array.isArray(value)
    ? readOwn(value, key)
    : undefined;
}

function savedRecord(
  candidate: ResumeImportFieldCandidateSummary,
  profile: CandidateProfile,
): unknown {
  const { section, recordId } = candidate.target;
  const byIdOr = <T extends { id: string }>(
    records: readonly T[],
    matches: (record: T) => boolean,
  ) =>
    records.find((record) => record.id === recordId) ?? records.find(matches);
  switch (section) {
    case "project": {
      const name = comparableText(candidateField(candidate, "name"));
      return byIdOr(
        profile.projects,
        (record) => Boolean(name) && comparableText(record.name) === name,
      );
    }
    case "link": {
      const url = comparableUrl(candidateField(candidate, "url"));
      return byIdOr(
        profile.links,
        (record) => Boolean(url) && comparableUrl(record.url) === url,
      );
    }
    case "language": {
      const language = comparableText(candidateField(candidate, "language"));
      return byIdOr(
        profile.spokenLanguages,
        (record) =>
          Boolean(language) && comparableText(record.language) === language,
      );
    }
    case "certification": {
      const name = comparableText(candidateField(candidate, "name"));
      return byIdOr(
        profile.certifications,
        (record) => Boolean(name) && comparableText(record.name) === name,
      );
    }
    default:
      return undefined;
  }
}

function savedFieldValue(
  candidate: ResumeImportFieldCandidateSummary,
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
): unknown {
  const { section, key } = candidate.target;
  switch (section) {
    case "identity":
    case "contact":
    case "location":
      return readOwn(profile, key);
    case "skill":
      return key === "skills" ? profile.skills : readOwn(profile, key);
    case "search_preferences":
      if (key === "salaryCurrency") {
        return savedCurrencyForResumeImport(searchPreferences);
      }
      if (key === "compensation") {
        const { minimum, maximum, currency } = searchPreferences.compensation;
        return minimum === null && maximum === null && currency === null
          ? null
          : { minimum, maximum, currency };
      }
      return readOwn(searchPreferences, key);
    case "work_eligibility":
      return readOwn(profile.workEligibility, key);
    case "application_identity":
      return readOwn(profile.applicationIdentity, key);
    case "narrative":
      return readOwn(profile.narrative, key);
    case "project":
    case "link":
    case "language":
    case "certification":
      return savedRecord(candidate, profile);
    default:
      return undefined;
  }
}

/**
 * What the profile holds now for the field a resume suggestion would change,
 * so each review card can show "Currently saved" next to the suggestion.
 * Null where the card has no saved counterpart to show (experience and
 * education are compared by the caller, record by record).
 */
export function getSavedValueForImportSuggestion(
  candidate: ResumeImportFieldCandidateSummary,
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
): string | null {
  const { section } = candidate.target;
  if (
    section === "experience" ||
    section === "education" ||
    section === "answer_bank" ||
    section === "proof_point"
  ) {
    return null;
  }
  const saved = savedFieldValue(candidate, profile, searchPreferences);
  if (saved && typeof saved === "object" && !Array.isArray(saved)) {
    return (
      formatProfileSetupReviewValue({ ...saved, isDraft: null }) ??
      NOTHING_SAVED_YET
    );
  }
  return formatProfileSetupReviewValue(saved) ?? NOTHING_SAVED_YET;
}
