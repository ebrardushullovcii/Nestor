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
 * Apply's handle for one control on the page (`c3`, `c12`), quoted in its
 * narration: "The prior-employment question (c3) is required". The person
 * never sees those handles, so a quoted one is dropped with its brackets,
 * and "control c3" / "field c3" reads as "this field".
 */
// Handles are lowercase: "(C1)" is a language level, never a control.
const QUOTED_CONTROL =
  /\s*[([]\s*(?:(?:[Cc]ontrol|[Ff]ield|[Rr]ef|[Ii][Dd])\s*[:#]?\s*)?c\d{1,4}\s*[)\]]/gu;
const NAMED_CONTROL =
  /\b(?:[Tt]he\s+)?(?:[Cc]ontrol|[Ff]ield|[Rr]ef)\s+[:#]?c\d{1,4}\b/gu;

/** Text without Apply's control handles, with spacing and punctuation intact. */
export function withoutControlRefs(text: string): string {
  return text
    .replace(QUOTED_CONTROL, "")
    .replace(NAMED_CONTROL, "this field")
    .replace(/[ \t]+([,.;:!?])/gu, "$1")
    .replace(/[ \t]{2,}/gu, " ");
}

/**
 * What Apply handed over, in words for the person: each internal file handle
 * becomes the file's name (or what it is, when the name is not known), and
 * internal saved-answer keys and control handles never leak raw.
 */
export function handoffText(
  text: string,
  record: ApplicationDetails | null | undefined,
): string {
  return sanitizeReviewUserLabel(
    withoutControlRefs(text).replace(DOCUMENT_ID, (id) =>
      documentName(id, record),
    ),
    { resolveDocumentName: (id) => documentName(id, record) },
  );
}

/** A question or step as the person reads it on a card. */
export const plainText = (text: string): string => handoffText(text, null);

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
