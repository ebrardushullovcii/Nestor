/**
 * Page material for one-shot model reads, without the copies a page carries
 * of itself. Nothing here decides what a page says: each function drops only
 * text the same request already holds verbatim, so the model receives the
 * same facts in fewer tokens, and the stable instructions and the person's
 * facts stay a larger share of every request the provider can serve from its
 * prompt cache.
 */

/**
 * Space-separated lowercased words so short terms cannot match inside longer
 * words. Symbols that carry meaning stay with their word (`C++` is not `C`,
 * `C#` is not `C`, `$50,000` is not `€50,000`, `40%` is not `40`); bullets,
 * separators and other punctuation fold to spacing, so two renderings of the
 * same text still compare equal.
 */
function words(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#$€£¥%]+/gu, " ")
    .replace(/([$€£¥])\s+(?=\p{N})/gu, "$1")
    .replace(/(?<=\p{N})\s+%/gu, "%")
    .replace(/(?:^|\s)[+#]+(?=\s|$)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** The same words without spacing: line breaks and spacing differ between two renderings of one page. */
function letters(text: string): string {
  return words(text).replace(/\s+/gu, "");
}

const LEADING_LIST_BULLET_RE = /^[ \t]*(?:[•·▪▫◦‣⁃*–—-][ \t]+)+/u;
const PUBLISHED_DESCRIPTION_HEADER_RE = /^published description:$/iu;
const LONG_CLAUSE_SPLIT_RE =
  /(?<=[.!?])\s+(?=[\p{Lu}\p{N}•–—-])|\s+(?=[•–—]\s+)/u;

function splitLongLineIntoClauses(line: string): string[] {
  if (line.length <= 200) return [line];
  const parts = line
    .split(LONG_CLAUSE_SPLIT_RE)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length >= 2 ? parts : [line];
}

/**
 * True when every line of `text` already appears in `container`, ignoring
 * spacing, punctuation and where the lines break. A body extracted from a
 * page is then a copy of that page's text and adds nothing to it.
 */
export function textCoveredBy(text: string, container: string): boolean {
  if (!container.trim()) return false;
  const haystack = letters(container);
  return text
    .split("\n")
    .map(letters)
    .every((line) => !line || haystack.includes(line));
}

/**
 * Return only the lines (or clauses of long single-line blocks) from `text`
 * that do not already appear in `container`, or an empty string when
 * `container` already covers all meaningful content. Preserves exact wording
 * and context for genuinely different lines while preventing short terms from
 * falsely matching inside longer words.
 */
export function uncoveredLines(text: string, container: string): string {
  const trimmedText = text.trim();
  if (!trimmedText) return "";
  if (!container.trim()) return trimmedText;

  const wordHaystack = ` ${words(container)} `;
  const letterHaystack = letters(container);
  const isCovered = (segment: string): boolean => {
    const cleaned = segment
      .replace(LEADING_LIST_BULLET_RE, "")
      .replace(/(?:…|\.{3})\s*$/u, "")
      .trim();
    const w = words(cleaned);
    if (!w) return true;
    if (wordHaystack.includes(` ${w} `)) return true;
    const l = letters(cleaned);
    return l.length >= 20 && letterHaystack.includes(l);
  };

  const kept: string[] = [];
  let pendingPublishedHeader: string | null = null;
  let hadContentBeforeHeader = false;

  for (const rawLine of trimmedText.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (PUBLISHED_DESCRIPTION_HEADER_RE.test(trimmed)) {
      pendingPublishedHeader = trimmed;
      continue;
    }
    if (isCovered(trimmed)) continue;

    const clauses = splitLongLineIntoClauses(trimmed);
    let emitted = trimmed;
    if (clauses.length >= 2) {
      const missingClauses = clauses.filter((clause) => !isCovered(clause));
      if (missingClauses.length === 0) continue;
      if (missingClauses.length < clauses.length) {
        emitted = missingClauses.join(" ");
      }
    }

    if (pendingPublishedHeader) {
      if (hadContentBeforeHeader) kept.push(pendingPublishedHeader);
      pendingPublishedHeader = null;
    }
    kept.push(emitted);
    hadContentBeforeHeader = true;
  }

  return kept.join("\n");
}

/** The shortest repeated block worth removing: three lines and a paragraph's length. */
const BLOCK_MIN_LINES = 3;
const BLOCK_MIN_CHARS = 200;

/**
 * The text with each block the page repeated verbatim kept once. A block is
 * three or more consecutive lines, together at least a paragraph long, that
 * already appeared in the same order earlier in this text (a page that
 * renders its body twice, a description pasted after itself). Single repeated
 * lines stay: a requirement listed under two headings says something about
 * each heading.
 */
export function withoutRepeatedBlocks(text: string): string {
  const lines = text.split("\n");
  const content = lines.flatMap((line, index) =>
    line.trim() ? [{ index, key: line.trim() }] : [],
  );
  if (content.length < BLOCK_MIN_LINES * 2) return text;
  const starts = new Map<string, number[]>();
  const removed = new Set<number>();
  for (let at = 0; at < content.length; ) {
    const key = content.at(at)?.key ?? "";
    let best = 0;
    for (const earlier of starts.get(key) ?? []) {
      let length = 0;
      while (
        at + length < content.length &&
        earlier + length < at &&
        content.at(at + length)?.key === content.at(earlier + length)?.key
      )
        length++;
      best = Math.max(best, length);
    }
    const chars = content
      .slice(at, at + best)
      .reduce((total, line) => total + line.key.length, 0);
    if (best >= BLOCK_MIN_LINES && chars >= BLOCK_MIN_CHARS) {
      const first = content.at(at)?.index ?? 0;
      const last = content.at(at + best - 1)?.index ?? first;
      for (let index = first; index <= last; index++) removed.add(index);
      at += best;
      continue;
    }
    if (key.length >= 20) starts.set(key, [...(starts.get(key) ?? []), at]);
    at++;
  }
  if (!removed.size) return text;
  return lines
    .filter((_, index) => !removed.has(index))
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n");
}

/** Keep each distinct body inline and send verbatim repeated endings once. */
export function shareDescriptionEndings<
  T extends { id: number; description: string },
>(
  listings: readonly T[],
): {
  descriptionEndings: { ids: number[]; text: string }[];
  listings: T[];
} {
  const encoded = [...listings];
  const descriptionEndings: { ids: number[]; text: string }[] = [];
  const groups = new Map<string, { index: number; listing: T }[]>();
  for (const [index, listing] of listings.entries()) {
    const { description } = listing;
    const lastLine = description.slice(
      description.lastIndexOf("\n", description.trimEnd().length - 1) + 1,
    );
    const group = groups.get(lastLine);
    if (group) group.push({ index, listing });
    else groups.set(lastLine, [{ index, listing }]);
  }
  for (const group of groups.values()) {
    const [head, ...rest] = group;
    if (!head || !rest.length) continue;
    const first = head.listing.description;
    let common = first.length;
    for (const {
      listing: { description },
    } of rest) {
      common = Math.min(common, description.length);
      let length = 0;
      while (
        length < common &&
        first[first.length - length - 1] ===
          description[description.length - length - 1]
      )
        length++;
      common = length;
    }
    // Only move whole lines and leave the first line inline with its listing.
    const start = first.indexOf("\n", first.length - common);
    if (start < 0) continue;
    const text = first.slice(start);
    const ending = { ids: group.map(({ listing }) => listing.id), text };
    // Only use the representation when it pays for its own JSON fields.
    if (
      (JSON.stringify(text).length - 2) * group.length <=
      JSON.stringify({ descriptionEndings: [ending] }).length
    )
      continue;
    descriptionEndings.push(ending);
    for (const { index, listing } of group)
      encoded[index] = {
        ...listing,
        description: listing.description.slice(0, -text.length),
      };
  }
  return { descriptionEndings, listings: encoded };
}

/**
 * Represent long repeated boilerplate paragraphs by an explicitly keyed map
 * and numeric references. Short paragraphs (such as location, time-zone, or
 * role-requirement lines) stay inline with each listing so critical per-job
 * facts cannot be separated or misindexed across a multi-job batch.
 */
export function shareDescriptionBlocks<T extends { description: string }>(
  listings: readonly T[],
): {
  descriptionBlocks?: Record<string, string>;
  listings: ReadonlyArray<
    Omit<T, "description"> & {
      description: string | Array<string | number>;
    }
  >;
} {
  if (listings.length < 2) return { listings };
  const paragraphs = listings.map(({ description }) =>
    description.split(/(?<=\n\n)(?=\S)/u),
  );
  const counts = new Map<string, number>();
  for (const page of paragraphs.filter((parts) => parts.length > 1))
    for (const paragraph of new Set(page))
      counts.set(paragraph, (counts.get(paragraph) ?? 0) + 1);

  const descriptionBlocks: Record<string, string> = {};
  let blockCount = 0;
  const references = new Map<string, number>();
  for (const [paragraph, count] of counts) {
    if (count < 2 || paragraph.trim().length < BLOCK_MIN_CHARS) continue;
    const index = blockCount;
    const repeatedChars = (count - 1) * JSON.stringify(paragraph).length;
    const referenceChars =
      count * (String(index).length + 5) + String(index).length + 4;
    if (repeatedChars <= referenceChars) continue;
    references.set(paragraph, index);
    descriptionBlocks[String(index)] = paragraph;
    blockCount++;
  }
  if (blockCount === 0) return { listings };

  const encoded = paragraphs.map((page) => {
    if (page.length === 1) return page[0];
    const parts: Array<string | number> = [];
    let literal = "";
    for (const paragraph of page) {
      const reference = references.get(paragraph);
      if (reference === undefined) {
        literal += paragraph;
      } else {
        if (literal) parts.push(literal);
        parts.push(reference);
        literal = "";
      }
    }
    if (parts.length === 0) return literal;
    if (literal) parts.push(literal);
    return parts;
  });
  const original = listings.map(({ description }) => description);
  if (
    JSON.stringify({ descriptionBlocks, descriptions: encoded }).length >=
    JSON.stringify({ descriptions: original }).length
  )
    return { listings };
  return {
    descriptionBlocks,
    listings: listings.map((listing, index) => ({
      ...listing,
      description: encoded[index],
    })),
  };
}
