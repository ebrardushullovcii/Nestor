import { hasSufficientEvidence } from "../adjudication/resume-import-candidate-scoring";
import {
  type ResumeImportFieldCandidate,
  type CandidateProfile,
  type JobSearchPreferences,
  isFreshStartCandidateProfile,
} from "@nestor/contracts";
import {
  recommendationForCandidate,
  candidateOverallConfidence,
  isDocumentTextCandidate,
} from "../adjudication/resume-import-candidate-scoring";
import {
  existingScalarValueForCandidate,
  isPlaceholderScalarValue,
  isEmptyWorkEligibilityValue,
} from "../saved-profile/resume-import-saved-scalar-values";
import {
  scalarValueConflictsWithWorkspace,
  parseYearsExperienceValue,
} from "../workflow/resume-import-scalar-matching";
import { isUntouchedFreshStartProfile } from "../saved-profile/resume-import-fresh-profile-state";
import { isLikelyPersonName as isLikelyPersonNameFromIdentity } from "../resume-identity";
import {
  isRecordTarget,
  isListTarget,
} from "../adjudication/resume-import-candidate-targets";

function isAutoApplyLiteralField(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return [
    "firstName",
    "middleName",
    "lastName",
    "fullName",
    "email",
    "secondaryEmail",
    "phone",
    "backupPhone",
    "linkedinUrl",
    "githubUrl",
    "portfolioUrl",
    "personalWebsiteUrl",
    "currentLocation",
    "preferredEmail",
    "preferredPhone",
  ].includes(candidate.target.key);
}

