import { uniqueStrings } from "../deterministic/utils";
import { parseEvidenceLinkedText } from "../resume-grounding/resume-evidence-text";
import {
  sanitizeStringArray,
  normalizeNullableString,
} from "./resume-proposal-fields";
import { normalizeComparableText } from "./resume-canonical-dates";

function findCanonicalProse(
  generated: string | null | undefined,
  canonicalCandidates: readonly string[],
): string | null {
  const normalizedGenerated = normalizeComparableText(generated);
  if (!normalizedGenerated) {
    return null;
  }

  return (
    canonicalCandidates.find((candidate) => {
      const normalizedCandidate = normalizeComparableText(candidate);
      return (
        normalizedCandidate === normalizedGenerated ||
        normalizedCandidate.startsWith(`${normalizedGenerated} `)
      );
    }) ?? null
  );
}

/**
 * Keep the writer's wording and record citations separately for review.
 */
export function selectGroundedResumeText(input: {
  generated: unknown;
  companionEvidenceRefs?: unknown;
  fallback: string | null | undefined;
  canonical: string | null | undefined;
  rewriteContext: ResumeRewriteContext;
  allowedScope?:
    | {
        scope: "experience" | "project";
        profileRecordId: string;
      }
    | undefined;
}): string | null {
  const candidates = uniqueStrings(
    [input.fallback, input.canonical].filter((value): value is string =>
      Boolean(value?.trim()),
    ),
  );
  const parsedGenerated = parseEvidenceLinkedText(
    input.generated,
    input.companionEvidenceRefs,
  );
  const generatedText = parsedGenerated?.text.trim() ?? "";
  if (generatedText && !findCanonicalProse(generatedText, candidates)) {
    input.rewriteContext.quality.proposedRewriteCount += 1;
    input.rewriteContext.quality.acceptedRewriteCount += 1;
    input.rewriteContext.quality.acceptedRewriteCharacters +=
      generatedText.length;
    if (parsedGenerated?.inferred) {
      input.rewriteContext.quality.acceptedInferredRewriteCount += 1;
    }
  }
  return (
    (generatedText || null) ??
    normalizeNullableString(input.fallback) ??
    normalizeNullableString(input.canonical)
  );
}

export function selectGroundedResumeBullets(
  generatedBullets: unknown,
  generatedBulletEvidenceRefs: unknown,
  fallbackBullets: readonly string[],
  canonicalBullets: readonly string[],
  rewriteContext: ResumeRewriteContext,
) {
  const canonicalCandidates = uniqueStrings([
    ...fallbackBullets,
    ...canonicalBullets,
  ]);
  const sources = Array.isArray(generatedBullets)
    ? generatedBullets.flatMap((value, index) => {
        const line = parseEvidenceLinkedText(
          value,
          Array.isArray(generatedBulletEvidenceRefs)
            ? generatedBulletEvidenceRefs[index]
            : undefined,
        );
        return line ? [line] : [];
      })
    : [];
  const selectedBullets = uniqueStrings(
    sources.flatMap((parsedGenerated) => {
      const text = parsedGenerated?.text.trim() ?? "";
      if (!text) return [];
      if (!findCanonicalProse(text, canonicalCandidates)) {
        rewriteContext.quality.proposedRewriteCount += 1;
        rewriteContext.quality.acceptedRewriteCount += 1;
        rewriteContext.quality.acceptedRewriteCharacters += text.length;
        if (parsedGenerated.inferred) {
          rewriteContext.quality.acceptedInferredRewriteCount += 1;
        }
      }
      return [text];
    }),
  );
  // The model wrote this entry's bullets; the saved ones fill in only when it
  // wrote none.
  return {
    bullets:
      selectedBullets.length > 0
        ? selectedBullets
        : uniqueStrings(fallbackBullets),
    bulletSources: sources,
  };
}

export function selectCanonicalStringList(
  generatedValues: unknown,
  fallbackValues: readonly string[],
): string[] {
  const selectedValues = uniqueStrings(
    sanitizeStringArray(generatedValues).flatMap((generatedValue) => {
      const canonicalValue = findCanonicalProse(generatedValue, fallbackValues);
      return canonicalValue ? [canonicalValue] : [];
    }),
  );

  return selectedValues.length > 0 ? selectedValues : [...fallbackValues];
}

export interface ResumeGenerationQualityAccumulator {
  proposedRewriteCount: number;
  acceptedRewriteCount: number;
  /** Accepted on the model's wording alone, without a matched line of evidence. */
  unverifiedRewriteCount: number;
  rejectedRewriteCount: number;
  acceptedRewriteCharacters: number;
  acceptedInferredRewriteCount: number;
}

/** What one draft completion counts while it keeps the model's lines. */
export interface ResumeRewriteContext {
  quality: ResumeGenerationQualityAccumulator;
}
