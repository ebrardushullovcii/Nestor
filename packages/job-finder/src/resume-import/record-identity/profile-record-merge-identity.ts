import { normalizeText } from "../../shared/job-finder-text-and-ids";

export function buildExtractionId(
  prefix: string,
  index: number,
  parts: ReadonlyArray<string | null | undefined>,
): string {
  const slug = parts
    .map((part) => normalizeText(part ?? "").replaceAll(" ", "_"))
    .filter(Boolean)
    .join("_")
    .slice(0, 48);

  return `${prefix}_${slug || index + 1}`;
}

/**
 * An id no other card in the list already has. Ids are built from the
 * record's own words, so a card the person reworded (a split role keeps its
 * old id) and the resume's original reading of it used to get the same id,
 * and the Profile editor could no longer tell the two cards apart.
 */
export function uniqueRecordId(
  records: ReadonlyArray<{ id: string }>,
  id: string,
): string {
  const taken = new Set(records.map((record) => record.id));
  if (!taken.has(id)) {
    return id;
  }
  let suffix = 2;
  while (taken.has(`${id}_${suffix}`)) {
    suffix += 1;
  }
  return `${id}_${suffix}`;
}

export function normalizeRecordKey(
  parts: ReadonlyArray<string | null | undefined>,
): string {
  return parts
    .map((part) => normalizeText(part ?? ""))
    .filter(Boolean)
    .join("|");
}

export function safeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) =>
    typeof entry === "string" && entry.trim().length > 0 ? [entry] : [],
  );
}

export function preferLongerText(
  existing: string | null | undefined,
  incoming: string | null | undefined,
): string | null {
  const current = existing?.trim() ?? "";
  const next = incoming?.trim() ?? "";

  if (!current) {
    return next || null;
  }

  if (!next) {
    return current;
  }

  return next.length > current.length ? next : current;
}
