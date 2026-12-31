import type { ResumeDraftSection } from "@nestor/contracts";
import {
  updateSectionMeta,
  isNormalizationEquivalentTextUpdate,
  type ResumePatchSectionContext,
  type ResumePatchChangeState,
} from "./resume-patch-section-context";
export function replaceSectionText(
  { section, patch, updatedAt }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if ((section.text ?? null) === (patch.newText ?? null)) {
    return section;
  }
  state.sectionsChanged = true;
  // Normalization-equivalent section text rewrites keep the section's
  // generated origin; substantive rewrites flip it via updateSectionMeta
  // semantics below.
  if (isNormalizationEquivalentTextUpdate(section.text, patch.newText)) {
    return {
      ...section,
      text: patch.newText,
      updatedAt,
    };
  }
  return updateSectionMeta(
    {
      ...section,
      text: patch.newText,
    },
    patch,
    updatedAt,
  );
}

export function replaceEntryDateRange(
  { section, patch, updatedAt, targetEntry }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if (!targetEntry || !patch.newText) {
    throw new Error(
      "replace_entry_date_range requires a target resume entry and its date wording.",
    );
  }
  if (targetEntry.dateRange === patch.newText) return section;
  state.sectionsChanged = true;
  // Only display wording changes; structured dates and claim origins stay intact.
  return {
    ...section,
    entries: section.entries.map((entry) =>
      entry.id === targetEntry.id
        ? { ...entry, dateRange: patch.newText, updatedAt }
        : entry,
    ),
    updatedAt,
  };
}

export function replaceEntrySummary(
  { section, patch, updatedAt, targetEntry }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if (!targetEntry) {
    throw new Error("replace_entry_summary requires a target resume entry.");
  }
  if ((targetEntry.summary ?? null) === (patch.newText ?? null)) {
    return section;
  }
  state.sectionsChanged = true;
  // Normalization-equivalent summary rewrites keep both the entry's and
  // the section's generated origin; only substantive rewrites flip.
  if (isNormalizationEquivalentTextUpdate(targetEntry.summary, patch.newText)) {
    return {
      ...section,
      entries: section.entries.map((entry) =>
        entry.id === targetEntry.id
          ? {
              ...entry,
              summary: patch.newText,
              updatedAt,
            }
          : entry,
      ),
      updatedAt,
    };
  }
  return updateSectionMeta(
    {
      ...section,
      entries: section.entries.map((entry) =>
        entry.id === targetEntry.id
          ? {
              ...entry,
              summary: patch.newText,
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