function isLikelyPersonNamePart(value: string): boolean {
  const trimmed = value.trim();

  return (
    trimmed.length > 0 &&
    /^\p{Lu}[\p{L}\p{M}.'’ʼ-]*$/u.test(trimmed) &&
    !/\b(?:senior|junior|staff|principal|lead|head|chief|associate|intern|engineer|developer|designer|manager|director|analyst|consultant|specialist|architect|technical|product|platform|frontend|front[- ]end|backend|back[- ]end|full[- ]stack)\b/iu.test(
      trimmed,
    )
  );
}

function shouldAutoApplyPlaceholderReplacement(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
): boolean {
  if (!isFreshStartCandidateProfile(profile)) {
    return false;
  }

  const recommendation = recommendationForCandidate(candidate);

  if (recommendation === "abstain") {
    return false;
  }

  const placeholderReviewBypassKey = `${candidate.target.section}.${candidate.target.key}`;
  const canBypassNeedsReviewForFreshStart =
    recommendation === "auto_apply" ||
    placeholderReviewBypassKey === "identity.headline" ||
    placeholderReviewBypassKey === "identity.summary" ||
    placeholderReviewBypassKey === "identity.yearsExperience";

  if (!canBypassNeedsReviewForFreshStart) {
    return false;
  }

  const currentValue = existingScalarValueForCandidate(
    profile,
    searchPreferences,
    candidate,
  );

  if (!isPlaceholderScalarValue(profile, candidate, currentValue)) {
    return false;
  }

  if (!hasSufficientEvidence(candidate)) {
    return false;
  }

  const overall = candidateOverallConfidence(candidate);

  return passesPlaceholderConfidence(
    placeholderReviewBypassKey,
    candidate,
    overall,
  );
}

function canAutoApplyDespiteWorkspaceConflict(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
): boolean {
  if (
    !scalarValueConflictsWithWorkspace(profile, searchPreferences, candidate)
  ) {
    return true;
  }

  // A literal the resume states (an email, a phone) may replace a stored
  // value only on a profile nobody has touched yet. Importing again used to
  // put the resume's old email back over the one the person had just
  // changed; now the difference waits for review, as the import promises.
  return (
    isUntouchedFreshStartProfile(profile) &&
    isDocumentTextCandidate(candidate) &&
    isAutoApplyLiteralField(candidate) &&
    hasSufficientEvidence(candidate)
  );
}

export function isLikelyPersonName(value: string): boolean {
  return isLikelyPersonNameFromIdentity(value);
}

export function isStrongLiteralIdentityCandidate(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return (
    isDocumentTextCandidate(candidate) &&
    candidate.target.section === "identity" &&
    candidate.target.key === "fullName" &&
    typeof candidate.value === "string" &&
    isLikelyPersonName(candidate.value) &&
    hasSufficientEvidence(candidate) &&
    candidateOverallConfidence(candidate) >= 0.82
  );
}

function isLikelyLocationValue(value: string): boolean {
  const cleaned = value
    .trim()
    .replace(/^Address:\s*/i, "")
    .replace(/\s*\([^)]*\)\s*$/u, "")
    .trim();

  if (!cleaned || cleaned.length > 80) {
    return false;
  }

  if (/[@]|https?:\/\//i.test(cleaned)) {
    return false;
  }

  if (/[.!?]/.test(cleaned)) {
    return false;
  }

  if (
    /\b(recently|decided|return|passion|experience|building|driven|improving)\b/i.test(
      cleaned,
    )
  ) {
    return false;
  }

  return (
    /^\p{L}[\p{L}\p{M}\s.'-]+,\s*\p{L}[\p{L}\p{M}\s.'-]+(?:,\s*\p{L}[\p{L}\p{M}\s.'-]+)?$/u.test(
      cleaned,
    ) ||
    /^\p{L}[\p{L}\p{M}\s.'-]+,\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?$/u.test(
      cleaned,
    ) ||
    /^\p{L}[\p{L}\p{M}\s.'-]+\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?$/u.test(cleaned)
  );
}

export function shouldAutoApply(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
): boolean {
  if (candidate.resolutionReason === "grounded_completeness_suggestion")
    return false;
  if (
    shouldAutoApplyPlaceholderReplacement(profile, searchPreferences, candidate)
  ) {
    return true;
  }

  // A sentence the resume states outright fills an empty eligibility answer.
  // It never replaces one the person saved; that difference waits for review.
  if (candidate.target.section === "work_eligibility") {
    return (
      isDocumentTextCandidate(candidate) &&
      hasSufficientEvidence(candidate) &&
      isEmptyWorkEligibilityValue(
        existingScalarValueForCandidate(profile, searchPreferences, candidate),
      )
    );
  }

  if (candidate.target.section === "narrative") {
    return false;
  }

  if (candidate.target.section === "proof_point") {
    return false;
  }

  if (candidate.target.section === "answer_bank") {
    return false;
  }

  if (
    candidate.target.section === "application_identity" &&
    candidate.target.key === "preferredLinkUrls"
  ) {
    return false;
  }

  if (recommendationForCandidate(candidate) !== "auto_apply") {
    return false;
  }

  if (!hasSufficientEvidence(candidate)) {
    return false;
  }

  if (
    !canAutoApplyDespiteWorkspaceConflict(profile, searchPreferences, candidate)
  ) {
    return false;
  }

  if (isRecordTarget(candidate) || isListTarget(candidate)) {
    return false;
  }

  return shouldAutoApplyLiteral(candidate);
}

function passesPlaceholderConfidence(
  placeholderReviewBypassKey: string,
  candidate: ResumeImportFieldCandidate,
  overall: number,
) {
  switch (placeholderReviewBypassKey) {
    case "identity.firstName":
    case "identity.middleName":
    case "identity.lastName":
      return (
        typeof candidate.value === "string" &&
        isLikelyPersonNamePart(candidate.value) &&
        overall >= 0.8
      );
    case "identity.fullName":
      return (
        typeof candidate.value === "string" &&
        isLikelyPersonName(candidate.value) &&
        overall >= 0.82
      );
    case "identity.headline": {
      return isConfidentHeadline(candidate, overall);
    }
    case "identity.summary":
      return (
        typeof candidate.value === "string" &&
        candidate.value.trim().length >= 48 &&
        overall >= 0.74
      );
    case "identity.yearsExperience":
      return (
        parseYearsExperienceValue(candidate.value) !== null && overall >= 0.75
      );
    case "location.currentLocation":
      return (
        typeof candidate.value === "string" &&
        isLikelyLocationValue(candidate.value) &&
        overall >= 0.75
      );
    default:
      return false;
  }
}

function shouldAutoApplyLiteral(candidate: ResumeImportFieldCandidate) {
  if (isAutoApplyLiteralField(candidate)) {
    switch (candidate.target.key) {
      case "fullName":
        return (
          typeof candidate.value === "string" &&
          isLikelyPersonName(candidate.value) &&
          candidateOverallConfidence(candidate) >= 0.82
        );
      case "currentLocation":
        return (
          typeof candidate.value === "string" &&
          isLikelyLocationValue(candidate.value) &&
          candidateOverallConfidence(candidate) >= 0.8
        );
      default:
        return candidateOverallConfidence(candidate) >= 0.82;
    }
  }

  return false;
}

function isConfidentHeadline(
  candidate: ResumeImportFieldCandidate,
  overall: number,
) {
  if (typeof candidate.value !== "string") {
    return false;
  }

  const trimmed = candidate.value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 72 &&
    trimmed.split(/\s+/).length <= 10 &&
    !/[@]|https?:\/\//i.test(trimmed) &&
    overall >= 0.75
  );
}
