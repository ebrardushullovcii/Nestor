import type { CandidateProfile } from "@nestor/contracts";
import { uniqueStrings } from "../utils";
import {
  compactNarrativeToSentences,
  splitInlineBulletSummary,
  stripLeadingBulletGlyphs,
} from "../resume-narrative-presentation";
import { isProfessionalResumeNarrative } from "./resume-text-quality";

const COMPACT_SUMMARY_BUDGET = 150;

/**
 * Compacts a role narrative to whole sentences under the budget. A sentence
 * is never cut mid-clause: the earlier character slice produced fragments
 * such as "…connecting modern UIs to secure APIs that." in exported PDFs.
 */
export function compactExperienceSummary(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim() ?? "";
  if (!isProfessionalResumeNarrative(trimmed)) {
    return null;
  }

  return compactNarrativeToSentences(trimmed, COMPACT_SUMMARY_BUDGET);
}

/**
 * Legacy profiles can carry an inline "● item ● item" list, or a long
 * paragraph, inside the role summary while the role has no real bullets.
 * Present that content as bullets with at most one short lead sentence so
 * neither the deterministic draft nor the PDF prints glyph-laden prose.
 */
export function presentExperienceNarrative(
  experience: CandidateProfile["experiences"][number],
): CandidateProfile["experiences"][number] {
  const achievements = uniqueStrings(
    experience.achievements.map(stripLeadingBulletGlyphs).filter(Boolean),
  );
  const split = splitInlineBulletSummary(
    experience.summary,
    achievements.length,
  );
  if (!split) {
    return achievements.length === experience.achievements.length &&
      achievements.every(
        (value, index) => value === experience.achievements[index],
      )
      ? experience
      : { ...experience, achievements };
  }

  return {
    ...experience,
    summary: split.summary,
    achievements: uniqueStrings([...achievements, ...split.bullets]),
  };
}
