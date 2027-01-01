export const MAX_REASON_TERMS = 3;

export function normalizeCompare(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

function termAppearsInText(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}(?![a-z0-9])`, "iu").test(text);
}

/** Describe an observable difference only. The writer's actual links
 * to the listing and source material live in writerReview. */
export function buildTextChangeReason(
  text: string,
  postingTerms: readonly string[],
): string {
  const named = postingTerms
    .filter((term) => termAppearsInText(text, term))
    .slice(0, MAX_REASON_TERMS);
  return named.length
    ? `Also in the listing: ${named.join(", ")}.`
    : "Wording changed.";
}
