import type { JobPosting } from "@nestor/contracts";

/** Excerpts keep the beginning and end; the single-listing read gets all text. */
export function boundedText(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const marker = "\n[Excerpt: middle omitted]\n";
  const available = limit - marker.length;
  const head = Math.floor((available * 2) / 3);
  return (
    value.slice(0, head) +
    marker +
    value.slice(value.length - (available - head))
  );
}

export function boundedList(
  values: readonly string[],
  count: number,
): string[] {
  return values.slice(0, count).map((value) => boundedText(value, 400));
}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

const MS_PER_DAY = 86_400_000;

/**
 * Computes explicit whole-day posting age facts for a single listing so the
 * model never has to do date arithmetic. Kept strictly in per-job payloads,
 * never in the shared static prompt prefix.
 */
export function computeListingAgeFacts(
  postedAt: string | null | undefined,
  assessmentDate: string | undefined,
  postedWithin?: "week" | "month" | "any",
): { ageDays?: number; olderThanPostedWithin?: true } {
  if (!postedAt || !assessmentDate) return {};
  const postedMs = Date.parse(postedAt);
  if (!Number.isFinite(postedMs)) return {};
  const dateOnly = DATE_ONLY_PATTERN.exec(assessmentDate.trim());
  let ageDays: number;
  if (dateOnly) {
    const assessmentUtcDay = Date.UTC(
      Number(dateOnly[1]),
      Number(dateOnly[2]) - 1,
      Number(dateOnly[3]),
    );
    const postedDate = new Date(postedMs);
    const postedUtcDay = Date.UTC(
      postedDate.getUTCFullYear(),
      postedDate.getUTCMonth(),
      postedDate.getUTCDate(),
    );
    ageDays = Math.max(
      0,
      Math.floor((assessmentUtcDay - postedUtcDay) / MS_PER_DAY),
    );
  } else {
    const assessmentMs = Date.parse(assessmentDate);
    if (!Number.isFinite(assessmentMs)) return {};
    ageDays = Math.max(0, Math.floor((assessmentMs - postedMs) / MS_PER_DAY));
  }
  const windowDays =
    postedWithin === "week" ? 7 : postedWithin === "month" ? 30 : null;
  return {
    ageDays,
    ...(windowDays !== null && ageDays > windowDays
      ? { olderThanPostedWithin: true as const }
      : {}),
  };
}

export function compactJob(
  jobId: string,
  posting: JobPosting,
  assessmentDate: string,
  postedWithin?: "week" | "month" | "any",
) {
  const ageFacts = computeListingAgeFacts(
    posting.postedAt,
    assessmentDate,
    postedWithin,
  );
  return {
    jobId,
    title: posting.title,
    company: posting.company,
    location: posting.location,
    canonicalUrl: posting.canonicalUrl,
    ...(posting.producingPageUrl
      ? { producingPageUrl: posting.producingPageUrl }
      : {}),
    source: posting.source,
    ...(posting.atsProvider ? { atsProvider: posting.atsProvider } : {}),
    workMode: posting.workMode,
    seniority: posting.seniority,
    employmentType: posting.employmentType,
    salaryText: posting.salaryText,
    postedAt: posting.postedAt,
    postedAtText: posting.postedAtText,
    ...ageFacts,
    keySkills: posting.keySkills.slice(0, 15),
    detailQuality: posting.detailQuality,
    responsibilities: boundedList(posting.responsibilities, 8),
    requirements: boundedList(posting.minimumQualifications, 12),
    preferredQualifications: boundedList(posting.preferredQualifications, 8),
    description: boundedText(posting.description, 3000),
    evidenceOmitted:
      posting.description.length > 3000 ||
      posting.responsibilities.length > 8 ||
      posting.minimumQualifications.length > 12 ||
      posting.preferredQualifications.length > 8 ||
      [
        ...posting.responsibilities,
        ...posting.minimumQualifications,
        ...posting.preferredQualifications,
      ].some((value) => value.length > 400),
  };
}
