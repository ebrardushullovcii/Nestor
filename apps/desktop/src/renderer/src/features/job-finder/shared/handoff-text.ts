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

/** Describe redactions for display without looking up the underlying values. */
export function describeRedactions(text: string): string {
  return text
    .replace(
      /\b(e-?mail(?: address)?):?\s+\[secret omitted\]/giu,
      "$1 (your saved email)",
    )
    .replace(/\b(as)\s+\[secret omitted\]/giu, "$1 your saved account")
    .replace(/\[secret omitted\]/giu, "your saved details");
}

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
function withoutControlRefs(text: string): string {
  return text
    .replace(QUOTED_CONTROL, "")
    .replace(NAMED_CONTROL, "this field")
    .replace(/[ \t]+([,.;:!?])/gu, "$1")
    .replace(/[ \t]{2,}/gu, " ");
}

/**
 * Profile and posting field names older Apply runs quoted in what they stored
 * for the person ("willing to relocate to Poland (preferredRelocationRegions
 * includes Poland)"). Apply is now told to write plain words, but rows saved
 * before that still hold the raw names, so they are read in words here.
 */
const SCHEMA_FIELD_WORDS: Readonly<Record<string, string>> = {
  authorizedWorkCountries: "your authorized work countries",
  preferredRelocationRegions: "your preferred relocation regions",
  limitedWorkPermissions: "your limited work permissions",
  requiresVisaSponsorship: "your visa sponsorship answer",
  willingToRelocate: "your relocation answer",
  willingToTravel: "your travel answer",
  remoteEligible: "your remote work answer",
  noticePeriodDays: "your notice period",
  availableStartDate: "your available start date",
  securityClearance: "your security clearance",
  workAuthorizationInOwnWords: "your work permission in your own words",
  workEligibility: "your work eligibility",
  applicantLocationRequirements: "location requirements",
  jobLocationType: "job location type",
};

// An optional possessive before the name ("their preferredRelocationRegions")
// is folded into the phrase, and so is a dotted parent
// ("workEligibility.authorizedWorkCountries"). A plural phrase takes
// "include", not the singular verb written after the one-word name.
const SCHEMA_FIELD = new RegExp(
  `(?:\\b(?:your|their|his|her|the (?:person|applicant|candidate)['’]s)\\s+)?` +
    `\\b(?:workEligibility\\.)?(${Object.keys(SCHEMA_FIELD_WORDS).join("|")})\\b` +
    `(\\s+includes\\b)?`,
  "gu",
);

/** Text with stored profile and posting field names in the person's words. */
function withoutSchemaFieldNames(text: string): string {
  return text.replace(
    SCHEMA_FIELD,
    (match, key: string, includes: string | undefined, offset: number) => {
      let words = SCHEMA_FIELD_WORDS[key] ?? match;
      if (includes) words += words.endsWith("s") ? " include" : " includes";
      const before = text.slice(0, offset);
      return before.trim() === "" || /[.!?]\s+$/u.test(before)
        ? words.charAt(0).toUpperCase() + words.slice(1)
        : words;
    },
  );
}

/**
 * What Apply handed over, in words for the person: each internal file handle
 * becomes the file's name (or what it is, when the name is not known), and
 * internal saved-answer keys, profile field names and control handles never
 * leak raw.
 */
export function handoffText(
  text: string,
  record: ApplicationDetails | null | undefined,
): string {
  const label = sanitizeReviewUserLabel(
    withoutSchemaFieldNames(withoutControlRefs(text)).replace(
      DOCUMENT_ID,
      (id) => documentName(id, record),
    ),
    { resolveDocumentName: (id) => documentName(id, record) },
  );
  return describeRedactions(label);
}

/** A question or step as the person reads it on a card. */
export const plainText = (text: string): string => handoffText(text, null);

/** Format answer/letter `groundedIn` notes for the person without raw internal keys. */
export function formatReviewGrounding(
  entries: readonly string[] | undefined,
  answerSource: string | null | undefined,
  record: ApplicationDetails | null | undefined,
): string[] {
  // Older runs packed the fact key and its source into a single entry.
  // Split those labels before humanizing, so equivalent names deduplicate.
  const notes = entries?.flatMap((entry) =>
    entry
      .split(/\bstored_fact\b/u)
      .map((part) => part.trim())
      .filter(Boolean),
  );
  return sanitizeReviewGroundingEntries(notes, {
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
