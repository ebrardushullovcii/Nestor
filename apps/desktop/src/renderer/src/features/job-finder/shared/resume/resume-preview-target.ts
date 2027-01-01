import {
  getResumeEntryFieldTargetId,
  getResumePreviewTargetContext,
} from "@nestor/contracts";

/**
 * A part of the rendered resume the person clicked: the field it draws
 * (`targetId`, as `data-resume-editor-target` names it in the editor), and
 * the section and entry it belongs to. A click on a whole section or entry
 * has no single field.
 */
export interface ResumePreviewTarget {
  targetId: string | null;
  sectionId: string | null;
  entryId: string | null;
}

const PREVIEW_TARGET_SELECTOR =
  "[data-resume-target-id], [data-resume-entry-id], [data-resume-section-id]";

/** The editable part under a click in the rendered resume, if any. */
export function previewTargetAt(
  node: EventTarget | null,
): ResumePreviewTarget | null {
  // The frame's nodes belong to its own window, so no `instanceof Element`.
  const element =
    node && typeof (node as Partial<Element>).closest === "function"
      ? (node as Element).closest<HTMLElement>(PREVIEW_TARGET_SELECTOR)
      : null;
  if (!element) return null;
  const targetId = element.dataset.resumeTargetId ?? null;
  const context = targetId ? getResumePreviewTargetContext(targetId) : null;
  const sectionId =
    element.dataset.resumeSectionId ?? context?.sectionId ?? null;
  const entryId = element.dataset.resumeEntryId ?? context?.entryId ?? null;
  // A whole entry opens on its title, the field that names it.
  return {
    targetId:
      targetId ??
      (sectionId && entryId
        ? getResumeEntryFieldTargetId(sectionId, entryId, "title")
        : null),
    sectionId,
    entryId,
  };
}
