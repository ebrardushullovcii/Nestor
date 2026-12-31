import { ResumeProposalValidationError } from "@nestor/ai-providers";
import type { ResumeDraft, ResumeDraftSourceRef } from "@nestor/contracts";
import { formatEntryDateRange } from "./resume-entry-dates";

export const ENTRY_LANGUAGE_FIELDS = [
  "title",
  "subtitle",
  "location",
  "dateRange",
  "summary",
] as const;

export function resumeLanguageFields(source: ResumeDraft, forRevision = false) {
  const draft = structuredClone(source);
  const fields: Array<{
    id: string;
    text: string;
    write: (text: string) => void;
  }> = [];
  function add(
    id: string,
    text: string | null | undefined,
    write: (text: string) => void,
  ) {
    // A blank field needs no translation but can be filled by a revision.
    if (text?.trim() || forRevision)
      fields.push({ id, text: text ?? "", write });
  }
  if (draft.identity) {
    const identity = draft.identity;
    add("headline", identity.headline, (text) => {
      identity.headline = text;
    });
  }
  function keepOriginal(
    id: string,
    text: string | null,
    refs: ResumeDraftSourceRef[],
  ) {
    if (!text) return;
    const sourceId = `draft:${draft.id}:field:${id}`;
    if (!refs.some((ref) => ref.sourceId === sourceId))
      refs.push({
        id: sourceId,
        sourceKind: "resume",
        sourceId,
        snippet: text,
      });
  }
  for (const section of draft.sections) {
    add(`${section.id}:label`, section.label, (text) => {
      section.label = text;
    });
    add(`${section.id}:text`, section.text, (text) => {
      keepOriginal(`${section.id}:text`, section.text, section.sourceRefs);
      section.text = text;
      section.origin = "ai_generated";
    });
    for (const bullet of section.bullets)
      add(bullet.id, bullet.text, (text) => {
        keepOriginal(bullet.id, bullet.text, bullet.sourceRefs);
        bullet.text = text;
        bullet.origin = "ai_generated";
      });
    for (const entry of section.entries) {
      for (const key of ENTRY_LANGUAGE_FIELDS) {
        const displayed =
          forRevision && key === "dateRange"
            ? formatEntryDateRange(entry, draft)
            : entry[key];
        add(`${entry.id}:${key}`, displayed, (text) => {
          if (
            key === "summary" ||
            key === "title" ||
            (forRevision && key === "dateRange")
          )
            keepOriginal(`${entry.id}:${key}`, displayed, entry.sourceRefs);
          entry[key] = text;
          entry.origin = "ai_generated";
        });
      }
      for (const bullet of entry.bullets)
        add(bullet.id, bullet.text, (text) => {
          keepOriginal(bullet.id, bullet.text, bullet.sourceRefs);
          bullet.text = text;
          bullet.origin = "ai_generated";
        });
    }
  }
  return { draft, fields };
}

/** Apply the writer's named replacements to the existing draft. Reuse the
 * stable text addresses without running a translation or rebuilding sections. */
export function applyResumeFieldEdits(
  source: ResumeDraft,
  edits: readonly { fieldId: string; text: string }[],
): ResumeDraft {
  const { draft, fields } = resumeLanguageFields(source, true);
  const targets = new Map(fields.map((field) => [field.id, field]));
  const changes = new Map<string, string>();
  edits.forEach(({ fieldId, text }, index) => {
    const field = targets.get(fieldId);
    if (!field) {
      const message = `Unknown resume field '${fieldId}'. Use a currentResume.editableFieldIds value.`;
      throw new ResumeProposalValidationError(message, [
        {
          code: "resume_field_unknown",
          message,
          path: ["edits", index, "fieldId"],
        },
      ]);
    }
    changes.set(fieldId, text);
  });
  for (const [id, text] of changes) {
    const field = targets.get(id)!;
    if (field.text !== text) field.write(text);
  }
  return draft;
}

export function collectResumeRevisionFields(draft: ResumeDraft) {
  return resumeLanguageFields(draft, true).fields.map(({ id, text }) => ({
    id,
    text,
  }));
}

export function collectResumeLanguageFields(draft: ResumeDraft) {
  return resumeLanguageFields(draft).fields.map(({ id, text }) => ({
    id,
    text,
  }));
}
