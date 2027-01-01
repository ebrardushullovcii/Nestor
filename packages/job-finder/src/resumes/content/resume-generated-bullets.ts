import type {
  ResumeDraftOrigin,
  ResumeDraftBullet,
  ResumeDraftSection,
} from "@nestor/contracts";
import { fnv1a32 } from "@nestor/core";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

/**
 * Mirrors the canonical generated-class origin set used by resume claim
 * assessment: content produced by generation or assistant edits is
 * generated-class and carries a stamped normalized-content hash, while
 * genuinely imported or user-authored content stays unstamped (null).
 */
const generatedClassResumeOrigins: readonly ResumeDraftOrigin[] = [
  "ai_generated",
  "assistant_edited",
  "deterministic_fallback",
];

export function isGeneratedClassResumeOrigin(
  origin: ResumeDraftOrigin,
): boolean {
  return generatedClassResumeOrigins.includes(origin);
}

/**
 * Stamps `lastGeneratedContentHash` as `fnv1a32(normalizeText(text))` for
 * generated-class bullets so confirmation gating can bind confirmations to
 * the exact normalized claim text that generation produced. User-authored and
 * imported bullets are returned untouched (hash stays null/default).
 */
export function stampGeneratedBulletContentHash(
  bullet: ResumeDraftBullet,
): ResumeDraftBullet {
  if (!isGeneratedClassResumeOrigin(bullet.origin)) {
    return bullet;
  }

  return {
    ...bullet,
    lastGeneratedContentHash: fnv1a32(normalizeText(bullet.text)),
  };
}

/**
 * Applies the generated-bullet stamp across a section list, covering both
 * section-level bullets and entry bullets, without touching any other
 * metadata.
 */
export function stampGeneratedSectionBulletHashes(
  sections: readonly ResumeDraftSection[],
): ResumeDraftSection[] {
  return sections.map((section) => ({
    ...section,
    bullets: section.bullets.map(stampGeneratedBulletContentHash),
    entries: section.entries.map((entry) => ({
      ...entry,
      bullets: entry.bullets.map(stampGeneratedBulletContentHash),
    })),
  }));
}
