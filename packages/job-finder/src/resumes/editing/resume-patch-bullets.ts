import type { ResumeDraftSection } from "@nestor/contracts";
import {
  updateSectionMeta,
  resolvePatchOrigin,
  isNormalizationEquivalentTextUpdate,
  requireTargetBullet,
  createInsertedBulletId,
  type ResumePatchSectionContext,
  type ResumePatchChangeState,
} from "./resume-patch-section-context";
import { createBullet } from "./resume-workspace-primitives";
import { stampGeneratedBulletContentHash } from "../content/resume-generated-bullets";
export function insertBullet(
  {
    section,
    patch,
    updatedAt,
    targetEntry,
    bulletCollection,
  }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if (!patch.newText) {
    throw new Error("A new bullet text value is required for insert_bullet.");
  }

  if (
    !patch.anchorBulletId &&
    !patch.targetBulletId &&
    bulletCollection.some((bullet) => bullet.text === patch.newText)
  ) {
    return section;
  }

  const newBullet = stampGeneratedBulletContentHash(
    createBullet({
      id: createInsertedBulletId(
        section,
        patch.targetEntryId,
        patch.targetBulletId,
      ),
      text: patch.newText,
      updatedAt,
      origin: patch.origin === "assistant" ? "assistant_edited" : "user_edited",
    }),
  );
  const bullets = [...bulletCollection];

  if (!patch.anchorBulletId) {
    bullets.push(newBullet);
  } else {
    const anchorIndex = bullets.findIndex(
      (bullet) => bullet.id === patch.anchorBulletId,
    );

    if (anchorIndex < 0) {
      throw new Error(
        `Unable to find anchor bullet '${patch.anchorBulletId}'.`,
      );
    }

    const insertIndex =
      patch.position === "before" ? anchorIndex : anchorIndex + 1;
    bullets.splice(insertIndex, 0, newBullet);
  }

  state.sectionsChanged = true;
  if (targetEntry) {
    return updateSectionMeta(
      {
        ...section,
        entries: section.entries.map((entry) =>
          entry.id === targetEntry.id
            ? {
                ...entry,
                bullets,
                origin:
                  patch.origin === "assistant"
                    ? "assistant_edited"
                    : "user_edited",
                updatedAt,
              }
            : entry,
        ),
      },
      patch,
      updatedAt,
    );
  }
  return updateSectionMeta(
    {
      ...section,
      bullets,
    },
    patch,
    updatedAt,
  );
}

export function updateBullet(
  { section, patch, updatedAt, targetEntry }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if (!patch.targetBulletId || !patch.newText) {
    throw new Error("update_bullet requires a bullet id and replacement text.");
  }

  const currentBullet = requireTargetBullet(
    section,
    patch.targetEntryId,
    patch.targetBulletId,
  );
  if (currentBullet.text === patch.newText) {
    return section;
  }

  state.sectionsChanged = true;
  // Anti-flip: normalization-equivalent bullet rewrites keep every
  // generated origin in the chain (bullet, entry, section); substantive
  // rewrites take the patch origin while spreads preserve the
  // historical lastGeneratedContentHash.
  const normalizationEquivalentUpdate = isNormalizationEquivalentTextUpdate(
    currentBullet.text,
    patch.newText,
  );
  if (normalizationEquivalentUpdate) {
    if (targetEntry) {
      return {
        ...section,
        entries: section.entries.map((entry) =>
          entry.id === targetEntry.id
            ? {
                ...entry,
                bullets: entry.bullets.map((bullet) =>
                  bullet.id === patch.targetBulletId
                    ? {
                        ...bullet,
                        text: patch.newText ?? bullet.text,
                        updatedAt,
                      }
                    : bullet,
                ),
                updatedAt,
              }
            : entry,
        ),
        updatedAt,
      };
    }
    return {
      ...section,
      bullets: section.bullets.map((bullet) =>
        bullet.id === patch.targetBulletId
          ? {
              ...bullet,
              text: patch.newText ?? bullet.text,
              updatedAt,
            }
          : bullet,
      ),
      updatedAt,
    };
  }
  if (targetEntry) {
    return updateSectionMeta(
      {
        ...section,
        entries: section.entries.map((entry) =>
          entry.id === targetEntry.id
            ? {
                ...entry,
                bullets: entry.bullets.map((bullet) => {
                  if (bullet.id !== patch.targetBulletId) {
                    return bullet;
                  }
                  return {
                    ...bullet,
                    text: patch.newText ?? bullet.text,
                    origin: resolvePatchOrigin(patch),
                    updatedAt,
                  };
                }),
                origin: resolvePatchOrigin(patch),
                updatedAt,
              }
            : entry,
        ),
      },
      patch,
      updatedAt,
    );
  }
  return updateSectionMeta(
    {
      ...section,
      bullets: section.bullets.map((bullet) => {
        if (bullet.id !== patch.targetBulletId) {
          return bullet;
        }
        return {
          ...bullet,
          text: patch.newText ?? bullet.text,
          origin: resolvePatchOrigin(patch),
          updatedAt,
        };
      }),
    },
    patch,
    updatedAt,
  );
}

