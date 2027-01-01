import type {
  ResumeDraftSection,
  ResumeDraftBullet,
  ResumeDraftOrigin,
  ResumeDraftPatch,
} from "@nestor/contracts";
import {
  createUniqueId,
  normalizeText,
} from "../../shared/job-finder-text-and-ids";

export function requireTargetEntry(
  section: ResumeDraftSection,
  entryId: string | null,
) {
  if (!entryId) {
    return null;
  }

  const targetEntry =
    section.entries.find((entry) => entry.id === entryId) ?? null;

  if (!targetEntry) {
    throw new Error(`Unable to find entry '${entryId}'.`);
  }

  return targetEntry;
}

export function updateSectionMeta(
  section: ResumeDraftSection,
  patch: ResumeDraftPatch,
  updatedAt: string,
): ResumeDraftSection {
  return {
    ...section,
    origin: patch.origin === "assistant" ? "assistant_edited" : "user_edited",
    updatedAt,
  };
}

export function resolvePatchOrigin(patch: ResumeDraftPatch): ResumeDraftOrigin {
  return patch.origin === "assistant" ? "assistant_edited" : "user_edited";
}

/**
 * Approved anti-flip rule for generated claim provenance. A
 * normalization-equivalent text rewrite (whitespace/case/punctuation-only
 * under `normalizeText`) keeps the edited content's existing origin — and,
 * for generated bullets, the stamped `lastGeneratedContentHash` — so a
 * trivial edit cannot reclassify a generated claim as user-authored to
 * escape confirmation gating. Substantive rewrites may take the patch's
 * origin, but spreads preserve the historical generated hash so provenance
 * is never deleted in a way that could bypass helper blocking semantics.
 */
export function isNormalizationEquivalentTextUpdate(
  currentText: string | null | undefined,
  nextText: string | null | undefined,
): boolean {
  return normalizeText(currentText ?? "") === normalizeText(nextText ?? "");
}

export function requireTargetBullet(
  section: ResumeDraftSection,
  entryId: string | null,
  bulletId: string | null,
): ResumeDraftBullet {
  if (!bulletId) {
    throw new Error("A target bullet id is required for this patch.");
  }

  const targetBullet = entryId
    ? (requireTargetEntry(section, entryId)?.bullets.find(
        (bullet) => bullet.id === bulletId,
      ) ?? null)
    : (section.bullets.find((bullet) => bullet.id === bulletId) ?? null);

  if (!targetBullet) {
    throw new Error(`Unable to find bullet '${bulletId}'.`);
  }

  return targetBullet;
}

export function createInsertedBulletId(
  section: ResumeDraftSection,
  entryId: string | null,
  requestedId: string | null,
): string {
  const collection = entryId
    ? (requireTargetEntry(section, entryId)?.bullets ?? [])
    : section.bullets;

  if (requestedId && !collection.some((bullet) => bullet.id === requestedId)) {
    return requestedId;
  }

  return createUniqueId(`${entryId ?? section.id}_bullet`);
}

export interface ResumePatchSectionContext {
  section: ResumeDraftSection;
  patch: ResumeDraftPatch;
  updatedAt: string;
  targetEntry: ResumeDraftSection["entries"][number] | null;
  targetBullet: ResumeDraftBullet | null;
  bulletCollection: ResumeDraftBullet[];
  entryCollection: ResumeDraftSection["entries"];
}

export interface ResumePatchChangeState {
  sectionsChanged: boolean;
}
