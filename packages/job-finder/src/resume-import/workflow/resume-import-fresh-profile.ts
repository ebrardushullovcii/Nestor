import {
  type ResumeImportFieldCandidate,
  type ResumeDocumentBundle,
  type CandidateProfile,
  type JobSearchPreferences,
  ResumeImportFieldCandidateSchema,
  isFreshStartCandidateProfile,
} from "@nestor/contracts";
import { isUntouchedFreshStartProfile } from "../saved-profile/resume-import-fresh-profile-state";
import { candidateOverallConfidence } from "../adjudication/resume-import-candidate-scoring";
import {
  isRecordTarget,
  isListTarget,
} from "../adjudication/resume-import-candidate-targets";
import { hasSufficientEvidence } from "../adjudication/resume-import-candidate-scoring";
import { isLikelyPersonName } from "../applying/resume-import-scalar-auto-apply";
import { shouldAutoApplySkillRecordCandidate } from "../applying/resume-import-collection-auto-apply";
import {
  existingScalarValueForCandidate,
  isPlaceholderScalarValue,
} from "../saved-profile/resume-import-saved-scalar-values";
import { scalarValueConflictsWithWorkspace } from "./resume-import-scalar-matching";
import { deriveResumeNameParts } from "../resume-identity";
import { normalizeText } from "../../shared/job-finder-text-and-ids";
import { applyCandidateResolution } from "../adjudication/resume-import-candidate-resolution";

// Form answers and preferred contact details stay suggestions even into an
// empty profile: screener answers are answered in Needs you, not silently
// pre-filled from a resume. Narrative and proof points are profile content
// the import is meant to build, so they fill like everything else.
const SHARED_MEMORY_SECTIONS = new Set(["answer_bank", "application_identity"]);

function hasTrustworthyVisualEvidence(
  candidate: ResumeImportFieldCandidate,
  bundle?: ResumeDocumentBundle,
): boolean {
  const evidence = candidate.visualEvidence ?? [];
  const confidence = candidate.confidenceBreakdown;
  return (
    candidate.sourceKind === "vision_omni" &&
    bundle !== undefined &&
    candidate.sourceBlockIds.length === 0 &&
    candidate.confidence >= 0.9 &&
    candidate.alternatives.length === 0 &&
    !candidate.notes.some((note) =>
      /\b(?:inferred|inference|derived|assumed|estimated|uncertain|guessed|ambiguous)\b/i.test(
        note,
      ),
    ) &&
    confidence?.recommendation !== "abstain" &&
    (confidence?.normalizationRisk ?? 0) <= 0.2 &&
    (confidence?.conflictRisk ?? 0) <= 0.2 &&
    evidence.length > 0 &&
    evidence.every(
      (reference) =>
        reference.branch === "vision" &&
        reference.sourceFileKind === bundle.sourceFileKind &&
        bundle.pages.some((page) => page.pageNumber === reference.pageNumber) &&
        (reference.confidence ?? 0) >= 0.9 &&
        reference.uncertaintyNotes.length === 0 &&
        Boolean(reference.regionHint?.trim()) &&
        (reference.sourceFileKind !== "pdf" || (reference.pageNumber ?? 0) > 0),
    )
  );
}

/**
 * Importing into an empty profile fills it. The review-first policy above
 * exists to protect values the person already typed; on a fresh profile there
 * is nothing to protect, and asking someone to confirm forty rows of their
 * own resume one by one is the friction the import was meant to remove. The
 * winner of every group is applied, the person edits what is wrong on the
 * form, and only shared-memory suggestions and identity mismatches still
 * wait. The same applies to a scalar whose stored value is still empty.
 */
export function promoteImportCandidatesIntoEmptyProfile(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidates: readonly ResumeImportFieldCandidate[],
  bundle?: ResumeDocumentBundle,
): ResumeImportFieldCandidate[] {
  const freshStart = isUntouchedFreshStartProfile(profile);
  const emptySections = new Set<string>(
    (
      [
        ["experience", profile.experiences.length],
        ["education", profile.education.length],
        ["certification", profile.certifications.length],
        ["link", profile.links.length],
        ["project", profile.projects.length],
        ["language", profile.spokenLanguages.length],
        ["proof_point", profile.proofBank.length],
      ] as const
    )
      .filter(([, count]) => count === 0)
      .map(([section]) => section),
  );
  const resolvedAt = new Date().toISOString();

  return candidates.map((candidate) => {
    if (candidate.resolutionReason === "grounded_completeness_suggestion")
      return candidate;
    // The composite score measures native parser/text-block quality, which is
    // low for a scanned PDF even when the visual pass reads it clearly. Such
    // evidence may fill missing fields without changing the saved score or
    // making an uncertain/conflicting scan eligible for automatic import.
    const trustworthyVisualEvidence = hasTrustworthyVisualEvidence(
      candidate,
      bundle,
    );
    if (requiresReviewBeforePromotion(candidate, trustworthyVisualEvidence))
      return candidate;
    const isRecord = isRecordTarget(candidate);
    const existingIsEmpty = hasEmptySavedScalar(
      profile,
      searchPreferences,
      candidate,
    );
    // Search-preference lists replace the stored list when applied, so on
    // a profile in use they only fill an empty list and never replace
    // roles the person saved. A fresh-start import builds targeting from
    // the resume, defaults included. Skill lists union-merge and may
    // always top up.
    const replacesExistingList =
      isListTarget(candidate) &&
      candidate.target.section === "search_preferences";
    const eligible = isRecord
      ? freshStart || emptySections.has(candidate.target.section)
      : replacesExistingList
        ? freshStart || existingIsEmpty
        : freshStart || isListTarget(candidate) || existingIsEmpty;
    if (
      promotionWouldReplaceSavedValues(
        { profile, searchPreferences },
        candidate,
        { isRecord, existingIsEmpty, eligible, trustworthyVisualEvidence },
      )
    )
      return candidate;
    return ResumeImportFieldCandidateSchema.parse({
      ...candidate,
      resolution: "auto_applied",
      resolutionReason: "applied_into_empty_profile",
      resolvedAt,
    });
  });
}

