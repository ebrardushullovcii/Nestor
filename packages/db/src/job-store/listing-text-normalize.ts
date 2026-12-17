import type { EmployerPageLocationEvidence } from "@nestor/contracts";

/**
 * Source-generic text normalization for comparing re-scraped listing cards and
 * descriptions against already-persisted rows without treating volatile clock
 * badges, applicant counters, CDN logo lines, or rotating recommendation
 * footers as material posting edits.
 */

export function normalizeListingWhitespace(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

export const CARD_VOLATILE_BADGE_LINE =
  /^(?:(?:(?:Posted|Reposted|Updated|Active|Published)\s*:?\s*(?:[^\p{L}\p{N}<]+\s*)?)?(?:(?:(?:about|over|almost|nearly|less\s+than|more\s+than)\s+)?(?:(?:<\s*)?\d+\+?|an?)\s*(?:seconds?|secs?|sec|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mos?|years?|yrs?|yr|s|m|h|d|w|mo|y)\s+ago|today|yesterday|just\s+now|just\s+posted)|(?:Posted|Reposted|Updated|Active|Published)\s*:?\s*(?:[^\p{L}\p{N}<]+\s*)?(?:<\s*)?\d+\+?\s*(?:secs?|mins?|hrs?|days?|weeks?|wks?|months?|mos?|yrs?|s|m|h|d|w|mo|y)|(?:Posted|Updated|Published):\s+\d{4}-\d{2}-\d{2}|Be\s+an\s+Early\s+Applicant|Early\s+applicant|Actively\s+(?:hiring|recruiting)|Easy\s+Apply|Be\s+among\s+the\s+first\s+\d+\s+applicants?|(?:Over\s+)?\d+\+?\s+(?:applicants?|people\s+clicked\s+apply))$/iu;

const PRE_SECONDS_V3_CARD_VOLATILE_BADGE_LINE =
  /^(?:(?:(?:Posted|Reposted|Updated|Active|Published)\s*:?\s*(?:[^\p{L}\p{N}<]+\s*)?)?(?:(?:(?:<\s*)?\d+\+?|an?)\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mos?|m|h|d|w|mo)\s+ago|today|yesterday|just\s+now)|(?:Posted|Updated|Published):\s+\d{4}-\d{2}-\d{2}|Be\s+an\s+Early\s+Applicant|Early\s+applicant|Actively\s+(?:hiring|recruiting)|Easy\s+Apply|Be\s+among\s+the\s+first\s+\d+\s+applicants?|(?:Over\s+)?\d+\+?\s+(?:applicants?|people\s+clicked\s+apply))$/iu;

const LEGACY_V3_CARD_VOLATILE_BADGE_LINE =
  /^(?:(?:(?:Posted|Reposted|Updated|Active)\s+)?(?:(?:<\s*)?\d+\+?\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mos?|m|h|d|w|mo)\s+ago|today|yesterday|just\s+now)|Posted:\s+\d{4}-\d{2}-\d{2}|Be\s+an\s+Early\s+Applicant|Early\s+applicant|Be\s+among\s+the\s+first\s+\d+\s+applicants?|(?:Over\s+)?\d+\+?\s+applicants?)$/iu;

const INLINE_PARENTHESIZED_AGE_BADGE =
  /\(\s*(?:(?:posted|reposted|updated|active|published)\s*:?\s*)?(?:(?:(?:about|over|almost|nearly|less\s+than|more\s+than)\s+)?(?:(?:<\s*)?\d+\+?|an?)\s*(?:seconds?|secs?|sec|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mos?|years?|yrs?|yr)\s+ago|today|yesterday|just\s+now|just\s+posted)\s*\)/giu;

const PRE_SECONDS_INLINE_PARENTHESIZED_AGE_BADGE =
  /\(\s*(?:(?:posted|reposted|updated|active|published)\s*:?\s*)?(?:(?:(?:about|over|almost|less\s+than)\s+)?(?:(?:<\s*)?\d+\+?|an?)\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mos?)\s+ago|today|yesterday|just\s+now)\s*\)/giu;

