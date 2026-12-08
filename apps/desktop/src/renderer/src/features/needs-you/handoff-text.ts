import {
  sanitizeReviewGroundingEntries,
  sanitizeReviewUserLabel,
  type ApplicationDetails,
} from "@nestor/contracts";

/**
 * Apply's own handle for a file it prepared or attached
 * (`document_resume_resume_7_draft_<sha>`, `document_asset_<id>`,
 * `document_cover_letter_7_v2_text`). Apply's model sometimes quotes one in
 * what it hands the person; it means nothing to them.
 */
const DOCUMENT_ID = /\bdocument_[A-Za-z0-9_-]+/gu;

/** The file a document handle stands for, as the person knows it. */
function documentName(
  id: string,
  record: ApplicationDetails | null | undefined,
): string {
  const attached = record?.reviewCard?.attachments.find(
    (file) => file.documentId === id,
  );
  if (attached) return attached.fileName;
  if (id.startsWith("document_resume_"))
    return record?.resumeFileName ?? "your resume file";
  if (id.startsWith("document_asset_")) return "your attached file";
  if (/letter/iu.test(id)) return "the cover letter";
  return "the prepared file";
}

/**
 * What Apply handed over, in words for the person: each internal file handle
 * becomes the file's name (or what it is, when the name is not known), and
 * internal saved-answer keys never leak raw.
 */
export function handoffText(
  text: string,
  record: ApplicationDetails | null | undefined,
): string {
  return sanitizeReviewUserLabel(
    text.replace(DOCUMENT_ID, (id) => documentName(id, record)),
    { resolveDocumentName: (id) => documentName(id, record) },
  );
}

/** Format answer/letter `groundedIn` notes for the person without raw internal keys. */
export function formatReviewGrounding(
  entries: readonly string[] | undefined,
  answerSource: string | null | undefined,
  record: ApplicationDetails | null | undefined,
): string[] {
  return sanitizeReviewGroundingEntries(entries, {
    answerSource,
    resolveDocumentName: (id) => documentName(id, record),
    humanizeFactKeys: true,
    dedupe: true,
  });
}

/** Format a review question or label without raw internal keys. */
export function formatReviewLabel(
  text: string,
  answerSource: string | null | undefined,
  record: ApplicationDetails | null | undefined,
): string {
  return sanitizeReviewUserLabel(text, {
    answerSource,
    resolveDocumentName: (id) => documentName(id, record),
  });
}
