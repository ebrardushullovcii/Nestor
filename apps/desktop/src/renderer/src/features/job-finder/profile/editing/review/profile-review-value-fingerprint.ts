import type {
  EducationFormEntry,
  ExperienceFormEntry,
} from "../../../shared/job-finder-types";

const monthNumberByName: Record<string, string> = {
  jan: "01",
  january: "01",
  feb: "02",
  february: "02",
  mar: "03",
  march: "03",
  apr: "04",
  april: "04",
  may: "05",
  jun: "06",
  june: "06",
  jul: "07",
  july: "07",
  aug: "08",
  august: "08",
  sep: "09",
  sept: "09",
  september: "09",
  oct: "10",
  october: "10",
  nov: "11",
  november: "11",
  dec: "12",
  december: "12",
};

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeIdentityText(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function normalizeIdentityDate(value: string) {
  const trimmed = normalizeIdentityText(value);

  if (!trimmed) {
    return "";
  }

  if (trimmed === "present" || trimmed === "current") {
    return "present";
  }

  const isoMonthMatch = trimmed.match(/^(\d{4})-(\d{2})(?:-\d{2})?$/);
  if (isoMonthMatch) {
    return `${isoMonthMatch[1]}-${isoMonthMatch[2]}`;
  }

  const monthYearMatch = trimmed
    .replace(/\./g, "")
    .match(/^([a-z]+)\s+(\d{4})$/);
  if (monthYearMatch) {
    const monthName = monthYearMatch[1];
    const year = monthYearMatch[2];

    if (!monthName || !year) {
      return trimmed;
    }

    const month = monthNumberByName[monthName];
    if (month) {
      return `${year}-${month}`;
    }
  }

  return trimmed;
}

const comparableValueOmittedKeys = new Set([
  "id",
  "isDraft",
  "sourceCandidateId",
  "sourceCandidateFingerprint",
]);

export function buildComparableValueFingerprint(value: unknown): string {
  if (typeof value === "string") {
    return normalizeIdentityText(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  if (Array.isArray(value)) {
    return value
      .map((entry) => buildComparableValueFingerprint(entry))
      .filter(Boolean)
      .sort()
      .join("||");
  }

  if (!isObject(value)) {
    return "";
  }

  return Object.entries(value)
    .filter(
      ([key, entry]) =>
        !comparableValueOmittedKeys.has(key) && entry !== undefined,
    )
    .map(([key, entry]) => {
      if (key === "startDate" || key === "endDate") {
        return [
          key,
          typeof entry === "string"
            ? normalizeIdentityDate(entry)
            : buildComparableValueFingerprint(entry),
        ] as const;
      }

      return [key, buildComparableValueFingerprint(entry)] as const;
    })
    .filter(([, entry]) => entry.length > 0)
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
    .map(([key, entry]) => `${key}:${entry}`)
    .join("|");
}

export function buildExperienceFormFingerprint(
  entry: ExperienceFormEntry,
): string {
  return buildComparableValueFingerprint(entry);
}

export function buildEducationFormFingerprint(
  entry: EducationFormEntry,
): string {
  return buildComparableValueFingerprint(entry);
}
