import type { ResumeDraftSection } from "@nestor/contracts";
import {
  updateSectionMeta,
  type ResumePatchSectionContext,
  type ResumePatchChangeState,
} from "./resume-patch-section-context";
import {
  moveSectionEntry,
  resetSectionEntryOrderToChronology,
} from "../content/resume-entry-ordering";
export function moveEntry(
  { section, patch, updatedAt }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  if (!patch.targetEntryId) {
    throw new Error("move_entry requires an entry id.");
  }

  const movedSection = moveSectionEntry({
    anchorEntryId: patch.anchorEntryId,
    position: patch.position,
    section,
    targetEntryId: patch.targetEntryId,
    updatedAt,
  });

  if (
    JSON.stringify(movedSection.entries) === JSON.stringify(section.entries) &&
    movedSection.entryOrderMode === section.entryOrderMode
  ) {
    return section;
  }

  state.sectionsChanged = true;
  return updateSectionMeta(movedSection, patch, updatedAt);
}

export function resetEntryOrder(
  { section, patch, updatedAt }: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  const resetSection = resetSectionEntryOrderToChronology(section);
  if (
    JSON.stringify(resetSection.entries) === JSON.stringify(section.entries) &&
    resetSection.entryOrderMode === section.entryOrderMode
  ) {
    return section;
  }

  state.sectionsChanged = true;
  return updateSectionMeta(resetSection, patch, updatedAt);
}
