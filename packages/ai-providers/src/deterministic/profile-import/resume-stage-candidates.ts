import {
  ResumeImportFieldCandidateDraftSchema,
  type ResumeDocumentBundle,
  type ResumeImportFieldCandidateDraft,
} from "@nestor/contracts";
import { buildValuePreview } from "../../model-resume-import/resume-import";
import { buildCandidateConfidenceBreakdown } from "../../model-resume-import/resume-import-helpers";
import {
  normalizeText,
  containsWholePhrase,
  getExperienceSectionText,
  findEvidence,
  findAllEvidence,
} from "./resume-stage-evidence";

export function createCandidate(
  bundle: ResumeDocumentBundle,
  input: {
    target: ResumeImportFieldCandidateDraft["target"];
    label: string;
    value: unknown;
    normalizedValue?: unknown;
    confidence: number;
    evidenceCandidates: readonly string[];
    collectAllEvidence?: boolean;
    notes?: readonly string[];
  },
): ResumeImportFieldCandidateDraft {
  const evidence = input.collectAllEvidence
    ? findAllEvidence(bundle, input.evidenceCandidates)
    : findEvidence(bundle, input.evidenceCandidates);

  return ResumeImportFieldCandidateDraftSchema.parse({
    target: input.target,
    label: input.label,
    value: input.value,
    normalizedValue: input.normalizedValue ?? null,
    valuePreview: buildValuePreview(input.value),
    evidenceText: evidence.evidenceText,
    sourceBlockIds: evidence.sourceBlockIds,
    confidence: input.confidence,
    confidenceBreakdown: buildCandidateConfidenceBreakdown({
      candidate: {
        target: input.target,
        confidence: input.confidence,
        sourceBlockIds: evidence.sourceBlockIds,
      },
      bundle,
    }),
    notes: [...(input.notes ?? [])],
    alternatives: [],
  });
}

export function getRecordStringValue(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

export function toResumeText(bundle: ResumeDocumentBundle): string {
  return (
    bundle.fullText ?? bundle.blocks.map((block) => block.text).join("\n\n")
  );
}

export function toExperienceOnlyBundle(
  bundle: ResumeDocumentBundle,
): ResumeDocumentBundle {
  const resumeText = toResumeText(bundle);
  const experienceText = getExperienceSectionText(resumeText);
  const normalizedExperienceText = normalizeText(experienceText);

  return {
    ...bundle,
    fullText: experienceText,
    blocks: normalizedExperienceText
      ? bundle.blocks.filter((block) => {
          const normalizedBlockText = normalizeText(block.text);
          const isDateRangeBlock =
            /^(?:current|present|\d{4}(?:-\d{2}(?:-\d{2})?)?|(?:[A-Za-z]{3,9}\s+)?\d{4})\s*[–—-]\s*(?:current|present|\d{4}(?:-\d{2}(?:-\d{2})?)?|(?:[A-Za-z]{3,9}\s+)?\d{4})$/i.test(
              block.text.trim(),
            );
          return (
            (normalizedBlockText.length >= 12 || isDateRangeBlock) &&
            containsWholePhrase(normalizedExperienceText, normalizedBlockText)
          );
        })
      : [],
  };
}
