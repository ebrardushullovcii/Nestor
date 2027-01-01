export interface FileNameMatchOptions {
  allowTruncated?: boolean;
  /**
   * Allow server-deduplicated filename suffixes such as `resume_0.pdf`,
   * `resume-1.pdf`, or `resume (1).pdf` (common in CMS/ATS AJAX upload widgets)
   * when reconciling a file Nestor explicitly uploaded.
   */
  allowServerRenamed?: boolean;
}

export function fileNameBoundaryPattern(fileName: string): RegExp {
  const exactName = fileName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_.-])${exactName}(?=$|[^\\p{L}\\p{N}_.-]|\\.(?=$|[^\\p{L}\\p{N}_-]))`,
    "iu",
  );
}

/**
 * Matches exact stem + a server-deduplicated numeric suffix (`_0`, `-1`,
 * ` (1)`) + exact extension, e.g. `candidate-resume_0.pdf` for
 * `candidate-resume.pdf`.
 */
export function serverRenamedFileNamePattern(
  fileName: string,
  global = false,
): RegExp | null {
  const trimmed = fileName.trim();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot < 2 || lastDot === trimmed.length - 1) return null;
  const stem = trimmed
    .slice(0, lastDot)
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const ext = trimmed
    .slice(lastDot + 1)
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  if (!stem || !ext) return null;
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_.-])(${stem}(?:[_-]\\d{1,4}|\\s*\\(\\d{1,4}\\))\\.${ext})(?=$|[^\\p{L}\\p{N}_.-]|\\.(?=$|[^\\p{L}\\p{N}_-]))`,
    global ? "giu" : "iu",
  );
}

