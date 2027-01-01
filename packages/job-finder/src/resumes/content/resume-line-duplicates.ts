import { tokenize, normalizeText } from "../../shared/job-finder-text-and-ids";

const nearDuplicateStopWords = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "of",
  "on",
  "the",
  "to",
  "with",
]);

function meaningfulLineTokens(content: string): Set<string> {
  return new Set(
    tokenize(content).filter(
      (token) => token.length > 1 && !nearDuplicateStopWords.has(token),
    ),
  );
}

export function areNearDuplicateResumeLines(
  left: string,
  right: string,
): boolean {
  const leftTokens = meaningfulLineTokens(left);
  const rightTokens = meaningfulLineTokens(right);
  const smallestSize = Math.min(leftTokens.size, rightTokens.size);
  if (smallestSize < 4) {
    return false;
  }

  const sharedCount = [...leftTokens].filter((token) =>
    rightTokens.has(token),
  ).length;
  return sharedCount / smallestSize >= 0.8;
}

/** Tokenize each line once; only lines sharing meaningful words are candidates. */
export function createResumeLineDuplicateIndex() {
  const exact = new Set<string>();
  const sizes: number[] = [];
  const postings = new Map<string, number[]>();
  return (text: string): boolean => {
    const normalized = normalizeText(text);
    const tokens = meaningfulLineTokens(text);
    let duplicate = exact.has(normalized);
    if (!duplicate && tokens.size >= 4) {
      const overlaps = new Map<number, number>();
      for (const token of tokens) {
        for (const index of postings.get(token) ?? []) {
          const count = (overlaps.get(index) ?? 0) + 1;
          overlaps.set(index, count);
          if (count / Math.min(tokens.size, sizes[index]!) >= 0.8) {
            duplicate = true;
            break;
          }
        }
        if (duplicate) break;
      }
    }
    exact.add(normalized);
    if (tokens.size >= 4) {
      const index = sizes.length;
      sizes.push(tokens.size);
      for (const token of tokens) {
        const entries = postings.get(token) ?? [];
        entries.push(index);
        postings.set(token, entries);
      }
    }
    return duplicate;
  };
}
