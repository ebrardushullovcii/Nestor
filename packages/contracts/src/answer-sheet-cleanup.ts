import type { ApplicationReviewAnswer } from "./apply";
import { resumeDocumentReference } from "./application-documents";

/**
 * Purely standalone site/job-board search-box labels (never applicant form
 * questions). Used both at DOM capture time and when rendering an Answer Sheet.
 */
const STANDALONE_SEARCH_PROMPT_RE =
  /^(?:search|search\s+(?:jobs?|roles?|positions?|openings?|vacancies|careers?|opportunities|listings?|offers?|keywords?|here|site|by\s+[\p{L}\p{N}\s-]{1,40})|filter(?:\s+(?:jobs?|roles?|positions?|openings?|offers?|listings?|by\s+[\p{L}\p{N}\s-]{1,40}))?|find\s+(?:jobs?|roles?|a\s+job|openings?)|szukaj(?:\s+[\p{L}\p{N}\s-]{1,30})?|suche(?:n)?(?:\s+[\p{L}\p{N}\s-]{1,30})?|rechercher(?:\s+[\p{L}\p{N}\s-]{1,30})?|buscar(?:\s+[\p{L}\p{N}\s-]{1,30})?)$/iu;

const LISTING_SEARCH_PATH_RE =
  /^\/(?:jobs|careers|search|openings|positions|vacancies|listings|offers)(?:\/(?:search|all|list))?\/?$/iu;

const INTERNAL_ANSWER_LIBRARY_KEY_RE = /\banswerLibrary\.([A-Za-z0-9_-]+)\b/gu;

const INTERNAL_FORM_ANSWER_ID_RE = /\bform_answer_\d+\b/gu;

const INTERNAL_DOCUMENT_ID_RE = /\bdocument_[A-Za-z0-9_-]+/gu;

const INTERNAL_FACT_KEY_LABELS: Readonly<Record<string, string>> = {
  "profile.fullName": "Profile full name",
  "profile.firstName": "Profile first name",
  "profile.middleName": "Profile middle name",
  "profile.lastName": "Profile last name",
  "profile.preferredDisplayName": "Profile preferred name",
  "profile.email": "Profile email",
  "profile.secondaryEmail": "Profile secondary email",
  "profile.phone": "Profile phone",
  "profile.backupPhone": "Profile backup phone",
  "profile.linkedinUrl": "Profile LinkedIn",
  "profile.githubUrl": "Profile GitHub",
  "profile.portfolioUrl": "Profile portfolio",
  "profile.personalWebsiteUrl": "Profile website",
  "profile.websiteUrl": "Profile website",
  "profile.currentLocation": "Profile location",
  "profile.currentCity": "Profile city",
  "profile.currentRegion": "Profile state/region",
  "profile.currentCountry": "Profile country",
  "profile.location": "Profile location",
  "contactFacts.fullName": "Profile full name",
  "contactFacts.firstName": "Profile first name",
  "contactFacts.middleName": "Profile middle name",
  "contactFacts.lastName": "Profile last name",
  "contactFacts.preferredName": "Profile preferred name",
  "contactFacts.email": "Profile email",
  "contactFacts.secondaryEmail": "Profile secondary email",
  "contactFacts.phone.number": "Profile primary phone",
  "contactFacts.phone.callingCode": "Profile phone calling code",
  "contactFacts.phone.localNumber": "Profile primary phone",
  "contactFacts.phone.country": "Profile phone country",
  "contactFacts.phone": "Profile phone",
  "contactFacts.backupPhone.number": "Profile backup phone",
  "contactFacts.backupPhone.callingCode": "Profile backup phone calling code",
  "contactFacts.backupPhone.localNumber": "Profile backup phone",
  "contactFacts.backupPhone": "Profile backup phone",
  "contactFacts.urls.professionalProfile": "Profile LinkedIn",
  "contactFacts.urls.codeProfile": "Profile GitHub",
  "contactFacts.urls.portfolio": "Profile portfolio",
  "contactFacts.urls.website": "Profile website",
  "contactFacts.urls.other": "Profile links",
  "contactFacts.linkedinUrl": "Profile LinkedIn",
  "contactFacts.githubUrl": "Profile GitHub",
  "contactFacts.portfolioUrl": "Profile portfolio",
  "links.professionalProfile": "Profile LinkedIn",
  "links.codeProfile": "Profile GitHub",
  "links.portfolio": "Profile portfolio",
  "links.website": "Profile website",
  "links.other": "Profile links",
  "name.full": "Profile full name",
  "name.first": "Profile first name",
  "name.middle": "Profile middle name",
  "name.last": "Profile last name",
  "name.preferred": "Profile preferred name",
  "phoneFacts.primary.number": "Profile primary phone",
  "phoneFacts.primary.callingCode": "Profile phone calling code",
  "phoneFacts.primary.localNumber": "Profile primary phone",
  "phoneFacts.primary.country": "Profile phone country",
  "phoneFacts.backup.number": "Profile backup phone",
  "phoneFacts.backup.callingCode": "Profile backup phone calling code",
  "phoneFacts.backup.localNumber": "Profile backup phone",
  "postalAddress.street": "Profile street address",
  "postalAddress.city": "Profile city",
  "postalAddress.region": "Profile state/region",
  "postalAddress.postalCode": "Profile postal code",
  "postalAddress.country": "Profile country",
  "postalAddress.state": "Profile state/region",
  "location.current": "Profile location",
  "location.country": "Profile country",
  "location.region": "Profile state/region",
  "location.city": "Profile city",
  "location.timeZone": "Profile time zone",
  "preferences.compensation": "Profile pay preference",
};