const TRAILING_RECOMMENDATION_HEADING =
  /^(?:#{1,6}\s+)?(?:\*\*)?(?:similar\s+jobs|similar\s+companies\s+hiring|related\s+jobs|recommended\s+jobs|more\s+jobs\s+like\s+this|people\s+also\s+viewed|jobs\s+you\s+may\s+like|explore\s+top\s+content[^\n]*)(?:\*\*)?:?$/iu;

const SECTION_HEADING_LINE = /^(?:#{1,6}\s+\S|\*\*[^*]{2,80}\*\*:?$)/u;

const TRAILING_FOOTER_NAV_LINE =
  /(?:privacy\s+policy.*terms\s+of\s+service|terms\s+of\s+service.*privacy\s+policy|report\s+job|view\s+all\s+jobs\s+at\s+\S)/iu;

const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(https?:\/\/[^)]+\)/giu;

const BARE_IMAGE_URL_RE =
  /https?:\/\/\S+\.(?:png|jpe?g|webp|gif|svg|avif|ico)(?:\?\S*)?/giu;

const PROSE_SUMMARY_METADATA_KEY =
  /^(?:(?:result[- ]?card|listing[- ]?card|card|role|job|posting)\s+)?(?:summary|blurb|snippet|excerpt|overview|description)(?:\s+from\s+[^:]{1,40})?:/iu;

function normalizeCardTextWithBadgePattern(
  value: string,
  badgePattern: RegExp,
  inlineAgePattern: RegExp | null,
): string {
  const cleanedLines: string[] = [];
  for (const rawLine of value.replace(/\r\n?/gu, "\n").split("\n")) {
    const cleaned = inlineAgePattern
      ? rawLine.replace(inlineAgePattern, " ")
      : rawLine;
    const trimmed = cleaned.trim();
    if (!trimmed || badgePattern.test(trimmed)) continue;
    if (/\s*[•·|]\s*/u.test(trimmed)) {
      const parts = trimmed
        .split(/\s*[•·|]\s*/u)
        .map((part) => part.trim())
        .filter((part) => part && !badgePattern.test(part));
      if (parts.length > 0) cleanedLines.push(parts.join(" | "));
    } else {
      cleanedLines.push(trimmed);
    }
  }
  return normalizeListingWhitespace(cleanedLines.join("\n"));
}

export function normalizeCardText(value: string): string {
  return normalizeCardTextWithBadgePattern(
    value,
    CARD_VOLATILE_BADGE_LINE,
    INLINE_PARENTHESIZED_AGE_BADGE,
  );
}

/** Pre-seconds/years-age `v3:` card text normalizer for silent baseline upgrades. */
export function normalizePreSecondsV3CardText(value: string): string {
  return normalizeCardTextWithBadgePattern(
    value,
    PRE_SECONDS_V3_CARD_VOLATILE_BADGE_LINE,
    PRE_SECONDS_INLINE_PARENTHESIZED_AGE_BADGE,
  );
}

/** Pre-inline-age `v3:` card text normalizer for silent baseline upgrades. */
export function normalizePreInlineAgeV3CardText(value: string): string {
  return normalizeCardTextWithBadgePattern(
    value,
    PRE_SECONDS_V3_CARD_VOLATILE_BADGE_LINE,
    null,
  );
}

/** Pre-expansion `v3:` card text normalizer for silent baseline upgrades. */
export function normalizeLegacyV3CardText(value: string): string {
  return normalizeCardTextWithBadgePattern(
    value,
    LEGACY_V3_CARD_VOLATILE_BADGE_LINE,
    null,
  );
}

/**
 * Normalizes location strings for repeat-merge comparison so separator
 * formatting variance ("Milan • Bari • Rome, Italy" vs "Milan, Bari, Rome, Italy"
 * or "Poland – Remote" vs "Poland - Remote") does not spuriously invalidate fit,
 * while any added, removed, or changed location word still compares unequal.
 */
export function normalizeLocationForCompare(value: string): string {
  return value
    .toLowerCase()
    .replace(/(?:[•·|–—/,;()]+|\s+-\s+)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function locationsMateriallyEqual(left: string, right: string): boolean {
  const normLeft = normalizeLocationForCompare(left);
  const normRight = normalizeLocationForCompare(right);
  return normLeft.length > 0 && normLeft === normRight;
}

/**
 * Normalizes compact metadata fields (employment type, seniority, salary text)
 * so formatting-only dash/hyphen/case differences ("Full-Time" vs "Full Time",
 * "$80k – $100k" vs "$80k - $100k") do not spuriously invalidate fit on
 * unchanged repeat full reads.
 */
export function normalizeCompactFieldForCompare(value: string): string {
  return value
    .toLowerCase()
    .replace(/[–—-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Ignore paraphrased summaries only when both reads include one. Published
 * evidence also occurs in plain text, continuations and non-English labels. */
export function sameListingCardText(
  before: string,
  after: string,
  repeatFullRead: boolean,
): boolean {
  if (normalizeCardText(before) === normalizeCardText(after)) return true;
  if (!repeatFullRead) return false;
  const withoutSummary = (value: string) => {
    const lines = value.split(/\r\n?|\n/u);
    const kept = lines.filter(
      (line) => !PROSE_SUMMARY_METADATA_KEY.test(line.trim()),
    );
    return kept.length < lines.length
      ? normalizeCardText(kept.join("\n"))
      : null;
  };
  const prior = withoutSummary(before);
  return prior !== null && prior === withoutSummary(after);
}

function isTrailingRecommendationBlock(
  lines: readonly string[],
  startIndex: number,
): boolean {
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const trimmed = lines[index]!.trim();
    if (!trimmed) continue;
    // If another real (non-recommendation) section heading or long prose
    // paragraph appears after the heading, this is not a pure trailing footer.
    if (
      SECTION_HEADING_LINE.test(trimmed) &&
      !TRAILING_RECOMMENDATION_HEADING.test(trimmed)
    ) {
      return false;
    }
    if (
      trimmed.length >= 360 &&
      !trimmed.includes("http") &&
      !TRAILING_FOOTER_NAV_LINE.test(trimmed)
    ) {
      return false;
    }
  }
  return true;
}

export function canonicalizeDescriptionForMerge(value: string): string {
  const rawLines = value.replace(/\r\n?/gu, "\n").split("\n");
  let charCount = 0;
  const keptLines: string[] = [];
  for (let index = 0; index < rawLines.length; index += 1) {
    const rawLine = rawLines[index]!;
    // Strip rotating CDN image URLs (markdown or bare) while preserving meaningful alt/label text.
    const trimmed = rawLine
      .replace(MARKDOWN_IMAGE_RE, "$1")
      .replace(BARE_IMAGE_URL_RE, "")
      .trim();
    if (
      charCount >= 200 &&
      TRAILING_RECOMMENDATION_HEADING.test(trimmed) &&
      isTrailingRecommendationBlock(rawLines, index)
    ) {
      break;
    }
    if (!trimmed || CARD_VOLATILE_BADGE_LINE.test(trimmed)) {
      continue;
    }
    keptLines.push(trimmed);
    charCount += trimmed.length;
  }
  return normalizeListingWhitespace(keptLines.join(" "));
}

export function descriptionsMateriallyEqual(
  left: string,
  right: string,
): boolean {
  const canonicalLeft = canonicalizeDescriptionForMerge(left);
  const canonicalRight = canonicalizeDescriptionForMerge(right);
  return canonicalLeft.length > 0 && canonicalLeft === canonicalRight;
}

const LOCATION_LABEL_PREFIX =
  /^(?:(?:work|office|job|role|hiring)\s+)?locations?\s*(?::|\s+-\s+|\s+(?=\S))/iu;
const EMPLOYER_LOCATION_PROSE =
  /\b(?:candidates?|applicants?|employees?|individuals?|must|please note|this role|this position|we are|you must|legally reside|located anywhere|work physically|no exceptions|authorized to work|eligible to work|right to work)\b/iu;

export function normalizeSyncedEmployerLocation(
  evidence: Pick<EmployerPageLocationEvidence, "quote" | "location">,
): string | null {
  const cleanLabel = (raw: string): string =>
    raw
      .replace(/\s+/gu, " ")
      .trim()
      .replace(LOCATION_LABEL_PREFIX, "")
      .replace(/\.+$/u, "")
      .trim();

  if (evidence.location?.trim()) {
    const cleaned = cleanLabel(evidence.location);
    if (cleaned) {
      return cleaned.length <= 120
        ? cleaned
        : `${
            cleaned
              .slice(0, 117)
              .replace(/\s+\S*$/u, "")
              .trimEnd() || cleaned.slice(0, 117).trimEnd()
          }…`;
    }
  }
  const cleanedQuote = cleanLabel(evidence.quote);
  if (!cleanedQuote) return null;
  if (
    cleanedQuote.length > 80 ||
    EMPLOYER_LOCATION_PROSE.test(cleanedQuote) ||
    /[.!?]\s+\S/u.test(cleanedQuote)
  ) {
    return null;
  }
  return cleanedQuote;
}
