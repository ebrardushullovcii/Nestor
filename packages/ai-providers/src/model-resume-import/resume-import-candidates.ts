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

/** Private model-wire form. The stored candidate schema stays unchanged. */
function expandCompactCandidate(
  value: unknown,
  blocks: readonly { id: string; text: string }[],
): unknown {
  if (!Array.isArray(value)) return value;
  if (value.length < 4 || value.length > 5) return undefined;
  const [targetValue, canonical, rawIds, confidence, extra] =
    value as unknown[];
  const target = normalizeTarget(targetValue);
  if (
    !target ||
    !Array.isArray(rawIds) ||
    !rawIds.every(
      (id): id is string => typeof id === "string" && id.length > 0,
    ) ||
    typeof confidence !== "number" ||
    !Number.isFinite(confidence) ||
    confidence < 0 ||
    confidence > 1 ||
    (extra !== undefined &&
      (!extra || typeof extra !== "object" || Array.isArray(extra)))
  )
    return undefined;
  const metadata = (extra ?? {}) as Record<string, unknown>;
  const sourceBlockIds = [...new Set(rawIds)];
  const byId = new Map(blocks.map((block) => [block.id, block.text]));
  if (sourceBlockIds.some((id) => !byId.has(id))) return undefined;
  const explicitQuote =
    typeof metadata.evidenceText === "string" && metadata.evidenceText.trim()
      ? metadata.evidenceText
      : null;
  if (!sourceBlockIds.length && !explicitQuote) return undefined;
  const labelKey = target.key === "record" ? target.section : target.key;
  const label = labelKey
    .replace(/([a-z])([A-Z])/gu, "$1 $2")
    .replace(/_/gu, " ")
    .toLowerCase();
  return {
    ...metadata,
    target,
    value: canonical,
    label:
      typeof metadata.label === "string"
        ? metadata.label
        : label[0]!.toUpperCase() + label.slice(1),
    confidence,
    sourceBlockIds,
    // Source text is bookkeeping: copy the model-cited blocks verbatim,
    // without parsing their meaning or inventing any candidate value.
    evidenceText:
      explicitQuote ?? sourceBlockIds.map((id) => byId.get(id)!).join("\n"),
  };
}

export function normalizeCandidate(
  raw: unknown,
  blocks: readonly { id: string; text: string }[],
): ResumeImportFieldCandidateDraft | undefined {
  const value = expandCompactCandidate(raw, blocks);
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
        : `${target.section}.${target.key}${target.recordId ? `.${target.recordId}` : ""}`;
  const confidence = normalizeConfidence(record.confidence) ?? 0.5;

  return {
    target,
    label,
    value: (record.value ?? null) as ResumeImportJsonValue,
    normalizedValue: (record.normalizedValue ?? null) as ResumeImportJsonValue,
    valuePreview:
      typeof record.valuePreview === "string" ? record.valuePreview : null,
    evidenceText:
      typeof record.evidenceText === "string" ? record.evidenceText : null,
    sourceBlockIds: toStringArray(record.sourceBlockIds),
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
