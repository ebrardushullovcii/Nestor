import {
  type ResumeImportFieldCandidate,
  type ResumeImportConflictChoice,
  ResumeImportFieldCandidateSchema,
} from "@nestor/contracts";
import { buildValuePreview } from "@nestor/ai-providers";
import {
  candidateOverallConfidence,
  candidateScore,
} from "./resume-import-candidate-scoring";
import {
  parseYearsExperienceValue,
  normalizeLocationForComparison,
  normalizePhoneDigits,
  comparableScalar,
} from "../workflow/resume-import-scalar-matching";
import { normalizeLinkForComparison } from "../saved-profile/resume-import-link-comparison";
import { stringifyCandidateTarget } from "../workflow/resume-import-common";
import {
  isRecordTarget,
  isListTarget,
} from "./resume-import-candidate-targets";
import { isStrongLiteralIdentityCandidate } from "../applying/resume-import-scalar-auto-apply";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";

function sourceLabelForCandidate(
  candidate: ResumeImportFieldCandidate,
): string {
  switch (candidate.sourceKind) {
    case "parser_literal":
    case "model_identity_summary":
    case "model_experience":
    case "model_background":
    case "model_shared_memory":
      return "Document text";
    case "vision_omni":
      return "Visual scan";
    case "adjudicator":
      return "Import comparison";
    case "reconciler":
      return "Import reconciliation";
    default: {
      const _exhaustive: never = candidate.sourceKind;
      throw new Error(`Unhandled sourceKind: ${String(_exhaustive)}`);
    }
  }
}

function toConflictChoice(
  candidate: ResumeImportFieldCandidate,
  recommended: boolean,
): ResumeImportConflictChoice {
  const valuePreview =
    candidate.valuePreview ?? buildValuePreview(candidate.value);

  return {
    id: `${candidate.id}_choice`,
    label: candidate.label,
    sourceLabel: sourceLabelForCandidate(candidate),
    value: candidate.value,
    valuePreview,
    evidenceText: candidate.evidenceText,
    confidence: candidateOverallConfidence(candidate),
    recommended,
    notes: candidate.notes,
    sourceCandidateIds: [candidate.id],
    visualEvidence: candidate.visualEvidence ?? [],
  };
}

function hasTextVisionMaterialConflict(
  candidates: readonly ResumeImportFieldCandidate[],
): boolean {
  const hasVision = candidates.some(
    (candidate) => candidate.sourceKind === "vision_omni",
  );
  const hasText = candidates.some(
    (candidate) => sourceLabelForCandidate(candidate) === "Document text",
  );

  if (!hasVision || !hasText) {
    return false;
  }

  const relevantCandidates = candidates.filter(
    (candidate) =>
      candidate.sourceKind === "vision_omni" ||
      sourceLabelForCandidate(candidate) === "Document text",
  );
  const normalizedValues = new Set(
    relevantCandidates.map((candidate) => {
      if (
        candidate.target.section === "identity" &&
        candidate.target.key === "fullName" &&
        typeof candidate.value === "string"
      ) {
        return candidate.value
          .normalize("NFKD")
          .replace(/\p{M}/gu, "")
          .toLocaleLowerCase()
          .replace(/\s+/g, " ")
          .trim();
      }
      if (
        candidate.target.section === "identity" &&
        candidate.target.key === "yearsExperience"
      ) {
        const years = parseYearsExperienceValue(candidate.value);
        if (years !== null) {
          return String(years);
        }
      }
      if (
        candidate.target.section === "location" &&
        candidate.target.key === "currentLocation" &&
        typeof candidate.value === "string"
      ) {
        return normalizeLocationForComparison(candidate.value);
      }
      if (
        candidate.target.section === "contact" &&
        [
          "linkedinUrl",
          "githubUrl",
          "portfolioUrl",
          "personalWebsiteUrl",
        ].includes(candidate.target.key)
      ) {
        const normalizedLink = normalizeLinkForComparison(candidate.value);
        if (normalizedLink) {
          return normalizedLink;
        }
      }
      if (
        (candidate.target.key === "phone" ||
          candidate.target.key === "preferredPhone") &&
        typeof candidate.value === "string"
      ) {
        const digits = normalizePhoneDigits(candidate.value);
        if (digits) {
          return digits;
        }
      }
      return comparableScalar(
        candidate.target.key,
        candidate.valuePreview ??
          buildValuePreview(candidate.value) ??
          JSON.stringify(candidate.value),
      );
    }),
  );
  return normalizedValues.size > 1;
}

export function candidateSharesMaterialTextVisionConflict(
  candidate: ResumeImportFieldCandidate,
  candidates: readonly ResumeImportFieldCandidate[],
): boolean {
  const sameTargetCandidates = candidates.filter(
    (other) =>
      stringifyCandidateTarget(other) === stringifyCandidateTarget(candidate),
  );

  return hasTextVisionMaterialConflict(sameTargetCandidates);
}

function isTextVisionWinner(candidate: ResumeImportFieldCandidate): boolean {
  return (
    candidate.resolution === "auto_applied" ||
    candidate.resolution === "needs_review"
  );
}

function applyConflictChoicesToGroup(
  candidates: readonly ResumeImportFieldCandidate[],
  winner: ResumeImportFieldCandidate,
): ResumeImportFieldCandidate[] {
  if (
    !hasTextVisionMaterialConflict(candidates) ||
    candidates.some(
      (candidate) => isRecordTarget(candidate) || isListTarget(candidate),
    )
  ) {
    return [...candidates];
  }

  const recommendedCandidate =
    candidates.find(isStrongLiteralIdentityCandidate) ?? winner;
  if (recommendedCandidate.sourceKind === "adjudicator") {
    return [...candidates];
  }

  const ranked = [...candidates].sort(
    (left, right) => candidateScore(right) - candidateScore(left),
  );
  const choices = ranked.map((candidate) =>
    toConflictChoice(candidate, candidate.id === recommendedCandidate.id),
  );
  const alternativeValues = choices.flatMap((choice) =>
    choice.recommended ? [] : [choice.value],
  );

  return candidates.map((candidate) => {
    if (candidate.id !== recommendedCandidate.id) {
      return candidate;
    }

    return ResumeImportFieldCandidateSchema.parse({
      ...candidate,
      conflictChoices: choices,
      alternatives: alternativeValues,
      resolution: "needs_review",
      resolutionReason: "text_vs_visual_conflict_requires_review",
      resolvedAt: null,
      notes: uniqueStrings([
        ...candidate.notes,
        "Different values were found in document text and visual scan. Review the alternatives before accepting.",
      ]),
    });
  });
}

export function appendResolvedConflictGroup(
  resolved: ResumeImportFieldCandidate[],
  groupResolved: readonly ResumeImportFieldCandidate[],
): void {
  const winner = groupResolved.find(isTextVisionWinner) ?? groupResolved[0];
  resolved.push(
    ...(winner
      ? applyConflictChoicesToGroup(groupResolved, winner)
      : groupResolved),
  );
}
