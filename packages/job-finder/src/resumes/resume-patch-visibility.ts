import type { ResumeDraftSection } from "@nestor/contracts";
import {
  updateSectionMeta,
  requireTargetBullet,
  type ResumePatchSectionContext,
  type ResumePatchChangeState,
} from "./resume-patch-section-context";
export function toggleInclude(
  {
    section,
    patch,
    updatedAt,
    targetEntry,
    entryCollection,
  }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if (patch.targetBulletId) {
    const currentBullet = requireTargetBullet(
      section,
      patch.targetEntryId,
      patch.targetBulletId,
    );
    const nextIncluded = patch.newIncluded ?? !currentBullet.included;
    if (nextIncluded === currentBullet.included) {
      return section;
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
                  bullets: entry.bullets.map((bullet) =>
                    bullet.id === patch.targetBulletId
                      ? {
                          ...bullet,
                          included: patch.newIncluded ?? !bullet.included,
                          updatedAt,
                        }
                      : bullet,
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
        bullets: section.bullets.map((bullet) =>
          bullet.id === patch.targetBulletId
            ? {
                ...bullet,
                included: patch.newIncluded ?? !bullet.included,
                updatedAt,
              }
            : bullet,
        ),
      },
      patch,
      updatedAt,
    );
  }

  if (targetEntry) {
    const nextIncluded = patch.newIncluded ?? !targetEntry.included;
    if (
      nextIncluded === targetEntry.included &&
      (!nextIncluded || section.included)
    ) {
      return section;
    }

    state.sectionsChanged = true;
    return updateSectionMeta(
      {
        ...section,
        included: nextIncluded ? true : section.included,
        entries: entryCollection.map((entry) =>
          entry.id === targetEntry.id
            ? {
                ...entry,
                included: nextIncluded,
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

  const nextIncluded = patch.newIncluded ?? !section.included;
  if (nextIncluded === section.included) {
    return section;
  }

  state.sectionsChanged = true;
  return updateSectionMeta(
    {
      ...section,
      included: patch.newIncluded ?? !section.included,
    },
    patch,
    updatedAt,
  );
}

export function setLock(
  {
    section,
    patch,
    updatedAt,
    targetEntry,
    entryCollection,
  }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if (patch.targetBulletId) {
    const currentBullet = requireTargetBullet(
      section,
      patch.targetEntryId,
      patch.targetBulletId,
    );
    const nextLocked = patch.newLocked ?? !currentBullet.locked;
    if (nextLocked === currentBullet.locked) {
      return section;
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
                  bullets: entry.bullets.map((bullet) =>
                    bullet.id === patch.targetBulletId
                      ? {
                          ...bullet,
                          locked: patch.newLocked ?? !bullet.locked,
                          updatedAt,
                        }
                      : bullet,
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
        bullets: section.bullets.map((bullet) =>
          bullet.id === patch.targetBulletId
            ? {
                ...bullet,
                locked: patch.newLocked ?? !bullet.locked,
                updatedAt,
              }
            : bullet,
        ),
      },
      patch,
      updatedAt,
    );
  }

  if (targetEntry) {
    const nextLocked = patch.newLocked ?? !targetEntry.locked;
    if (nextLocked === targetEntry.locked) {
      return section;
    }

    state.sectionsChanged = true;
    return updateSectionMeta(
      {
        ...section,
        entries: entryCollection.map((entry) =>
          entry.id === targetEntry.id
            ? {
                ...entry,
                locked: nextLocked,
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

  const nextLocked = patch.newLocked ?? !section.locked;
  if (nextLocked === section.locked) {
    return section;
  }

  state.sectionsChanged = true;
  return updateSectionMeta(
    {
      ...section,
      locked: patch.newLocked ?? !section.locked,
    },
    patch,
    updatedAt,
  );
}
