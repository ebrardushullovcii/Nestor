import type { ReconciliationWorkspace } from "./resume-import-reconciliation-input";
import {
  type ResumeImportFieldCandidate,
  type CandidateExperience,
  ResumeImportFieldCandidateSchema,
} from "@nestor/contracts";
import {
  recommendationForCandidate,
  candidateOverallConfidence,
} from "./resume-import-candidate-scoring";
import { candidateMatchesWorkspace } from "../saved-profile/resume-import-saved-collection-matching";
import { scalarValueConflictsWithWorkspace } from "../workflow/resume-import-scalar-matching";
import {
  isRecordTarget,
  isListTarget,
} from "./resume-import-candidate-targets";
import { hasSufficientEvidence } from "./resume-import-candidate-scoring";

import { normalizeRecordCandidateValue } from "../saved-profile/resume-import-record-normalization";
import { buildValuePreview } from "@nestor/ai-providers";

function resolutionReasonForCandidate(
  { profile, searchPreferences }: ReconciliationWorkspace,
  candidate: ResumeImportFieldCandidate,
  resolution: ResumeImportFieldCandidate["resolution"],
  experiences: readonly CandidateExperience[] = profile.experiences,
): string {
  switch (resolution) {
    case "auto_applied":
      return "high_confidence_literal_with_direct_evidence";
    case "abstained":
      return recommendationForCandidate(candidate) === "abstain"
        ? "composite_confidence_recommended_abstain"
        : "insufficient_confidence_or_evidence";
    case "rejected":
      if (
        candidateMatchesWorkspace(
          profile,
          searchPreferences,
          candidate,
          experiences,
        )
      ) {
        return "already_matches_workspace_value";
      }

      return scalarValueConflictsWithWorkspace(
        profile,
        searchPreferences,
        candidate,
      )
        ? "conflicts_with_existing_profile_value"
        : "lower_ranked_duplicate_candidate";
    case "needs_review": {
      if (isRecordTarget(candidate)) {
        return "record_candidates_require_review";
      }

      if (isListTarget(candidate)) {
        return scalarValueConflictsWithWorkspace(
          profile,
          searchPreferences,
          candidate,
        )
          ? "conflicts_with_existing_profile_value"
          : "list_candidates_require_review";
      }

      if (candidate.target.section === "narrative") {
        return "shared_memory_requires_review";
      }

      if (!hasSufficientEvidence(candidate)) {
        return "missing_grounded_evidence";
      }

      if (
        scalarValueConflictsWithWorkspace(profile, searchPreferences, candidate)
      ) {
        return "conflicts_with_existing_profile_value";
      }

      return "manual_review_required_by_confidence_policy";
    }
  }
}

export function applyCandidateResolution(
  { profile, searchPreferences }: ReconciliationWorkspace,
  candidate: ResumeImportFieldCandidate,
  resolution: ResumeImportFieldCandidate["resolution"],
  {
    reason,
    experiences = profile.experiences,
  }: {
    reason?: string;
    experiences?: readonly CandidateExperience[];
  } = {},
): ResumeImportFieldCandidate {
  const resolvedAt =
    resolution === "auto_applied" ? new Date().toISOString() : null;
  const normalizedValue = normalizeRecordCandidateValue(candidate);

  return ResumeImportFieldCandidateSchema.parse({
    ...candidate,
    value: normalizedValue,
    // The preview is what review cards show; regenerate it from the value
    // that will actually be applied so a card can never promise one text
    // and confirm another.
    valuePreview: buildValuePreview(normalizedValue),
    confidence:
      resolution === "abstained"
        ? Math.min(candidate.confidence, candidateOverallConfidence(candidate))
        : candidate.confidence,
    resolution,
    resolutionReason:
      (resolution === "needs_review" &&
      candidate.resolutionReason === "grounded_completeness_suggestion"
        ? candidate.resolutionReason
        : reason) ??
      resolutionReasonForCandidate(
        { profile, searchPreferences },
        candidate,
        resolution,
        experiences,
      ),
    resolvedAt,
  });
}
