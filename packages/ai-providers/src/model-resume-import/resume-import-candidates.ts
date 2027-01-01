import {
  toStringArray,
  normalizeConfidence,
} from "../transport/model-response-values";
import {
  ResumeImportTargetSectionSchema,
  ResumeImportConflictChoiceSchema,
  type ResumeImportFieldCandidateDraft,
  type ResumeImportJsonValue,
  ResumeImportVisualEvidenceRefSchema,
} from "@nestor/contracts";

function normalizeAlternatives(value: unknown): ResumeImportJsonValue[] {
  if (Array.isArray(value)) {
    return value as ResumeImportJsonValue[];
  }

  return value === null || value === undefined
    ? []
    : [value as ResumeImportJsonValue];
}

export function normalizeTarget(
  value: unknown,
): ResumeImportFieldCandidateDraft["target"] | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const sectionResult = ResumeImportTargetSectionSchema.safeParse(
      record.section,
    );
    const key = typeof record.key === "string" ? record.key.trim() : "";
    const recordId =
      typeof record.recordId === "string" ? record.recordId.trim() : null;

    if (sectionResult.success && key) {
      return {
        section: sectionResult.data,
        key,
        recordId: recordId || null,
      };
    }
  }

  if (typeof value !== "string") {
    return undefined;
  }

  const normalized = value.trim().replace(/^target\s*[:=]\s*/i, "");
  if (!normalized) {
    return undefined;
  }

  const delimiter = normalized.includes("|")
    ? "|"
    : normalized.includes(":")
      ? ":"
      : ".";
  const parts = normalized
    .split(delimiter)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length < 2) {
    return undefined;
  }

  const sectionResult = ResumeImportTargetSectionSchema.safeParse(parts[0]);
  if (!sectionResult.success) {
    return undefined;
  }

  const key = parts[1] ?? "";
  const recordId = parts.length > 2 ? parts.slice(2).join(delimiter) : null;

  if (!key) {
    return undefined;
  }

  return {
    section: sectionResult.data,
    key,
    recordId: recordId || null,
  };
}

/** The source text a model cites by block id, copied verbatim. */
function citedBlockText(
  sourceBlockIds: readonly string[],
  blocks: readonly { id: string; text: string }[],
): string | null {
  const byId = new Map(blocks.map((block) => [block.id, block.text]));
  const text = sourceBlockIds.flatMap((id) => byId.get(id) ?? []).join("\n");
  return text || null;
}

function candidateLabel(target: ResumeImportFieldCandidateDraft["target"]) {
  const words = (target.key === "record" ? target.section : target.key)
    .replace(/([a-z])([A-Z])/gu, "$1 $2")
    .replace(/_/gu, " ")
    .toLowerCase();
  return words[0]!.toUpperCase() + words.slice(1);
}

export function normalizeCandidate(
  value: unknown,
  blocks: readonly { id: string; text: string }[],
): ResumeImportFieldCandidateDraft | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;
  const target = normalizeTarget(record.target);

  if (!target) {
    return undefined;
  }

  const label =
    target.section === "application_identity" &&
    target.key === "preferredLinkUrls"
      ? "Links to include in applications"
      : typeof record.label === "string" && record.label.trim()
        ? record.label.trim()
        : candidateLabel(target);
  const sourceBlockIds = [...new Set(toStringArray(record.sourceBlockIds))];
  const confidence = normalizeConfidence(record.confidence) ?? 0.5;

  return {
    target,
    label,
    value: (record.value ?? null) as ResumeImportJsonValue,
    normalizedValue: (record.normalizedValue ?? null) as ResumeImportJsonValue,
    valuePreview:
      typeof record.valuePreview === "string" ? record.valuePreview : null,
    evidenceText:
      typeof record.evidenceText === "string" && record.evidenceText.trim()
        ? record.evidenceText
        : citedBlockText(sourceBlockIds, blocks),
    sourceBlockIds,
    confidence,
    confidenceBreakdown: null,
    notes: toStringArray(record.notes),
    alternatives: normalizeAlternatives(record.alternatives),
    conflictChoices: Array.isArray(record.conflictChoices)
      ? record.conflictChoices.flatMap((entry) => {
          const parsed = ResumeImportConflictChoiceSchema.safeParse(entry);
          return parsed.success ? [parsed.data] : [];
        })
      : [],
    visualEvidence: Array.isArray(record.visualEvidence)
      ? record.visualEvidence.flatMap((entry) => {
          const parsed = ResumeImportVisualEvidenceRefSchema.safeParse(entry);
          return parsed.success ? [parsed.data] : [];
        })
      : [],
  };
}