export function removeBullet(
  { section, patch, updatedAt, targetEntry }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if (!patch.targetBulletId) {
    throw new Error("remove_bullet requires a bullet id.");
  }

  requireTargetBullet(section, patch.targetEntryId, patch.targetBulletId);

  state.sectionsChanged = true;
  if (targetEntry) {
    return updateSectionMeta(
      {
        ...section,
        entries: section.entries.map((entry) =>
          entry.id === targetEntry.id
            ? {
                ...entry,
                bullets: entry.bullets.filter(
                  (bullet) => bullet.id !== patch.targetBulletId,
                ),
                origin:
                  patch.origin === "assistant"
                    ? "assistant_edited"
                    : "user_edited",
                updatedAt,
              }
            : entry,
        ),
      },
      patch,
      updatedAt,
    );
  }
  return updateSectionMeta(
    {
      ...section,
      bullets: section.bullets.filter(
        (bullet) => bullet.id !== patch.targetBulletId,
      ),
    },
    patch,
    updatedAt,
  );
}

export function moveBullet(
  {
    section,
    patch,
    updatedAt,
    targetEntry,
    bulletCollection,
  }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  const bullets = [...bulletCollection];
  const movingBullet = requireTargetBullet(
    section,
    patch.targetEntryId,
    patch.targetBulletId,
  );
  const currentIndex = bullets.findIndex(
    (bullet) => bullet.id === movingBullet.id,
  );

  if (!patch.anchorBulletId && currentIndex === bullets.length - 1) {
    return section;
  }

  bullets.splice(currentIndex, 1);

  if (!patch.anchorBulletId) {
    bullets.push({
      ...movingBullet,
      updatedAt,
    });
  } else {
    const anchorIndex = bullets.findIndex(
      (bullet) => bullet.id === patch.anchorBulletId,
    );

    if (anchorIndex < 0) {
      throw new Error(
        `Unable to find anchor bullet '${patch.anchorBulletId}'.`,
      );
    }

    const destinationIndex =
      patch.position === "before" ? anchorIndex : anchorIndex + 1;
    if (destinationIndex === currentIndex) {
      return section;
    }

    bullets.splice(destinationIndex, 0, {
      ...movingBullet,
      updatedAt,
    });
  }

  state.sectionsChanged = true;
  if (targetEntry) {
    return updateSectionMeta(
      {
        ...section,
        entries: section.entries.map((entry) =>
          entry.id === targetEntry.id
            ? {
                ...entry,
                bullets,
                origin:
                  patch.origin === "assistant"
                    ? "assistant_edited"
                    : "user_edited",
                updatedAt,
              }
            : entry,
        ),
      },
      patch,
      updatedAt,
    );
  }
  return updateSectionMeta(
    {
      ...section,
      bullets,
    },
    patch,
    updatedAt,
  );
}
