import { normalizedStringValuesMatch } from "./resume-import-list-comparison";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import {
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeImportFieldCandidate,
  normalizeProofEntityName,
  type CandidateExperience,
} from "@nestor/contracts";
import {
  toCandidateListValues,
  isObject,
  toStringArray,
  toNarrativeStringArray,
  sameProofPoint,
} from "../workflow/resume-import-common";
import {
  canonicalizeRecordDateText,
  areEquivalentExperienceRecords,
  areEquivalentEducationRecords,
} from "../record-identity/resume-record-identity";
import { recordFieldText } from "../adjudication/resume-import-candidate-targets";
import {
  linkRecordUrl,
  savedProjectUrls,
} from "./resume-import-duplicate-links";
import { savedProfileLinkUrls } from "./resume-import-link-comparison";
import { isSchoolOnlyEducationCandidate } from "./resume-import-record-siblings";
import { scalarValueMatchesWorkspace } from "../workflow/resume-import-scalar-matching";

function listCandidateMatchesWorkspace(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
): boolean {
  const values = toCandidateListValues(candidate);
  if (values.length === 0) {
    return false;
  }

  switch (`${candidate.target.section}.${candidate.target.key}`) {
    case "search_preferences.targetRoles":
      return (
        normalizedStringValuesMatch(values, profile.targetRoles) &&
        normalizedStringValuesMatch(values, searchPreferences.targetRoles)
      );
    case "search_preferences.locations":
      return (
        normalizedStringValuesMatch(values, profile.locations) &&
        normalizedStringValuesMatch(values, searchPreferences.locations)
      );
    case "search_preferences.workModes":
      return normalizedStringValuesMatch(values, searchPreferences.workModes);
    case "skill.skills":
    case "skill.record":
      return normalizedStringValuesMatch(values, profile.skills);
    case "skill.skillGroups.coreSkills":
      return normalizedStringValuesMatch(
        values,
        profile.skillGroups.coreSkills,
      );
    case "skill.skillGroups.tools":
      return normalizedStringValuesMatch(values, profile.skillGroups.tools);
    case "skill.skillGroups.languagesAndFrameworks":
      return normalizedStringValuesMatch(
        values,
        profile.skillGroups.languagesAndFrameworks,
      );
    case "skill.skillGroups.softSkills":
      return normalizedStringValuesMatch(
        values,
        profile.skillGroups.softSkills,
      );
    case "skill.skillGroups.highlightedSkills":
      return normalizedStringValuesMatch(
        values,
        profile.skillGroups.highlightedSkills,
      );
    default:
      return false;
  }
}

// Record identity means the same role or school, not the same saved facts.
// An import may omit saved details, but new or changed details need review.
export function recordDetailsAlreadySaved(
  saved: Record<string, unknown>,
  incoming: ResumeImportFieldCandidate["value"],
): boolean {
  if (!isObject(incoming)) return false;
  return Object.entries(incoming).every(([key, value]) => {
    if (key === "id" || key === "isDraft" || value === null) return true;
    if (Array.isArray(value)) {
      if (key === "projectIds" || key === "linkIds") {
        const savedExactIds = new Set(
          toStringArray(saved[key])
            .map((item) => item.trim())
            .filter(Boolean),
        );
        return toStringArray(value).every((item) =>
          savedExactIds.has(item.trim()),
        );
      }
      const savedValues = new Set(toStringArray(saved[key]).map(normalizeText));
      return toStringArray(value).every((item) =>
        savedValues.has(normalizeText(item)),
      );
    }
    if (typeof value === "string") {
      return savedRecordStringMatches(saved, key, value);
    }
    // False is the normalized default when a resume does not say ongoing.
    // A stated end date is compared above; explicit ongoing status matters.
    if (key === "isCurrent") return value !== true || saved[key] === true;
    return value === saved[key];
  });
}

function languageCandidateMatchesWorkspace(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
): boolean {
  if (profile.spokenLanguages.length === 0) {
    return false;
  }

  if (isObject(candidate.value)) {
    const language = recordFieldText(candidate.value, "language");
    if (!language) {
      return false;
    }
    return profile.spokenLanguages.some(
      (saved) =>
        normalizeText(saved.language) === language &&
        recordDetailsAlreadySaved(saved, candidate.value),
    );
  }

  const rawEntries = toStringArray(candidate.value).flatMap((entry) =>
    entry
      .split(/[,;/]+/u)
      .map((part) => normalizeText(part.replace(/\([^)]*\)/gu, "").trim()))
      .filter(Boolean),
  );
  if (rawEntries.length === 0) {
    return false;
  }
  const savedLanguages = new Set(
    profile.spokenLanguages
      .map((entry) => normalizeText(entry.language))
      .filter(Boolean),
  );
  return rawEntries.every((entry) => savedLanguages.has(entry));
}

