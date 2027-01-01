import { replaceSectionBullets } from "./resume-patch-bullet-replacement";
import {
  ResumeDraftSchema,
  type ResumeDraft,
  type ResumeDraftBullet,
  type ResumeDraftPatch,
  type ResumeDraftSection,
} from "@nestor/contracts";
import {
  requireTargetEntry,
  type ResumePatchSectionContext,
  type ResumePatchChangeState,
} from "./resume-patch-section-context";
import {
  replaceSectionText,
  replaceEntryDateRange,
  replaceEntrySummary,
} from "./resume-patch-text";
import {
  insertBullet,
  updateBullet,
  removeBullet,
  moveBullet,
} from "./resume-patch-bullets";
import { moveEntry, resetEntryOrder } from "./resume-patch-entry-order";
import { toggleInclude, setLock } from "./resume-patch-visibility";

function assertAssistantMayEdit(
  patch: ResumeDraftPatch,
  section: ResumeDraftSection,
  bullet?: ResumeDraftBullet | null,
): void {
  if (patch.origin !== "assistant") {
    return;
  }

  if (section.locked || bullet?.locked) {
    throw new Error(
      "Assistant patches cannot overwrite locked resume content.",
    );
  }
}

function assertAssistantMayUseOperation(patch: ResumeDraftPatch): void {
  if (
    patch.origin === "assistant" &&
    (patch.operation === "move_entry" ||
      patch.operation === "reset_entry_order")
  ) {
    throw new Error("Assistant patches cannot reorder resume entries.");
  }
}

function assertNeverResumePatchOperation(operation: never): never {
  throw new Error(`Unsupported resume patch operation: ${String(operation)}`);
}

export function applyPatchToResumeDraft(input: {
  draft: ResumeDraft;
  patch: ResumeDraftPatch;
  updatedAt: string;
}): ResumeDraft {
  const { draft, patch, updatedAt } = input;
  const state: ResumePatchChangeState = { sectionsChanged: false };
  const targetSection = draft.sections.find(
    (section) => section.id === patch.targetSectionId,
  );

  if (!targetSection) {
    throw new Error(
      `Unable to find resume section '${patch.targetSectionId}'.`,
    );
  }

  const nextSections = draft.sections.map((section) => {
    if (section.id !== patch.targetSectionId) {
      return section;
    }

    const requiresExistingBullet = patch.operation !== "insert_bullet";
    const targetEntry = patch.targetEntryId
      ? requireTargetEntry(section, patch.targetEntryId)
      : null;
    const bulletCollection = targetEntry
      ? targetEntry.bullets
      : section.bullets;
    const entryCollection = section.entries;
    const targetBullet =
      requiresExistingBullet && patch.targetBulletId
        ? (bulletCollection.find(
            (bullet) => bullet.id === patch.targetBulletId,
          ) ?? null)
        : null;

    assertAssistantMayEdit(patch, section, targetBullet);
    assertAssistantMayUseOperation(patch);
    if (patch.origin === "assistant" && targetEntry?.locked) {
      throw new Error(
        "Assistant patches cannot overwrite locked resume content.",
      );
    }
    const context = {
      section,
      patch,
      updatedAt,
      targetEntry,
      targetBullet,
      bulletCollection,
      entryCollection,
    };
    return applySectionPatch(context, state);
  });

  if (!state.sectionsChanged) {
    return draft;
  }

  const approvalWasSet = Boolean(draft.approvedAt || draft.approvedExportId);

  return ResumeDraftSchema.parse({
    ...draft,
    sections: nextSections,
    status: approvalWasSet ? "stale" : "needs_review",
    approvedAt: null,
    approvedExportId: null,
    staleReason: approvalWasSet
      ? "Draft changed after approval and needs a fresh review."
      : null,
    updatedAt,
  });
}

function applySectionPatch(
  context: ResumePatchSectionContext,
  state: ResumePatchChangeState,
): ResumeDraftSection {
  const { patch } = context;
  switch (patch.operation) {
    case "replace_section_text":
      return replaceSectionText(context, state);
    case "replace_entry_date_range":
      return replaceEntryDateRange(context, state);
    case "replace_entry_summary":
      return replaceEntrySummary(context, state);
    case "insert_bullet":
      return insertBullet(context, state);
    case "update_bullet":
      return updateBullet(context, state);
    case "remove_bullet":
      return removeBullet(context, state);
    case "move_bullet":
      return moveBullet(context, state);
    case "replace_section_bullets":
      return replaceSectionBullets(context, state);
    case "move_entry":
      return moveEntry(context, state);
    case "reset_entry_order":
      return resetEntryOrder(context, state);
    case "toggle_include":
      return toggleInclude(context, state);
    case "set_lock":
      return setLock(context, state);
    default: {
      return assertNeverResumePatchOperation(patch.operation);
    }
  }
}
