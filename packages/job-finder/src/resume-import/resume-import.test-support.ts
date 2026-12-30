import type { ResumeImportFieldCandidate } from "@nestor/contracts";

export function createStageCandidate(input: {
  target: ResumeImportFieldCandidate["target"];
  label: string;
  value: ResumeImportFieldCandidate["value"];
  sourceBlockIds?: string[];
  confidence?: number;
  recommendation?: NonNullable<
    ResumeImportFieldCandidate["confidenceBreakdown"]
  >["recommendation"];
  overall?: number;
}): Omit<
  ResumeImportFieldCandidate,
  "id" | "runId" | "sourceKind" | "resolution" | "createdAt" | "resolvedAt"
> {
  const fieldSensitivity =
    input.target.section === "experience"
      ? "high"
      : input.target.section === "link"
        ? "low"
        : "medium";

  return {
    target: input.target,
    label: input.label,
    value: input.value,
    normalizedValue: null,
    valuePreview:
      typeof input.value === "string"
        ? input.value
        : JSON.stringify(input.value),
    evidenceText:
      typeof input.value === "string"
        ? input.value
        : JSON.stringify(input.value),
    sourceBlockIds: input.sourceBlockIds ?? [],
    confidence: input.confidence ?? 0.82,
    confidenceBreakdown: {
      overall: input.overall ?? input.confidence ?? 0.82,
      parserQuality: 0.92,
      evidenceQuality: input.sourceBlockIds?.length ? 0.94 : 0.4,
      agreementScore: 0.9,
      normalizationRisk: 0.08,
      conflictRisk: 0.06,
      fieldSensitivity,
      recommendation: input.recommendation ?? "needs_review",
    },
    notes: [],
    alternatives: [],
    conflictChoices: [],
    visualEvidence: [],
  };
}