const SORTED_FACT_KEY_ENTRIES: ReadonlyArray<readonly [string, string]> =
  Object.entries(INTERNAL_FACT_KEY_LABELS).sort(
    (a, b) => b[0].length - a[0].length,
  );

const FALLBACK_CONTACT_URL_KEY_RE =
  /\b(?:contactFacts\.urls|links)\.([A-Za-z][A-Za-z0-9_]*)\b/gu;

function humanizeSlugWords(slug: string): string {
  return slug
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/[_-]+/gu, " ")
    .toLowerCase()
    .trim();
}

const COOKIE_CONSENT_RECRUITING_CONTEXT_RE =
  /\b(?:candidate|applicant|application|recruit(?:ing|ment)?|hiring|job\s+alert|talent\s+pool|background\s+check|employment|resume|cv|career\s+opportunit|personal\s+data|data\s+process(?:ing)?|data\s+protection|privacy\s+(?:policy|notice|statement)|gdpr|terms\s+(?:of\s+(?:service|use)|and\s+conditions)|authori[sz]e)\b/iu;

const COOKIE_CONSENT_EXPLICIT_RE =
  /\b(?:this\s+(?:web)?site\s+uses\s+cookies|cookie\s+(?:consent|preferences?|policy\s+preferences?)|manage\s+consent\s+preferences|(?:accept|reject|allow)\s+(?:all\s+)?cookies)\b/iu;

const COOKIE_CATEGORY_TOGGLE_RE =
  /\b(?:strictly\s+necessary|necessary|essential|functional|functionality|performance|targeting|advertising|analytics|marketing|statistics|unclassified|personalization)\s+cookies?\b/iu;

const COOKIE_DESCRIPTION_RE =
  /\bcookies?\s+(?:help\s+make\s+a\s+website|are\s+used\s+to|enable\s+core|allow\s+us\s+to\s+count|collect\s+information)\b/iu;

const COOKIE_CMP_MARKER_RE =
  /\b(?:consent\s+selection|cookiebot|onetrust|trustarc|cookieyes|consent\s+preferences)\b/iu;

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

/**
 * Conservatively identifies website cookie-consent banner checkboxes/toggles
 * (Cookiebot, OneTrust, etc.) so they do not clutter Answer Sheets or filled
 * application reviews. Never matches applicant/recruitment privacy notices.
 */
export function isCookieConsentControlAnswer(
  answer: Pick<
    ApplicationReviewAnswer,
    "control" | "question" | "sourceId" | "written"
  >,
): boolean {
  if (
    answer.control &&
    answer.control !== "checkbox" &&
    answer.control !== "radio"
  ) {
    return false;
  }
  const question = answer.question.trim();
  if (!question) return false;
  if (COOKIE_CONSENT_RECRUITING_CONTEXT_RE.test(question)) return false;
  if (COOKIE_CONSENT_EXPLICIT_RE.test(question)) return true;
  if (COOKIE_CATEGORY_TOGGLE_RE.test(question)) return true;
  if (COOKIE_DESCRIPTION_RE.test(question)) return true;
  if (/\bcookies?\b/iu.test(question) && COOKIE_CMP_MARKER_RE.test(question)) {
    return true;
  }
  return false;
}

