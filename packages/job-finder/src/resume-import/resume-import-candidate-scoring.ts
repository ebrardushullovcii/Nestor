import type { ResumeImportFieldCandidate } from "@nestor/contracts";

/**
 * Read from the resume's own text: by the model (ADR 0041), or by the regex
 * pass in runs recorded before the model read every section.
 */
export function isDocumentTextCandidate(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return (
    candidate.sourceKind === "parser_literal" ||
    candidate.sourceKind === "model_identity_summary" ||
    candidate.sourceKind === "model_experience" ||
    candidate.sourceKind === "model_background"
  );
}

export function candidateScore(candidate: ResumeImportFieldCandidate): number {
  const sourceBonus = candidate.sourceKind === "vision_omni" ? 0.015 : 0;
  const evidenceBonus = candidate.sourceBlockIds.length > 0 ? 0.01 : 0;
  const recommendationBonus =
    candidate.confidenceBreakdown?.recommendation === "auto_apply"
      ? 0.03
      : candidate.confidenceBreakdown?.recommendation === "abstain"
        ? -0.05
        : 0;
  return (
    candidate.confidence + sourceBonus + evidenceBonus + recommendationBonus
  );
}

export function candidateOverallConfidence(
  candidate: ResumeImportFieldCandidate,
): number {
  return candidate.confidenceBreakdown?.overall ?? candidate.confidence;
}

export function recommendationForCandidate(
  candidate: ResumeImportFieldCandidate,
): NonNullable<
  ResumeImportFieldCandidate["confidenceBreakdown"]
>["recommendation"] {
  return (
    candidate.confidenceBreakdown?.recommendation ??
    (candidateOverallConfidence(candidate) < 0.35 ? "abstain" : "needs_review")
  );
}

export function hasSufficientEvidence(
  candidate: ResumeImportFieldCandidate,
): boolean {
  return (
    candidate.sourceBlockIds.length > 0 ||
    (candidate.visualEvidence?.length ?? 0) > 0
  );
}
