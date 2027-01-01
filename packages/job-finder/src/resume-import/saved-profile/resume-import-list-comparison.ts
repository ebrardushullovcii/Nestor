import { normalizeText } from "../../shared/job-finder-text-and-ids";
export function normalizedStringValuesMatch(
  left: readonly string[],
  right: readonly string[],
): boolean {
  const leftValues = new Set(left.map(normalizeText).filter(Boolean));
  const rightValues = new Set(right.map(normalizeText).filter(Boolean));
  return (
    leftValues.size === rightValues.size &&
    [...leftValues].every((value) => rightValues.has(value))
  );
}