const EMPLOYER_ONLY_SUMMARY_METADATA_LABEL_RE =
  /^(?:company|company\s+size|team\s+size|size|founded|funding|stage|department|team|division|organization|job\s+type|employment\s+type|contract\s+type|role\s+type|type|workplace|workplace\s+type|work\s+mode|work\s+arrangement|remote|remote\s+policy|posted|date\s+posted|updated|equity|experience\s+level|seniority|level|tech\s+stack|technologies|stack|office|offices|headquarters|hq|careers\s+nav|about|benefits|perks|investors|industry|sector|batch|hiring\s+manager|recruiter|job\s+id|requisition\s+id)$/iu;

const LISTING_AMBIGUOUS_SUMMARY_LABEL_RE =
  /^(?:salary|salary\s+range|compensation|pay|experience|visa\s+sponsorship|sponsorship|skills|location|locations|website)$/iu;

const REVIEW_SUMMARY_PATH_RE =
  /(?:^|\/)(?:review|summary|confirm(?:ation)?)(?:\/|$)/iu;

/**
 * Conservatively identifies read-only `<dl>` job-posting metadata rows
 * captured from listing pages (`observed.summary_*` / `|summary:*` /
 * `"shown in the form summary"`) while preserving genuine multi-step
 * application Review summary rows (e.g. Workday Step 3 of 3).
 */
export function isJobPostingSummaryMetadataAnswer(
  answer: Pick<
    ApplicationReviewAnswer,
    "fieldKey" | "question" | "sourceId" | "written"
  > & {
    source?: string | null | undefined;
    groundedIn?: readonly string[] | undefined;
  },
  cardPageUrl?: string | null,
): boolean {
  if (answer.written === true) return false;
  if (answer.groundedIn && answer.groundedIn.length > 0) return false;
  const isObservedSummary =
    Boolean(answer.sourceId?.startsWith("observed.summary_")) ||
    Boolean(answer.fieldKey?.includes("|summary:")) ||
    answer.source === "shown in the form summary";
  if (!isObservedSummary) return false;

  const fieldPath = fieldKeyPathname(answer.fieldKey);
  const cardPath = pageUrlPathname(cardPageUrl);
  if (fieldPath && cardPath && fieldPath !== cardPath) {
    return true;
  }

  const label = stripLabelPunctuation(answer.question);
  if (!label) return true;
  if (EMPLOYER_ONLY_SUMMARY_METADATA_LABEL_RE.test(label)) return true;
  const onReviewPath = Boolean(
    (fieldPath && REVIEW_SUMMARY_PATH_RE.test(fieldPath)) ||
    (cardPath && REVIEW_SUMMARY_PATH_RE.test(cardPath)),
  );
  if (onReviewPath) return false;
  return LISTING_AMBIGUOUS_SUMMARY_LABEL_RE.test(label);
}

/**
 * Combined conservative filter for obvious non-application page chrome noise
 * (job-board search boxes, website cookie-consent banner toggles, and
 * read-only job-posting metadata summary rows).
 */
export function isNonApplicationFormNoiseAnswer(
  answer: Pick<
    ApplicationReviewAnswer,
    "fieldKey" | "control" | "question" | "sourceId" | "written"
  > & {
    source?: string | null | undefined;
    groundedIn?: readonly string[] | undefined;
  },
  cardPageUrl?: string | null,
): boolean {
  return (
    isNonApplicationSearchAnswer(answer, cardPageUrl) ||
    isCookieConsentControlAnswer(answer) ||
    isJobPostingSummaryMetadataAnswer(answer, cardPageUrl)
  );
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
  if (resumeDocumentReference(documentId)) return "your resume file";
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
    for (const [key, label] of SORTED_FACT_KEY_ENTRIES) {
      if (out.includes(key)) {
        out = out.replace(
          new RegExp(`\\b${key.replace(/\./gu, "\\.")}\\b`, "gu"),
          label,
        );
      }
    }
    out = out.replace(FALLBACK_CONTACT_URL_KEY_RE, (_match, slug: string) => {
      const words = humanizeSlugWords(slug);
      return words ? `Profile ${words} link` : "Profile link";
    });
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
