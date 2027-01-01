import type {
  CandidateProfile,
  ProofBankEntryWithProvenance,
} from "@nestor/contracts";
import { uniqueStrings } from "../utils";
import {
  dropTruncatedVariants,
  stripLeadingBulletGlyphs,
} from "../resume-narrative-presentation";
import {
  normalizeTechnologyTokenSpacing,
  tokenizeForQuality,
  calculateQualityOverlap,
  shouldKeepSupportingContext,
} from "./resume-text-quality";

const QUALITY_OVERLAP_THRESHOLD = 0.72;

const EXPERIENCE_IMPACT_SIGNAL_PATTERN =
  /\b(?:accelerated|cut|decreased|delivered|eliminated|grew|improved|increased|lowered|optimized|outperformed|raised|reduced|saved|scaled|shortened)\b/i;

const EXPERIENCE_GENERIC_OPENING_PATTERN =
  /^(?:adopted|assisted|collaborated|helped|managed end-to-end|participated|responsible for|worked (?:on|with))\b/i;

const EXPERIENCE_PROJECT_HEADING_PATTERN =
  /^[^.!?]{2,80}\([^)]{2,80}\)\s*[–—]\s*[^.!?]{2,120}$/u;

function looksLikeProjectHeading(value: string): boolean {
  return EXPERIENCE_PROJECT_HEADING_PATTERN.test(value.trim());
}

function scoreExperienceBullet(
  value: string,
  targetTerms: readonly string[],
): number {
  const tokens = new Set(tokenizeForQuality(value));
  const metricCount =
    value.match(
      /(?:\$\s?\d[\d,.]*|\b\d+(?:\.\d+)?\s?%|\b\d+\+|\b\d+\s*(?:days?|weeks?|months?|hours?|minutes?|seconds?|users?|customers?|tickets?|projects?|developers?|teams?))/gi,
    )?.length ?? 0;
  const targetOverlap = uniqueStrings(targetTerms)
    .flatMap(tokenizeForQuality)
    .filter((token) => token.length >= 3 && tokens.has(token)).length;
  const hasImpactSignal = EXPERIENCE_IMPACT_SIGNAL_PATTERN.test(value);
  const isGenericOpening = EXPERIENCE_GENERIC_OPENING_PATTERN.test(value);
  const hasUsefulLength = value.length >= 55 && value.length <= 240;

  return (
    Math.min(9, metricCount * 3) +
    Math.min(4, targetOverlap) +
    (hasImpactSignal ? 3 : 0) +
    (hasUsefulLength ? 1 : 0) -
    (isGenericOpening && metricCount === 0 ? 3 : 0)
  );
}

function isDistinctQualityLine(
  value: string,
  existing: readonly string[],
): boolean {
  const metricSignature = (line: string) =>
    new Set(
      line
        .toLowerCase()
        .match(/(?:\$\s?\d[\d,.]*|\b\d+(?:\.\d+)?\s?%|\b\d+\+)/g) ?? [],
    );
  const candidateMetrics = metricSignature(value);

  return existing.every((entry) => {
    const overlap = calculateQualityOverlap(value, entry);
    const repeatedMetric = [...candidateMetrics].some((metric) =>
      metricSignature(entry).has(metric),
    );
    return overlap < QUALITY_OVERLAP_THRESHOLD && !repeatedMetric;
  });
}

export function scoreTargetRelevance(
  value: string | null | undefined,
  targetTerms: readonly string[],
): number {
  const valueTokens = new Set(tokenizeForQuality(value));

  return uniqueStrings(targetTerms)
    .flatMap(tokenizeForQuality)
    .filter((token) => token.length >= 3 && valueTokens.has(token)).length;
}

function proofBelongsToExperience(
  item: ProofBankEntryWithProvenance,
  experience: CandidateProfile["experiences"][number],
): boolean {
  const { provenance } = item;
  return (
    provenance.attribution === "experience" &&
    provenance.experienceId === experience.id
  );
}

