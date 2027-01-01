import { normalizeText } from "../../shared/job-finder-text-and-ids";

export function isObjectRecord(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeRecordText(value: unknown): string {
  return typeof value === "string" ? normalizeText(value) : "";
}

export function fieldsMatch(left: string, right: string): boolean {
  return left.length > 0 && right.length > 0 && left === right;
}

export function fieldsCompatible(
  left: string,
  right: string,
  kind?: "text" | "date" | "substring",
): boolean {
  // Dates (start/end): strict normalized equality only
  if (kind === "date") {
    return !left || !right || left === right;
  }

  // Degree / fieldOfStudy: substring matching is appropriate for long structured phrases
  if (kind === "substring") {
    return (
      !left ||
      !right ||
      left === right ||
      left.includes(right) ||
      right.includes(left)
    );
  }

  // Company / title ("text"): equality or meaningful token overlap — prevents false positives
  // from short numbers or common substrings that substring matching would allow
  if (!left || !right) return true;
  if (left === right) return true;
  const leftTokens = new Set(left.split(/\s+/).filter((t) => t.length >= 3));
  return right.split(/\s+/).some((t) => t.length >= 3 && leftTokens.has(t));
}

export function countTruthyFields(values: readonly unknown[]): number {
  return values.reduce<number>((count, value) => {
    if (typeof value === "string") {
      return value.trim().length > 0 ? count + 1 : count;
    }

    if (typeof value === "boolean") {
      return value ? count + 1 : count;
    }

    if (Array.isArray(value)) {
      return value.length > 0 ? count + 1 : count;
    }

    return value !== null && value !== undefined ? count + 1 : count;
  }, 0);
}
