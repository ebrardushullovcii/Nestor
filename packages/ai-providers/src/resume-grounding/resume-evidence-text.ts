import { z } from "zod";

const EvidenceReferenceSchema = z.string().trim().min(1);

const EvidenceReferenceListSchema = z.array(EvidenceReferenceSchema).min(1);

export interface ParsedEvidenceLinkedText {
  text: string;
  evidenceRefs: string[];
  inferred: boolean;
  assumption: string | null;
  jobRef: string | null;
  sourceAchievementIds: string[];
}

// Both sets are consulted with normalized tokens, so their entries are
// normalized the same way; a literal "predictable" would otherwise never meet
// the stem the text produces.

export function normalizeNullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function parseEvidenceLinkedText(
  value: unknown,
  companionEvidenceRefs?: unknown,
): ParsedEvidenceLinkedText | null {
  const structured =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const text = normalizeNullableText(structured ? structured.text : value);
  if (!text) {
    return null;
  }

  const parsedRefs = EvidenceReferenceListSchema.safeParse(
    structured?.evidenceRefs ?? companionEvidenceRefs,
  );
  const sourceIds = z
    .array(EvidenceReferenceSchema)
    .safeParse(structured?.sourceAchievementIds ?? []);
  const assumption =
    structured?.inferred === false
      ? null
      : normalizeNullableText(structured?.assumption);
  const inferred =
    structured?.inferred === false
      ? false
      : structured?.inferred === true || Boolean(assumption);
  return {
    text,
    evidenceRefs: parsedRefs.success
      ? Array.from(new Set(parsedRefs.data))
      : [],
    inferred,
    assumption,
    jobRef: normalizeNullableText(structured?.jobRef),
    sourceAchievementIds: sourceIds.success
      ? Array.from(new Set(sourceIds.data))
      : [],
  };
}
