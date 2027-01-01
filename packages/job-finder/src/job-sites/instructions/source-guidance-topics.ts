import { normalizeText } from "../../shared/job-finder-text-and-ids";

const GUIDANCE_NOTE_LABEL_PREFIX_PATTERN =
  /^(navigation note|reliable control|filter note|apply note|detail note):/iu;

const GUIDANCE_TOPIC_STOPWORDS = new Set([
  "a",
  "about",
  "above",
  "across",
  "after",
  "along",
  "an",
  "and",
  "are",
  "around",
  "as",
  "at",
  "be",
  "been",
  "before",
  "being",
  "between",
  "both",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "during",
  "each",
  "every",
  "for",
  "from",
  "had",
  "has",
  "have",
  "in",
  "inside",
  "into",
  "is",
  "it",
  "its",
  "just",
  "may",
  "might",
  "more",
  "most",
  "need",
  "needs",
  "note",
  "of",
  "on",
  "only",
  "onto",
  "or",
  "other",
  "over",
  "should",
  "some",
  "sometimes",
  "still",
  "such",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "under",
  "until",
  "upon",
  "very",
  "was",
  "were",
  "when",
  "where",
  "which",
  "while",
  "will",
  "with",
  "within",
  "would",
]);

function stemSimplePlural(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) {
    return `${word.slice(0, -3)}y`;
  }
  if (word.length > 4 && /(?:ches|shes|xes|zes|ses)$/u.test(word)) {
    return word.slice(0, -2);
  }
  if (
    word.length > 3 &&
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is")
  ) {
    return word.slice(0, -1);
  }
  return word;
}

function extractGuidanceNoteLabel(line: string): string | null {
  const match = GUIDANCE_NOTE_LABEL_PREFIX_PATTERN.exec(line.trim());
  return match ? match[1]!.toLowerCase() : null;
}

export function extractGuidanceTopicTokens(line: string): Set<string> {
  const withoutLabel = line.replace(GUIDANCE_NOTE_LABEL_PREFIX_PATTERN, "");
  const normalized = normalizeText(withoutLabel);
  const tokens = new Set<string>();
  for (const raw of normalized.split(/\s+/u)) {
    if (
      !raw ||
      /^\d+$/u.test(raw) ||
      raw.length < 3 ||
      GUIDANCE_TOPIC_STOPWORDS.has(raw)
    ) {
      continue;
    }
    const stemmed = stemSimplePlural(raw);
    if (stemmed.length >= 3 && !GUIDANCE_TOPIC_STOPWORDS.has(stemmed)) {
      tokens.add(stemmed);
    }
  }
  return tokens;
}

function areLabelsCompatibleForDedup(
  leftLabel: string | null,
  rightLabel: string | null,
): boolean {
  return (
    leftLabel === rightLabel ||
    (leftLabel === null && rightLabel === "navigation note") ||
    (leftLabel === "navigation note" && rightLabel === null)
  );
}

export function areNearDuplicateGuidanceLines(
  earlier: string,
  later: string,
): boolean {
  const leftLabel = extractGuidanceNoteLabel(earlier);
  const rightLabel = extractGuidanceNoteLabel(later);
  if (!areLabelsCompatibleForDedup(leftLabel, rightLabel)) {
    return false;
  }

  const leftNormalized = normalizeText(
    earlier.replace(GUIDANCE_NOTE_LABEL_PREFIX_PATTERN, ""),
  );
  const rightNormalized = normalizeText(
    later.replace(GUIDANCE_NOTE_LABEL_PREFIX_PATTERN, ""),
  );
  if (!leftNormalized || !rightNormalized) {
    return false;
  }
  if (leftNormalized === rightNormalized) {
    return true;
  }

  const leftTokens = extractGuidanceTopicTokens(earlier);
  const rightTokens = extractGuidanceTopicTokens(later);
  if (leftTokens.size === 0 || rightTokens.size === 0) {
    return false;
  }

  let sharedCount = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) {
      sharedCount += 1;
    }
  }
  if (sharedCount < 3) {
    return false;
  }

  const minSize = Math.min(leftTokens.size, rightTokens.size);
  const unionSize = leftTokens.size + rightTokens.size - sharedCount;
  const overlapRatio = sharedCount / minSize;
  const jaccard = sharedCount / unionSize;

  return (
    overlapRatio >= 0.5 ||
    (sharedCount >= 4 && overlapRatio >= 0.4) ||
    (sharedCount >= 3 && overlapRatio >= 0.45 && jaccard >= 0.3)
  );
}

/**
 * Deduplicate near-duplicate guidance or marker lines while preserving order.
 * When an earlier line and a later line describe the same topic, the later
 * wording (for example replay verification over an earlier draft phase) wins.
 */
export function deduplicateTopicLines(lines: readonly string[]): string[] {
  const cleaned = lines
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => normalizeText(line).length > 0);
  const kept: string[] = [];
  for (let index = 0; index < cleaned.length; index += 1) {
    const candidate = cleaned[index]!;
    let supersededByLater = false;
    for (let later = index + 1; later < cleaned.length; later += 1) {
      if (areNearDuplicateGuidanceLines(candidate, cleaned[later]!)) {
        supersededByLater = true;
        break;
      }
    }
    if (!supersededByLater) {
      kept.push(candidate);
    }
  }
  return kept;
}

export function stripGuidanceLabelPrefix(line: string): string {
  return line.replace(GUIDANCE_NOTE_LABEL_PREFIX_PATTERN, "").trim();
}