const TRUNCATED_TOKEN_RE =
  /([^\s"'()[\]{}<>]{6,})(?:\.{2,}|…)([^\s"'()[\]{}<>]*)/gu;

/**
 * Count occurrences of an ellipsis-truncated form of `fileName` (for example
 * `candidate-resu...pdf` or `candidate-resu…e.pdf` displayed by custom
 * dropzones). Requires at least a 6-character stem prefix, an ellipsis, and a
 * matching extension suffix so unrelated filenames never match.
 */
export function countTruncatedFileNameMatches(
  text: string,
  fileName: string,
): number {
  const trimmed = fileName.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf(".");
  if (lastDot < 6 || lastDot === trimmed.length - 1) return 0;
  const stem = trimmed.slice(0, lastDot);
  const ext = trimmed.slice(lastDot + 1);
  if (stem.length < 8 || !ext) return 0;
  let count = 0;
  for (const match of text.matchAll(TRUNCATED_TOKEN_RE)) {
    const rawPrefix = (match[1] ?? "").replace(/^[.,;:!?]+/u, "").toLowerCase();
    const rawSuffix = (match[2] ?? "").replace(/[.,;:!?]+$/u, "").toLowerCase();
    if (rawPrefix.length < 6 || !rawSuffix) continue;
    const prefix = rawPrefix.replace(/\.+$/u, "");
    if (prefix.length < 6) continue;
    if (
      stem.startsWith(prefix) &&
      rawSuffix.endsWith(ext) &&
      trimmed.endsWith(rawSuffix) &&
      prefix.length + rawSuffix.length < trimmed.length
    ) {
      count += 1;
    }
  }
  return count;
}

export function fileNameMatchesInText(
  text: string,
  fileName: string,
  options?: FileNameMatchOptions,
): boolean {
  const trimmed = fileName.trim();
  if (!text || !trimmed) return false;
  if (fileNameBoundaryPattern(trimmed).test(text)) return true;
  if (options?.allowServerRenamed) {
    const renamed = serverRenamedFileNamePattern(trimmed);
    if (renamed?.test(text)) return true;
  }
  if (
    options?.allowTruncated &&
    countTruncatedFileNameMatches(text, trimmed) > 0
  ) {
    return true;
  }
  return false;
}

const UPLOAD_FAILURE_OR_REMOVAL_CONTEXT_RE =
  /\b(?:failed\s+to\s+upload|upload\s+failed|could\s+not\s+(?:be\s+)?upload(?:ed)?|unable\s+to\s+upload|failed\s+to\s+attach|could\s+not\s+(?:be\s+)?attach(?:ed)?|upload\s+error|was\s+rejected|rejected|invalid\s+file|unsupported\s+file|too\s+large|exceeds\s+(?:the\s+)?(?:max|maximum|file\s+size)|was\s+removed|has\s+been\s+removed|removed\s+successfully|attachment\s+removed|removed\s+attachment|file\s+removed|file\s+deleted)\b/i;

const UPLOAD_IN_PROGRESS_CONTEXT_RE =
  /\b(?:uploading|cancel(?:ling|ing)?\s+upload)\b/i;

const ANY_FILENAME_TOKEN_RE =
  /\b[\p{L}\p{N}_.-]+\.(?:pdf|docx?|txt|rtf|odt|png|jpe?g)\b/giu;

const FILE_SIZE_ONLY_SEGMENT_RE =
  /^\s*\(?\s*\d+(?:\.\d+)?\s*(?:b|kb?|mb?|gb?)\s*\)?\s*$/iu;

export function splitTextSegments(text: string): string[] {
  return text
    .split(/(?:\r?\n|(?<=[.!?])\s+)/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function mentionsDifferentFile(
  segment: string,
  matchesTarget: (candidate: string) => boolean,
): boolean {
  for (const match of segment.matchAll(ANY_FILENAME_TOKEN_RE)) {
    const token = match[0];
    if (token && !matchesTarget(token)) return true;
  }
  return false;
}

export function segmentHasNegativeContext(
  segments: readonly string[],
  index: number,
  options: {
    excludeInProgress?: boolean;
    matchesTarget: (candidate: string) => boolean;
  },
): boolean {
  const isNegative = (value: string): boolean =>
    UPLOAD_FAILURE_OR_REMOVAL_CONTEXT_RE.test(value) ||
    Boolean(
      options.excludeInProgress && UPLOAD_IN_PROGRESS_CONTEXT_RE.test(value),
    );
  const current = segments[index];
  if (!current) return false;
  if (isNegative(current)) return true;
  const prev = segments[index - 1];
  if (
    prev &&
    isNegative(prev) &&
    !mentionsDifferentFile(prev, options.matchesTarget)
  ) {
    return true;
  }
  let nextIndex = index + 1;
  const maybeSize = segments[nextIndex];
  if (maybeSize && FILE_SIZE_ONLY_SEGMENT_RE.test(maybeSize)) {
    nextIndex += 1;
  }
  const next = segments[nextIndex];
  if (
    next &&
    isNegative(next) &&
    !mentionsDifferentFile(next, options.matchesTarget)
  ) {
    return true;
  }
  return false;
}

export function textShowsFilePositively(
  text: string,
  pattern: RegExp,
  options?: { excludeInProgress?: boolean },
): boolean {
  if (!text || !pattern.test(text)) return false;
  const segments = splitTextSegments(text);
  const matchesTarget = (candidate: string) => pattern.test(candidate);
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment || !pattern.test(segment)) continue;
    if (
      !segmentHasNegativeContext(segments, index, {
        ...(options?.excludeInProgress ? { excludeInProgress: true } : {}),
        matchesTarget,
      })
    ) {
      return true;
    }
  }
  return false;
}

export function textShowsFileNamePositively(
  text: string,
  fileName: string,
  options?: FileNameMatchOptions & { excludeInProgress?: boolean },
): boolean {
  const trimmed = fileName.trim();
  if (!text || !trimmed) return false;
  const pattern = fileNameBoundaryPattern(trimmed);
  const renamedPattern = options?.allowServerRenamed
    ? serverRenamedFileNamePattern(trimmed)
    : null;
  const segments = splitTextSegments(text);
  const matchesTarget = (candidate: string) =>
    pattern.test(candidate) ||
    Boolean(renamedPattern?.test(candidate)) ||
    Boolean(
      options?.allowTruncated &&
      countTruncatedFileNameMatches(candidate, trimmed) > 0,
    );
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment) continue;
    const exactMatch = pattern.test(segment);
    const renamedMatch = !exactMatch && Boolean(renamedPattern?.test(segment));
    const truncatedMatch =
      !exactMatch &&
      !renamedMatch &&
      Boolean(options?.allowTruncated) &&
      countTruncatedFileNameMatches(segment, trimmed) > 0;
    if (!exactMatch && !renamedMatch && !truncatedMatch) continue;
    if (
      !segmentHasNegativeContext(segments, index, {
        ...(options?.excludeInProgress ? { excludeInProgress: true } : {}),
        matchesTarget,
      })
    ) {
      return true;
    }
  }
  return false;
}