export function resolveRedundantFreshStartNamePartCandidates(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidates: readonly ResumeImportFieldCandidate[],
): ResumeImportFieldCandidate[] {
  if (!isFreshStartCandidateProfile(profile)) {
    return [...candidates];
  }

  const autoAppliedFullName = candidates.find(
    (candidate) =>
      candidate.target.section === "identity" &&
      candidate.target.key === "fullName" &&
      candidate.resolution === "auto_applied" &&
      typeof candidate.value === "string" &&
      isLikelyPersonName(candidate.value),
  );

  if (!autoAppliedFullName || typeof autoAppliedFullName.value !== "string") {
    return [...candidates];
  }

  const appliedPart = (key: "firstName" | "lastName") => {
    const value = candidates.find(
      (candidate) =>
        candidate.target.section === "identity" &&
        candidate.target.key === key &&
        candidate.resolution === "auto_applied",
    )?.value;
    return typeof value === "string" ? value : null;
  };
  const derivedNameParts = deriveResumeNameParts(autoAppliedFullName.value, {
    firstName: appliedPart("firstName"),
    lastName: appliedPart("lastName"),
  });

  return candidates.map((candidate) => {
    if (
      candidate.resolution !== "needs_review" ||
      candidate.target.section !== "identity" ||
      typeof candidate.value !== "string"
    ) {
      return candidate;
    }

    const expectedValue = (() => {
      switch (candidate.target.key) {
        case "firstName":
          return derivedNameParts.firstName;
        case "middleName":
          return derivedNameParts.middleName;
        case "lastName":
          return derivedNameParts.lastName;
        default:
          return null;
      }
    })();

    if (
      !expectedValue ||
      normalizeText(candidate.value) !== normalizeText(expectedValue)
    ) {
      return candidate;
    }

    return applyCandidateResolution(
      { profile, searchPreferences },
      candidate,
      "rejected",
    );
  });
}

function requiresReviewBeforePromotion(
  candidate: ResumeImportFieldCandidate,
  trustworthyVisualEvidence: boolean,
) {
  // No block-evidence requirement for scalar and list fills: inferred
  // values (a headline, a summary, target roles) have no source block by
  // nature, and one wrong block id from the model used to veto the fill
  // entirely. Promotion only writes into empty fields, so the person
  // edits what's wrong on the form instead of confirming their own
  // resume field by field. Record candidates still need evidence: an
  // unevidenced record applied through a merge path can write nothing
  // and silently swallow the suggestion.
  return (
    candidate.resolution !== "needs_review" ||
    SHARED_MEMORY_SECTIONS.has(candidate.target.section) ||
    candidate.resolutionReason === "import_shape_requires_review" ||
    candidate.resolutionReason?.startsWith("identity_mismatch") ||
    candidate.resolutionReason === "text_vs_visual_conflict_requires_review" ||
    (candidate.conflictChoices?.length ?? 0) > 1 ||
    (candidateOverallConfidence(candidate) < 0.6 &&
      !trustworthyVisualEvidence) ||
    (isRecordTarget(candidate) && !hasSufficientEvidence(candidate)) ||
    (candidate.target.section === "skill" &&
      candidate.target.key === "record" &&
      !shouldAutoApplySkillRecordCandidate(candidate))
  );
}

function promotionWouldReplaceSavedValues(
  {
    profile,
    searchPreferences,
  }: { profile: CandidateProfile; searchPreferences: JobSearchPreferences },
  candidate: ResumeImportFieldCandidate,
  {
    isRecord,
    existingIsEmpty,
    eligible,
    trustworthyVisualEvidence,
  }: {
    isRecord: boolean;
    existingIsEmpty: boolean;
    eligible: boolean;
    trustworthyVisualEvidence: boolean;
  },
) {
  const existingPayNeedsCurrencyClarification =
    candidate.target.section === "search_preferences" &&
    candidate.target.key === "salaryCurrency" &&
    (searchPreferences.compensation.minimum !== null ||
      searchPreferences.compensation.maximum !== null) &&
    !searchPreferences.compensation.currency &&
    searchPreferences.compensation.currencyStatus === "needs_clarification";
  return (
    !eligible ||
    existingPayNeedsCurrencyClarification ||
    (!isRecord &&
      !isListTarget(candidate) &&
      !existingIsEmpty &&
      scalarValueConflictsWithWorkspace(
        profile,
        searchPreferences,
        candidate,
      )) ||
    ([
      "employmentTypes",
      "compensation",
      "salaryCurrency",
      "limitedWorkPermissions",
    ].includes(candidate.target.key) &&
      scalarValueConflictsWithWorkspace(
        profile,
        searchPreferences,
        candidate,
      )) ||
    (trustworthyVisualEvidence &&
      !isRecord &&
      !isListTarget(candidate) &&
      !existingIsEmpty)
  );
}

function hasEmptySavedScalar(
  profile: CandidateProfile,
  searchPreferences: JobSearchPreferences,
  candidate: ResumeImportFieldCandidate,
) {
  const existingValue = existingScalarValueForCandidate(
    profile,
    searchPreferences,
    candidate,
  );
  return (
    existingValue === null ||
    existingValue === undefined ||
    (typeof existingValue === "string" && existingValue.trim().length === 0) ||
    (Array.isArray(existingValue) && existingValue.length === 0) ||
    isPlaceholderScalarValue(profile, candidate, existingValue)
  );
}
