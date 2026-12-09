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
  /^(?:(?:(?:Posted|Reposted|Updated|Active)\s+)?(?:(?:<\s*)?\d+\+?\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mos?|m|h|d|w|mo)\s+ago|today|yesterday|just\s+now)|Posted:\s+\d{4}-\d{2}-\d{2}|Be\s+an\s+Early\s+Applicant|Early\s+applicant|Be\s+among\s+the\s+first\s+\d+\s+applicants?|(?:Over\s+)?\d+\+?\s+applicants?)$/iu;

const INLINE_VOLATILE_SEGMENT =
  /^(?:(?:(?:Posted|Reposted|Updated|Active)\s+)?(?:(?:<\s*)?\d+\+?\s*(?:minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mos?|m|h|d|w|mo)\s+ago|today|yesterday|just\s+now)|Be\s+an\s+Early\s+Applicant|Early\s+applicant|Be\s+among\s+the\s+first\s+\d+\s+applicants?|(?:Over\s+)?\d+\+?\s+applicants?)$/iu;

const TRAILING_RECOMMENDATION_HEADING =
  /^(?:#{1,6}\s+)?(?:\*\*)?(?:similar\s+jobs|similar\s+companies\s+hiring|related\s+jobs|recommended\s+jobs|more\s+jobs\s+like\s+this|people\s+also\s+viewed|jobs\s+you\s+may\s+like|explore\s+top\s+content[^\n]*)(?:\*\*)?:?$/iu;

const SECTION_HEADING_LINE = /^(?:#{1,6}\s+\S|\*\*[^*]{2,80}\*\*:?$)/u;

const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(https?:\/\/[^)]+\)/giu;

export function normalizeCardText(value: string): string {
  const cleanedLines: string[] = [];
  for (const rawLine of value.replace(/\r\n?/gu, "\n").split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed || CARD_VOLATILE_BADGE_LINE.test(trimmed)) continue;
    if (/\s*[•·|]\s*/u.test(trimmed)) {
      const parts = trimmed
        .split(/\s*[•·|]\s*/u)
        .map((part) => part.trim())
        .filter((part) => part && !INLINE_VOLATILE_SEGMENT.test(part));
      if (parts.length > 0) cleanedLines.push(parts.join(" | "));
    } else {
      cleanedLines.push(trimmed);
    }
  }
  return normalizeListingWhitespace(cleanedLines.join("\n"));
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
    if (trimmed.length >= 200 && !trimmed.includes("http")) {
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
    // Strip rotating CDN image URLs while preserving meaningful image alt text.
    const trimmed = rawLine.replace(MARKDOWN_IMAGE_RE, "$1").trim();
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