function linkCandidateMatchesWorkspace(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
): boolean {
  const normalizedUrl = linkRecordUrl(candidate);
  return Boolean(
    normalizedUrl &&
    (savedProfileLinkUrls(profile).has(normalizedUrl) ||
      savedProjectUrls(profile).has(normalizedUrl)),
  );
}

export function recordCandidateMatchesWorkspace(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
  experiences: readonly CandidateExperience[] = profile.experiences,
): boolean {
  if (candidate.target.section === "experience") {
    const incoming = candidate.value;
    if (!isObject(incoming)) return false;
    return profile.experiences.some((record) => {
      if (!recordDetailsAlreadySaved(record, incoming)) return false;
      if (areEquivalentExperienceRecords(record, incoming)) return true;

      // The text and page readers can return the same undated role in
      // different stages. Compare the facts in both directions so a second
      // stint or a more detailed reading still reaches review.
      return Boolean(
        !record.startDate &&
        !record.endDate &&
        recordFieldText(incoming, "companyName") &&
        recordFieldText(incoming, "title") &&
        recordDetailsAlreadySaved(incoming, record),
      );
    });
  }

  if (candidate.target.section === "education") {
    if (isSchoolOnlyEducationCandidate(candidate)) {
      return (
        profile.education.filter(
          (record) =>
            recordFieldText(record, "schoolName") ===
            recordFieldText(candidate.value, "schoolName"),
        ).length === 1
      );
    }
    return profile.education.some(
      (record) =>
        areEquivalentEducationRecords(record, candidate.value) &&
        recordDetailsAlreadySaved(record, candidate.value),
    );
  }

  if (candidate.target.section === "language") {
    return languageCandidateMatchesWorkspace(profile, candidate);
  }

  if (candidate.target.section === "link") {
    return linkCandidateMatchesWorkspace(profile, candidate);
  }

  if (candidate.target.section === "proof_point") {
    return profile.proofBank.some(
      (saved) =>
        sameProofPoint(saved, candidate.value, experiences) &&
        recordDetailsAlreadySaved(saved, candidate.value),
    );
  }

  if (candidate.target.section === "certification") {
    const name = recordFieldText(candidate.value, "name");
    return Boolean(
      name &&
      profile.certifications.some(
        (record) =>
          normalizeText(record.name ?? "") === name &&
          recordDetailsAlreadySaved(record, candidate.value),
      ),
    );
  }

  if (candidate.target.section === "project") {
    const name = recordFieldText(candidate.value, "name");
    return Boolean(
      name &&
      profile.projects.some(
        (record) =>
          normalizeText(record.name ?? "") === name &&
          recordDetailsAlreadySaved(record, candidate.value),
      ),
    );
  }

  return false;
}

export function candidateMatchesWorkspace(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
  experiences: readonly CandidateExperience[] = profile.experiences,
): boolean {
  return (
    scalarValueMatchesWorkspace(profile, searchPreferences, candidate) ||
    listCandidateMatchesWorkspace(profile, searchPreferences, candidate) ||
    recordCandidateMatchesWorkspace(profile, candidate, experiences)
  );
}

function savedRecordStringMatches(
  saved: Record<string, unknown>,
  key: string,
  value: string,
) {
  if (!value.trim()) return true;
  if (key === "experienceId") {
    return (
      value.trim() === (typeof saved[key] === "string" ? saved[key].trim() : "")
    );
  }
  if (
    key === "summary" &&
    toNarrativeStringArray(saved.achievements).some(
      (achievement) => normalizeText(achievement) === normalizeText(value),
    )
  )
    return true;
  if (key === "startDate" || key === "endDate") {
    return (
      canonicalizeRecordDateText(value) ===
      canonicalizeRecordDateText(saved[key])
    );
  }
  if (key === "employerName" || key === "companyName" || key === "roleTitle") {
    return (
      normalizeProofEntityName(value) ===
      normalizeProofEntityName(typeof saved[key] === "string" ? saved[key] : "")
    );
  }
  return (
    normalizeText(value) ===
    normalizeText(typeof saved[key] === "string" ? saved[key] : "")
  );
}
