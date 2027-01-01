import type {
  CandidateProfile,
  ResumeCareerFamilyFit,
} from "@nestor/contracts";

export interface WorkHistoryRange {
  startMonth: number | null;
  endMonth: number | null;
  sortMonth: number;
}

const MEANINGFUL_GAP_MONTHS = 6;

function parseMonthIndex(value: string | null | undefined): number | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return null;
  }

  if (/^(present|current|now)$/i.test(trimmed)) {
    return Number.MAX_SAFE_INTEGER;
  }

  const monthYearMatch = /^(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (monthYearMatch) {
    const month = Number(monthYearMatch[1]);
    if (month >= 1 && month <= 12) {
      return Number(monthYearMatch[2]) * 12 + month;
    }
  }

  const yearMonthMatch = /^(\d{4})-(\d{2})/.exec(trimmed);
  if (yearMonthMatch) {
    const month = Number(yearMonthMatch[2]);
    return month >= 1 && month <= 12
      ? Number(yearMonthMatch[1]) * 12 + month
      : null;
  }

  const yearMatch = /^(\d{4})$/.exec(trimmed);
  if (yearMatch) {
    return Number(yearMatch[1]) * 12 + 1;
  }

  const monthByName: Record<string, number> = {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    april: 4,
    may: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    august: 8,
    sep: 9,
    sept: 9,
    september: 9,
    oct: 10,
    october: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12,
  };
  const namedMonthMatch = /^([a-zA-Z]+)\.?\s+(\d{4})$/.exec(trimmed);
  if (namedMonthMatch) {
    const month = monthByName[namedMonthMatch[1]?.toLowerCase() ?? ""];
    if (month) {
      return Number(namedMonthMatch[2]) * 12 + month;
    }
  }

  return null;
}

export function getRange(
  experience: CandidateProfile["experiences"][number],
): WorkHistoryRange {
  const startMonth = parseMonthIndex(experience.startDate);
  const endMonth = experience.isCurrent
    ? Number.MAX_SAFE_INTEGER
    : (parseMonthIndex(experience.endDate) ?? startMonth);

  return {
    startMonth,
    endMonth,
    sortMonth: endMonth ?? startMonth ?? Number.MIN_SAFE_INTEGER,
  };
}

export function hasUsableWorkHistory(
  experience: CandidateProfile["experiences"][number],
): boolean {
  return Boolean(experience.title?.trim());
}

function overlapsGap(input: {
  candidate: ScoredExperience;
  newer: ScoredExperience;
  older: ScoredExperience;
}): boolean {
  const newerStart = input.newer.range.startMonth;
  const olderEnd = input.older.range.endMonth;
  const candidateStart = input.candidate.range.startMonth;
  const candidateEnd = input.candidate.range.endMonth;

  if (
    newerStart === null ||
    olderEnd === null ||
    candidateStart === null ||
    candidateEnd === null ||
    olderEnd === Number.MAX_SAFE_INTEGER
  ) {
    return false;
  }

  const gapMonths = newerStart - olderEnd - 1;
  if (gapMonths < MEANINGFUL_GAP_MONTHS) {
    return false;
  }

  const gapStart = olderEnd + 1;
  const gapEnd = newerStart - 1;

  return candidateStart <= gapEnd && candidateEnd >= gapStart;
}

export function coversMeaningfulGap(input: {
  candidate: ScoredExperience;
  defaultIncluded: readonly ScoredExperience[];
}): boolean {
  const sortedIncluded = [...input.defaultIncluded].sort(
    (left, right) => right.range.sortMonth - left.range.sortMonth,
  );

  for (let index = 0; index < sortedIncluded.length - 1; index += 1) {
    const newer = sortedIncluded[index];
    const older = sortedIncluded[index + 1];

    if (!newer || !older) {
      continue;
    }

    if (overlapsGap({ candidate: input.candidate, newer, older })) {
      return true;
    }
  }

  return false;
}

export interface ScoredExperience {
  experience: CandidateProfile["experiences"][number];
  originalIndex: number;
  range: WorkHistoryRange;
  careerFamilyFit: ResumeCareerFamilyFit;
  hasGroundedTechnicalEvidence: boolean;
}
