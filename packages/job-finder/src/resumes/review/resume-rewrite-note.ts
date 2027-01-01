import type { ResumeDraft } from "@nestor/contracts";
import {
  makeTailorRef,
  TAILOR_APPLIED_NOTE_SOURCE_ID,
  TAILOR_REWRITE_NOTE_SOURCE_ID,
} from "../content/resume-tailoring-metadata";

/**
 * Attaches a candidate's direct rewrite note onto the draft so the existing
 * `save_resume` + `rewrite_resume` pipeline carries it straight to the resume
 * writer (surviving restarts while queued).
 */
export function attachUserRewriteNoteToDraft(
  draft: ResumeDraft,
  note: string,
): ResumeDraft {
  const trimmed = note.trim();
  if (!trimmed || draft.sections.length === 0) return draft;
  return {
    ...draft,
    sections: draft.sections.map((section, index) => {
      const cleaned = section.sourceRefs.filter(
        (ref) => ref.sourceId !== TAILOR_REWRITE_NOTE_SOURCE_ID,
      );
      if (index !== 0) return { ...section, sourceRefs: cleaned };
      return {
        ...section,
        sourceRefs: [
          ...cleaned,
          makeTailorRef(TAILOR_REWRITE_NOTE_SOURCE_ID, trimmed),
        ],
      };
    }),
  };
}

/** Reads any pending candidate rewrite note persisted inside a draft. */
export function extractUserRewriteNoteFromDraft(
  draft: ResumeDraft | null | undefined,
): string | null {
  if (!draft) return null;
  for (const section of draft.sections) {
    const match = section.sourceRefs.find(
      (ref) => ref.sourceId === TAILOR_REWRITE_NOTE_SOURCE_ID,
    );
    const value = match?.snippet?.trim();
    if (value) return value;
  }
  return null;
}

/** Removes any pending rewrite note ref from a draft without touching other refs. */
export function stripPendingUserRewriteNote(draft: ResumeDraft): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) => ({
      ...section,
      sourceRefs: section.sourceRefs.filter(
        (ref) => ref.sourceId !== TAILOR_REWRITE_NOTE_SOURCE_ID,
      ),
    })),
  };
}

/** A targeted revision keeps the original comparison, even when the profile
 * has since changed. Only the pending instruction becomes the applied note. */
export function recordAppliedRevision(
  draft: ResumeDraft,
  note: string,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section, index) => {
      const sourceRefs = section.sourceRefs.filter(
        (ref) =>
          ref.sourceId !== TAILOR_REWRITE_NOTE_SOURCE_ID &&
          ref.sourceId !== TAILOR_APPLIED_NOTE_SOURCE_ID,
      );
      if (index === 0 && note.trim())
        sourceRefs.push(makeTailorRef(TAILOR_APPLIED_NOTE_SOURCE_ID, note));
      return { ...section, sourceRefs };
    }),
  };
}
