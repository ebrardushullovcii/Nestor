import type { ApplicationReviewAnswer } from "./apply";

/**
 * Purely standalone site/job-board search-box labels (never applicant form
 * questions). Used both at DOM capture time and when rendering an Answer Sheet.
 */
const STANDALONE_SEARCH_PROMPT_RE =
  /^(?:search|search\s+(?:jobs?|roles?|positions?|openings?|vacancies|careers?|opportunities|listings?|offers?|keywords?|here|site|by\s+[\p{L}\p{N}\s-]{1,40})|filter(?:\s+(?:jobs?|roles?|positions?|openings?|offers?|listings?|by\s+[\p{L}\p{N}\s-]{1,40}))?|find\s+(?:jobs?|roles?|a\s+job|openings?)|keyword(?:s)?|szukaj(?:\s+[\p{L}\p{N}\s-]{1,30})?|suche(?:n)?(?:\s+[\p{L}\p{N}\s-]{1,30})?|rechercher(?:\s+[\p{L}\p{N}\s-]{1,30})?|buscar(?:\s+[\p{L}\p{N}\s-]{1,30})?)$/iu;

const LISTING_SEARCH_PATH_RE =
  /^\/(?:jobs|careers|search|openings|positions|vacancies|listings|offers)(?:\/(?:search|all|list))?\/?$/iu;

const INTERNAL_ANSWER_LIBRARY_KEY_RE = /\banswerLibrary\.([A-Za-z0-9_-]+)\b/gu;

const INTERNAL_FORM_ANSWER_ID_RE = /\bform_answer_\d+\b/gu;

const INTERNAL_DOCUMENT_ID_RE = /\bdocument_[A-Za-z0-9_-]+/gu;

const INTERNAL_FACT_KEY_LABELS: Readonly<Record<string, string>> = {
  "profile.fullName": "Profile full name",
  "profile.firstName": "Profile first name",
  "profile.lastName": "Profile last name",
  "profile.email": "Profile email",
  "profile.phone": "Profile phone",
  "profile.backupPhone": "Profile backup phone",
  "profile.linkedinUrl": "Profile LinkedIn",
  "profile.githubUrl": "Profile GitHub",
  "profile.portfolioUrl": "Profile portfolio",
  "profile.websiteUrl": "Profile website",
  "profile.currentLocation": "Profile location",
  "profile.location": "Profile location",
  "contactFacts.fullName": "Profile full name",
  "contactFacts.firstName": "Profile first name",
  "contactFacts.lastName": "Profile last name",
  "contactFacts.email": "Profile email",
  "contactFacts.phone": "Profile phone",
  "contactFacts.linkedinUrl": "Profile LinkedIn",
  "contactFacts.githubUrl": "Profile GitHub",
  "contactFacts.portfolioUrl": "Profile portfolio",
  "phoneFacts.primary.number": "Profile primary phone",
  "phoneFacts.primary.callingCode": "Profile phone calling code",
  "phoneFacts.primary.localNumber": "Profile primary phone",
  "phoneFacts.backup.number": "Profile backup phone",
  "phoneFacts.backup.callingCode": "Profile backup phone calling code",
  "postalAddress.street": "Profile street address",
  "postalAddress.city": "Profile city",
  "postalAddress.postalCode": "Profile postal code",
  "postalAddress.country": "Profile country",
  "postalAddress.state": "Profile state/region",
  "location.current": "Profile location",
  "location.country": "Profile country",
  "location.city": "Profile city",
  "preferences.compensation": "Profile pay preference",
};

function stripLabelPunctuation(text: string): string {
  return text
    .trim()
    .replace(/^[\s*:–—-]+|[\s*:?!.…–—-]+$/gu, "")
    .replace(/\s+/gu, " ");
}

/**
 * True when a short direct label or placeholder names a standalone site/board
 * search input rather than an application question.
 */
export function isStandaloneSearchBoxLabel(text: string): boolean {
  const cleaned = stripLabelPunctuation(text);
  if (!cleaned || cleaned.length > 60) return false;
  return STANDALONE_SEARCH_PROMPT_RE.test(cleaned);
}

function fieldKeyPathname(fieldKey: string | undefined): string | null {
  if (!fieldKey) return null;
  const rawUrl = fieldKey.split("|")[0];
  if (!rawUrl) return null;
  const parsed = URL.parse(rawUrl);
  return parsed ? parsed.pathname : null;
}

function pageUrlPathname(url: string | null | undefined): string | null {
  if (!url) return null;
  const parsed = URL.parse(url);
  return parsed ? parsed.pathname : null;
}

/**
 * Conservatively identifies obvious non-application search-box noise captured
 * from an aggregator/careers listing filter input (e.g. typing a keyword like
 * "Kotlin" into a `/jobs` search box before opening the actual job form).
 */
