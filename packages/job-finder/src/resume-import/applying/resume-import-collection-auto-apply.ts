import {
  type CandidateProfile,
  type ResumeImportFieldCandidate,
  isFreshStartCandidateProfile,
} from "@nestor/contracts";
import {
  isRecordTarget,
  isListTarget,
  recordFieldText,
} from "../adjudication/resume-import-candidate-targets";
import {
  isObject,
  toCandidateListValues,
  toNarrativeStringArray,
  toStringArray,
} from "../workflow/resume-import-common";
import { candidateOverallConfidence } from "../adjudication/resume-import-candidate-scoring";
import { hasSufficientEvidence } from "../adjudication/resume-import-candidate-scoring";

import {
  isUntouchedFreshStartProfile,
  isEmptyRecordSection,
} from "../saved-profile/resume-import-fresh-profile-state";
import { overlapsNoSavedRole } from "../saved-profile/resume-import-role-overlap";
import {
  scoreExperienceRecordCompleteness,
  scoreEducationRecordCompleteness,
} from "../record-identity/resume-record-identity";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

export function shouldMergeRecordCandidate(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
): boolean {
  if (!isRecordTarget(candidate)) {
    return false;
  }

  if (!isObject(candidate.value)) {
    return false;
  }

  // Roles and schools the person already has are theirs: one the import
  // reads that matches none of them may be a role they merged, split or
  // retitled, so it waits for review instead of landing beside the edited
  // card. A role at a company none of their cards covers for those dates
  // cannot be one of those, so it is added like on a first import.
  // Certificates, links, projects and languages are only ever added (see
  // profile-merge), so a new one can still land on its own.
  if (conflictsWithSavedRecords(profile, candidate, candidate.value))
    return false;

  const overall = candidateOverallConfidence(candidate);

  switch (candidate.target.section) {
    case "experience":
      return shouldMergeExperience(
        profile,
        candidate,
        candidate.value,
        overall,
      );
    case "education":
      return shouldMergeEducation(profile, candidate, candidate.value, overall);
    case "certification": {
      const value = candidate.value;
      const hasName =
        typeof value.name === "string" && value.name.trim().length > 0;
      return hasName && overall >= 0.6 && hasSufficientEvidence(candidate);
    }
    case "link": {
      const value = candidate.value;
      const hasUrl =
        typeof value.url === "string" && value.url.trim().length > 0;
      return hasUrl && overall >= 0.72 && hasSufficientEvidence(candidate);
    }
    case "project": {
      const value = candidate.value;
      const hasName =
        typeof value.name === "string" && value.name.trim().length > 0;
      return hasName && overall >= 0.58 && hasSufficientEvidence(candidate);
    }
    case "language":
      return shouldMergeLanguage(profile, candidate, candidate.value, overall);
    case "proof_point":
      // Proof-bank records wait for the person's review instead of auto-merging.
      return false;
    default:
      return false;
  }
}

export function shouldMergeListCandidate(
  candidate: ResumeImportFieldCandidate,
): boolean {
  if (candidate.target.section === "search_preferences") {
    return false;
  }

  if (
    candidate.target.section === "skill" &&
    candidate.target.key === "record"
  ) {
    return false;
  }

  if (!isListTarget(candidate)) {
    return false;
  }

  const values = toCandidateListValues(candidate);
  if (values.length === 0) {
    return false;
  }

  if (
    candidate.target.section === "skill" &&
    candidate.target.key === "skills" &&
    values.length === 1 &&
    candidate.notes.includes("deterministic_stage_fallback")
  ) {
    return candidateOverallConfidence(candidate) >= 0.82;
  }

  return candidateOverallConfidence(candidate) >= 0.58;
}

export function shouldAutoApplySkillRecordCandidate(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return (
    candidate.target.section === "skill" &&
    candidate.target.key === "record" &&
    typeof candidate.value === "string" &&
    candidate.value.trim().length > 0 &&
    candidateOverallConfidence(candidate) >= 0.82 &&
    hasSufficientEvidence(candidate)
  );
}

function conflictsWithSavedRecords(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
  value: ResumeImportFieldCandidate["value"],
) {
  return (
    (candidate.target.section === "experience" ||
      candidate.target.section === "education") &&
    !isUntouchedFreshStartProfile(profile) &&
    !isEmptyRecordSection(profile, candidate.target.section) &&
    !(
      candidate.target.section === "experience" &&
      overlapsNoSavedRole(profile, value)
    )
  );
}

function shouldMergeExperience(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
  value: Record<string, unknown>,
  overall: number,
) {
  const { hasCompany, hasTitle, hasDates } = experienceIdentityAndDates(value);
  const completeness = scoreExperienceRecordCompleteness(candidate.value);
  const hasSubstantiveDetails =
    (typeof value.summary === "string" && value.summary.trim().length >= 24) ||
    toNarrativeStringArray(value.achievements).length > 0 ||
    toStringArray(value.skills).length > 0;
  const requiredCompleteness = hasDates ? (hasSubstantiveDetails ? 4 : 5) : 3;
  const requiredOverall = hasDates && hasSubstantiveDetails ? 0.68 : 0.72;

  return (
    isFreshStartCandidateProfile(profile) &&
    hasCompany &&
    hasTitle &&
    (hasDates || hasSubstantiveDetails) &&
    completeness >= requiredCompleteness &&
    overall >= requiredOverall &&
    hasSufficientEvidence(candidate)
  );
}

function shouldMergeEducation(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
  value: Record<string, unknown>,
  overall: number,
) {
  const hasSchool =
    typeof value.schoolName === "string" && value.schoolName.trim().length > 0;
  const hasDegree =
    typeof value.degree === "string" && value.degree.trim().length > 0;
  const hasField =
    typeof value.fieldOfStudy === "string" &&
    value.fieldOfStudy.trim().length > 0;
  const completeness = scoreEducationRecordCompleteness(candidate.value);

  return (
    isFreshStartCandidateProfile(profile) &&
    hasSchool &&
    (hasDegree || hasField) &&
    completeness >= 2 &&
    overall >= 0.62 &&
    hasSufficientEvidence(candidate)
  );
}

function shouldMergeLanguage(
  profile: CandidateProfile,
  candidate: ResumeImportFieldCandidate,
  value: Record<string, unknown>,
  overall: number,
) {
  const language = recordFieldText(value, "language");
  const wouldUnsetPreference =
    value.interviewPreference === false &&
    profile.spokenLanguages.some(
      (saved) =>
        normalizeText(saved.language) === language && saved.interviewPreference,
    );
  return Boolean(
    language &&
    !wouldUnsetPreference &&
    overall >= 0.7 &&
    hasSufficientEvidence(candidate),
  );
}

function experienceIdentityAndDates(value: Record<string, unknown>) {
  const hasCompany =
    typeof value.companyName === "string" &&
    value.companyName.trim().length > 0;
  const hasTitle =
    typeof value.title === "string" && value.title.trim().length > 0;
  const hasDates =
    (typeof value.startDate === "string" &&
      value.startDate.trim().length > 0) ||
    (typeof value.endDate === "string" && value.endDate.trim().length > 0) ||
    value.isCurrent === true;
  return { hasCompany, hasTitle, hasDates };
}
