export function readAliasString(
  value: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const entry = value[key];
    if (typeof entry === "string" && entry.trim().length > 0) {
      return entry;
    }
  }
  return null;
}

/** A date the model wrote as text or as a bare year number (2013). */
export function readAliasDateText(
  value: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const entry = value[key];
    if (typeof entry === "number" && Number.isInteger(entry)) {
      return String(entry);
    }
    if (typeof entry === "string" && entry.trim().length > 0) {
      return entry;
    }
  }
  return null;
}

/**
 * "AWS Certified Solutions Architect - Associate (2022)": the year is when it
 * was issued, not part of its name. Left in the name, the same certificate
 * read twice (once with the year, once without) became two cards, and
 * neither carried the date.
 */
export function splitCertificationNameYear(name: string | null): {
  name: string | null;
  year: string | null;
} {
  if (!name) {
    return { name, year: null };
  }
  const match =
    /^(.*?\S)\s*(?:\(\s*((?:19|20)\d{2})\s*\)|[,–—-]\s*((?:19|20)\d{2}))\s*$/u.exec(
      name.trim(),
    );
  const year = match?.[2] ?? match?.[3] ?? null;
  return match?.[1] && year
    ? { name: match[1].trim(), year }
    : { name, year: null };
}