export function isNonApplicationSearchAnswer(
  answer: Pick<
    ApplicationReviewAnswer,
    "fieldKey" | "control" | "question" | "sourceId" | "written"
  >,
  cardPageUrl?: string | null,
): boolean {
  if (answer.control && answer.control !== "text") return false;
  const question = answer.question.trim();
  if (!question) return false;
  if (isStandaloneSearchBoxLabel(question)) return true;

  const segments = question
    .split(/\s+—\s+/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const hasSearchSegment = segments.some((segment) =>
    isStandaloneSearchBoxLabel(segment),
  );
  if (!hasSearchSegment) return false;

  if (answer.sourceId?.startsWith("observed.")) return true;

  const fieldPath = fieldKeyPathname(answer.fieldKey);
  const cardPath = pageUrlPathname(cardPageUrl);
  if (
    fieldPath &&
    LISTING_SEARCH_PATH_RE.test(fieldPath) &&
    (!cardPath || cardPath !== fieldPath)
  ) {
    return true;
  }
  return false;
}

export interface ReviewGroundingSanitizeOptions {
  /** Human-readable provenance label for this answer (e.g. `your saved answer "..."`). */
  answerSource?: string | null | undefined;
  /** Map from saved-answer ID (e.g. `form_answer_31`) to its human-readable question text. */
  savedAnswersById?: ReadonlyMap<string, string> | undefined;
  /** Optional resolver turning `document_*` handles into display filenames. */
  resolveDocumentName?: ((documentId: string) => string) | undefined;
  /** When true (UI display), also turn raw dotted fact keys (`profile.fullName`) into readable labels. */
  humanizeFactKeys?: boolean | undefined;
  /** When true, deduplicate all identical entries case-insensitively (default only deduplicates entries rewritten from internal keys). */
  dedupe?: boolean | undefined;
}

function fallbackDocumentName(documentId: string): string {
  if (documentId.startsWith("document_resume_")) return "your resume file";
  if (documentId.startsWith("document_asset_")) return "your attached file";
  if (/letter/iu.test(documentId)) return "the cover letter";
  return "the prepared file";
}

function savedAnswerLabelForId(
  id: string,
  options?: ReviewGroundingSanitizeOptions,
): string {
  const lookedUp = options?.savedAnswersById?.get(id)?.trim();
  if (lookedUp) return `your saved answer "${lookedUp}"`;
  const source = options?.answerSource?.trim();
  if (source && /^your saved answer\b/iu.test(source)) return source;
  return "your saved answer";
}

function replaceInternalTokensInText(
  text: string,
  options?: ReviewGroundingSanitizeOptions,
): string {
  let out = text.trim();
  if (!out) return "";

  const standaloneAnswerLibrary = /^answerLibrary\.([A-Za-z0-9_-]+)$/u.exec(
    out,
  );
  if (standaloneAnswerLibrary) {
    return savedAnswerLabelForId(standaloneAnswerLibrary[1]!, options);
  }
  const standaloneFormAnswer = /^(form_answer_\d+)$/u.exec(out);
  if (standaloneFormAnswer) {
    return savedAnswerLabelForId(standaloneFormAnswer[1]!, options);
  }

  // Collapse prefixes like "Saved answer form_answer_32: ..." or
  // "Saved answer answerLibrary.form_answer_32: ..." without duplicating "saved answer".
  out = out.replace(
    /\b(saved\s+answer)\s+(?:answerLibrary\.)?(?:form_answer_\d+|[A-Za-z0-9_-]*form_answer_\d+)\b/giu,
    "$1",
  );
  out = out.replace(INTERNAL_ANSWER_LIBRARY_KEY_RE, (_match, id: string) =>
    savedAnswerLabelForId(id, options),
  );
  out = out.replace(INTERNAL_FORM_ANSWER_ID_RE, (id) =>
    savedAnswerLabelForId(id, options),
  );
  out = out.replace(INTERNAL_DOCUMENT_ID_RE, (id) =>
    options?.resolveDocumentName
      ? options.resolveDocumentName(id)
      : fallbackDocumentName(id),
  );

  if (options?.humanizeFactKeys) {
    const exactFact = INTERNAL_FACT_KEY_LABELS[out];
    if (exactFact) return exactFact;
    for (const [key, label] of Object.entries(INTERNAL_FACT_KEY_LABELS)) {
      if (out.includes(key)) {
        out = out.replace(
          new RegExp(`\\b${key.replace(/\./gu, "\\.")}\\b`, "gu"),
          label,
        );
      }
    }
  }

  return out.replace(/\s{2,}/gu, " ").trim();
}

/**
 * Sanitize a single user-facing provenance or label string so internal keys
 * like `answerLibrary.form_answer_31` or `document_resume_*` never leak to the UI.
 */
export function sanitizeReviewUserLabel(
  text: string,
  options?: ReviewGroundingSanitizeOptions,
): string {
  return replaceInternalTokensInText(text, options);
}

/**
 * Sanitize and deduplicate `groundedIn` provenance footnotes for persistence or display.
 */
export function sanitizeReviewGroundingEntries(
  entries: readonly string[] | undefined,
  options?: ReviewGroundingSanitizeOptions,
): string[] {
  if (!entries?.length) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of entries) {
    const trimmed = raw.trim();
    const cleaned = replaceInternalTokensInText(trimmed, options);
    if (!cleaned) continue;
    const dedupeKey = cleaned.toLowerCase();
    if ((options?.dedupe || cleaned !== trimmed) && seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    result.push(cleaned);
  }
  return result;
}
