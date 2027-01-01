import type { ResumeDraftSection } from "@nestor/contracts";
import {
  updateSectionMeta,
  type ResumePatchSectionContext,
  type ResumePatchChangeState,
} from "./resume-patch-section-context";

export function replaceSectionBullets(
  { section, patch, updatedAt, targetEntry }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if (!Array.isArray(patch.newBullets)) {
    throw new Error("replace_section_bullets requires newBullets.");
  }

  const replacementBullets = patch.newBullets;

  if (patch.targetEntryId) {
    if (
      patch.origin === "assistant" &&
      targetEntry?.bullets.some((bullet) => bullet.locked)
    ) {
      throw new Error(
        "Assistant patches cannot replace entry bullets while any bullet is locked.",
      );
    }

    if (
      targetEntry &&
      replacementBullets.length === targetEntry.bullets.length &&
      replacementBullets.every(
        (bullet, index) =>
          targetEntry.bullets[index]?.text === bullet.text &&
          targetEntry.bullets[index]?.included === bullet.included &&
          targetEntry.bullets[index]?.locked === bullet.locked,
      )
    ) {
      return section;
    }

    state.sectionsChanged = true;
    return updateSectionMeta(
      {
        ...section,
        entries: section.entries.map((entry) =>
          entry.id === targetEntry?.id
            ? {
                ...entry,
                bullets: replacementBullets.map((bullet) => ({
                  ...bullet,
                  updatedAt,
                })),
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

  if (
    replacementBullets.length === section.bullets.length &&
    replacementBullets.every(
      (bullet, index) =>
        section.bullets[index]?.text === bullet.text &&
        section.bullets[index]?.included === bullet.included &&
        section.bullets[index]?.locked === bullet.locked,
    )
  ) {
    return section;
  }

  if (
    patch.origin === "assistant" &&
    section.bullets.some((bullet) => bullet.locked)
  ) {
    throw new Error(
      "Assistant patches cannot replace section bullets while any bullet is locked.",
    );
  }

  state.sectionsChanged = true;
  return updateSectionMeta(
    {
      ...section,
      bullets: replacementBullets.map((bullet) => ({
        ...bullet,
        updatedAt,
      })),
    },
    patch,
    updatedAt,
  );
}