export function buildExperienceBullets(input: {
  experience: CandidateProfile["experiences"][number];
  proofBank: readonly ProofBankEntryWithProvenance[];
  maxBullets?: number;
  targetTerms?: readonly string[];
  usedBulletSignatures?: Set<string>;
  sourceAchievements: readonly string[];
  sourceIdsByText: Map<string, string[]>;
}): string[] {
  const canonicalBullets = dropTruncatedVariants(
    input.experience.achievements.map(stripLeadingBulletGlyphs).filter(Boolean),
  );
  const narrativeBullets = canonicalBullets.filter(
    (bullet) => !looksLikeProjectHeading(bullet),
  );
  // Prefer accomplishment prose over project-heading fragments, but never
  // erase the only canonical evidence available for a role.
  const baseBullets =
    narrativeBullets.length > 0 ? narrativeBullets : canonicalBullets;
  const scopedProofBank = input.proofBank
    .filter((item) => proofBelongsToExperience(item, input.experience))
    .map((item) => item.entry);
  const matchedProofs: Array<CandidateProfile["proofBank"][number]> = [];
  const usedProofIds = new Set<string>();

  const enrichedBullets = uniqueStrings(
    baseBullets.map((bullet) => {
      const matchingProof = scopedProofBank
        .filter((proof) => !usedProofIds.has(proof.id))
        .map((proof) => ({
          overlap: calculateQualityOverlap(
            [proof.claim, proof.heroMetric].filter(Boolean).join(" "),
            bullet,
          ),
          proof,
        }))
        .filter(({ overlap }) => overlap >= QUALITY_OVERLAP_THRESHOLD)
        .sort((left, right) => right.overlap - left.overlap)[0]?.proof;

      const sourceIds = input.sourceAchievements.flatMap((source, index) =>
        stripLeadingBulletGlyphs(source) === bullet
          ? [`experience:${input.experience.id}:achievement:${index}`]
          : [],
      );
      if (!matchingProof) {
        input.sourceIdsByText.set(
          normalizeTechnologyTokenSpacing(bullet),
          sourceIds,
        );
        return bullet;
      }

      usedProofIds.add(matchingProof.id);
      matchedProofs.push(matchingProof);

      // A proof's metric is evidence for the writer, not text to append to
      // an already complete accomplishment.
      const enriched = bullet;
      input.sourceIdsByText.set(
        normalizeTechnologyTokenSpacing(enriched),
        sourceIds,
      );
      return enriched;
    }),
  );

  const supportingContextBullets: string[] = [];

  for (const proof of matchedProofs) {
    const candidate = proof.supportingContext?.trim();
    if (!candidate || !shouldKeepSupportingContext(candidate)) {
      continue;
    }

    if (
      !isDistinctQualityLine(candidate, [
        ...enrichedBullets,
        ...supportingContextBullets,
      ])
    ) {
      continue;
    }

    supportingContextBullets.push(candidate);
  }

  const maxBullets = input.maxBullets ?? 3;
  const selectedBullets: string[] = [];
  const rankedEnrichedBullets = enrichedBullets
    .map((bullet, index) => ({
      bullet,
      index,
      score: scoreExperienceBullet(bullet, input.targetTerms ?? []),
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ bullet }) => bullet);

  for (const bullet of dropTruncatedVariants([
    ...rankedEnrichedBullets,
    ...supportingContextBullets,
  ])) {
    const signature = tokenizeForQuality(bullet).join(" ");
    if (signature && input.usedBulletSignatures?.has(signature)) {
      continue;
    }

    selectedBullets.push(bullet);
    if (signature) {
      input.usedBulletSignatures?.add(signature);
    }

    if (selectedBullets.length >= maxBullets) {
      break;
    }
  }

  return selectedBullets.map(normalizeTechnologyTokenSpacing);
}
