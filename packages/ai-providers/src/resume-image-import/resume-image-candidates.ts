import {
  toStringArray,
  normalizeConfidence,
} from "../transport/model-response-values";
import {
  type ResumeDocumentBundle,
  type ResumeImportFieldCandidateDraft,
  type ResumeImportJsonValue,
  type ResumeImportVisionPageImage,
  ResumeImportFieldCandidateDraftSchema,
  ResumeImportTargetSectionSchema,
} from "@nestor/contracts";
import { buildValuePreview } from "../model-resume-import/resume-import";
import { buildCandidateConfidenceBreakdown } from "../model-resume-import/resume-import-helpers";

function normalizeTarget(
  value: unknown,
): ResumeImportFieldCandidateDraft["target"] | undefined {
  if (typeof value === "string") {
    const [rawSection, ...rest] = value.trim().split(".");
    const section = rawSection?.trim() ?? "";
    const key = rest.join(".").trim();
    const sectionResult = ResumeImportTargetSectionSchema.safeParse(section);

    if (!sectionResult.success || !key) {
      return undefined;
    }

    return { section: sectionResult.data, key, recordId: null };
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const section =
    typeof record.section === "string" ? record.section.trim() : "";
  const key = typeof record.key === "string" ? record.key.trim() : "";
  const recordId =
    typeof record.recordId === "string" && record.recordId.trim()
      ? record.recordId.trim()
      : null;

  const sectionResult = ResumeImportTargetSectionSchema.safeParse(section);

  if (!sectionResult.success || !key) {
    return undefined;
  }

  return { section: sectionResult.data, key, recordId };
}

function normalizeAlternatives(value: unknown): ResumeImportJsonValue[] {
  if (Array.isArray(value)) {
    return value as ResumeImportJsonValue[];
  }

  return value === null || value === undefined
    ? []
    : [value as ResumeImportJsonValue];
}

export function normalizeVisualEvidence(
  page: ResumeImportVisionPageImage,
  value: unknown,
): ResumeImportFieldCandidateDraft["visualEvidence"] {
  if (!Array.isArray(value)) {
    return [
      {
        branch: "vision",
        sourceFileKind: page.sourceFileKind,
        pageNumber: page.pageNumber,
        regionHint: null,
        confidence: null,
        uncertaintyNotes: [],
      },
    ];
  }

  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return [];
    }

    const record = entry as Record<string, unknown>;
    return [
      {
        branch: "vision" as const,
        sourceFileKind: page.sourceFileKind,
        pageNumber:
          typeof record.pageNumber === "number"
            ? record.pageNumber
            : page.pageNumber,
        regionHint:
          typeof record.regionHint === "string" && record.regionHint.trim()
            ? record.regionHint.trim()
            : null,
        confidence: normalizeConfidence(record.confidence) ?? null,
        uncertaintyNotes: toStringArray(record.uncertaintyNotes),
      },
    ];
  });
}

export function normalizeVisionCandidate(
  value: unknown,
  page: ResumeImportVisionPageImage,
  bundle: ResumeDocumentBundle,
): ResumeImportFieldCandidateDraft | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const target = normalizeTarget(record.target);
  if (!target) {
    return null;
  }

  const label =
    typeof record.label === "string" && record.label.trim()
      ? record.label.trim()
      : `${target.section}.${target.key}`;
  const candidate = ResumeImportFieldCandidateDraftSchema.parse({
    target,
    label,
    value: (record.value ?? null) as ResumeImportJsonValue,
    normalizedValue: (record.normalizedValue ?? null) as ResumeImportJsonValue,
    valuePreview:
      typeof record.valuePreview === "string" ? record.valuePreview : null,
    evidenceText:
      typeof record.evidenceText === "string" ? record.evidenceText : null,
    sourceBlockIds: toStringArray(record.sourceBlockIds),
    confidence: normalizeConfidence(record.confidence) ?? 0.54,
    confidenceBreakdown: null,
    notes: toStringArray(record.notes),
    alternatives: normalizeAlternatives(record.alternatives),
    visualEvidence: normalizeVisualEvidence(page, record.visualEvidence),
  });

  return ResumeImportFieldCandidateDraftSchema.parse({
    ...candidate,
    valuePreview: candidate.valuePreview ?? buildValuePreview(candidate.value),
    confidenceBreakdown: buildCandidateConfidenceBreakdown({
      candidate: {
        target: candidate.target,
        confidence: candidate.confidence,
        sourceBlockIds: candidate.sourceBlockIds,
      },
      bundle,
      normalizationRisk: 0.2,
      conflictRisk: 0.18,
    }),
  });
}
