import type {
  ResumeDraft,
  ResumeDraftSection,
  ResumeDraftEntry,
  ResumeValidationIssue,
} from "@nestor/contracts";
import {
  parseResumeEntryDateRange,
  sectionSupportsDeterministicEntryOrdering,
  getCurrentMonthIndex,
  type ParsedResumeEntryDateRange,
} from "./resume-entry-date-range";

const missingDateQualitySectionKinds = new Set<ResumeDraftSection["kind"]>([
  "experience",
  "education",
  "certifications",
]);

interface DateSpan {
  start: number;
  end: number;
  startYearOnly: boolean;
  endYearOnly: boolean;
}

function getEffectiveDateSpan(
  parsed: ParsedResumeEntryDateRange,
  now = new Date(),
): DateSpan | null {
  const start = parsed.startMonth ?? parsed.endMonth;
  const end = parsed.isCurrent
    ? getCurrentMonthIndex(now)
    : (parsed.endMonth ?? parsed.startMonth);

  if (
    start === null ||
    start === undefined ||
    end === null ||
    end === undefined
  ) {
    return null;
  }

  return {
    start: Math.min(start, end),
    end: Math.max(start, end),
    startYearOnly: parsed.startYearOnly,
    endYearOnly: parsed.endYearOnly,
  };
}

/**
 * Adjacent roles routinely share their boundary month ("Nov 2019 - Dec 2021"
 * followed by "Dec 2021 - Feb 2026"), and a year-only range resolves to whole
 * months, so a one-month intersection is ordinary handover, not a chronology
 * problem. Only a genuinely concurrent stretch is worth a review note.
 */
const RESUME_ENTRY_OVERLAP_TOLERANCE_MONTHS = 1;

/** Inclusive count of months shared by two spans; 0 when they do not touch. */
function getSpanOverlapMonths(
  left: { end: number; start: number },
  right: { end: number; start: number },
): number {
  const overlapStart = Math.max(left.start, right.start);
  const overlapEnd = Math.min(left.end, right.end);

  return overlapEnd < overlapStart ? 0 : overlapEnd - overlapStart + 1;
}

function spansOverlapBeyondTolerance(left: DateSpan, right: DateSpan): boolean {
  // A year-only boundary covers its whole year: roles that meet in the same
  // year ("2019 – 2023", then "2023 – Present") hand over within it.
  const [earlier, later] =
    left.start <= right.start ? [left, right] : [right, left];
  const tolerance =
    earlier.endYearOnly || later.startYearOnly
      ? 12
      : RESUME_ENTRY_OVERLAP_TOLERANCE_MONTHS;
  return getSpanOverlapMonths(left, right) > tolerance;
}

export function buildResumeEntryDateQualityIssues(
  draft: ResumeDraft,
  now = new Date(),
): ResumeValidationIssue[] {
  const issues: ResumeValidationIssue[] = [];

  for (const section of draft.sections) {
    if (!sectionSupportsDeterministicEntryOrdering(section)) {
      continue;
    }

    const parsedEntries = section.entries.map((entry) => ({
      entry,
      parsed: parseResumeEntryDateRange(entry, now),
    }));

    for (const { entry, parsed } of parsedEntries) {
      appendDateQualityIssues(issues, section, entry, parsed);
    }

    const currentEntries = parsedEntries.filter(
      ({ parsed }) => parsed.isCurrent,
    );
    if (currentEntries.length > 1) {
      for (const { entry } of currentEntries) {
        const name =
          [entry.title, entry.subtitle].filter(Boolean).join(" — ") ||
          section.label;
        const dates =
          entry.dateRange ??
          [entry.startDate, "Present"].filter(Boolean).join(" – ");
        issues.push({
          id: `issue_date_duplicate_current_${entry.id}`,
          severity: "info",
          category: "date_quality",
          sectionId: section.id,
          entryId: entry.id,
          bulletId: null,
          message: `${name}: “${dates}” and another entry are marked current. Check whether both roles are still active.`,
        });
      }
    }

    const overlapEntryIds = new Set<string>();
    for (let leftIndex = 0; leftIndex < parsedEntries.length; leftIndex += 1) {
      const left = parsedEntries[leftIndex];
      if (!left) {
        continue;
      }
      const leftSpan = getEffectiveDateSpan(left.parsed, now);
      if (!leftSpan) {
        continue;
      }

      for (
        let rightIndex = leftIndex + 1;
        rightIndex < parsedEntries.length;
        rightIndex += 1
      ) {
        const right = parsedEntries[rightIndex];
        if (!right) {
          continue;
        }
        const rightSpan = getEffectiveDateSpan(right.parsed, now);
        if (rightSpan && spansOverlapBeyondTolerance(leftSpan, rightSpan)) {
          overlapEntryIds.add(left.entry.id);
          overlapEntryIds.add(right.entry.id);
        }
      }
    }

    for (const entryId of overlapEntryIds) {
      const entry = parsedEntries.find(
        (value) => value.entry.id === entryId,
      )!.entry;
      const name =
        [entry.title, entry.subtitle].filter(Boolean).join(" — ") ||
        section.label;
      const dates =
        entry.dateRange ??
        [entry.startDate, entry.endDate].filter(Boolean).join(" – ");
      issues.push({
        id: `issue_date_overlap_${entryId}`,
        severity: "info",
        category: "date_quality",
        sectionId: section.id,
        entryId,
        bulletId: null,
        message: `${name}: “${dates}” may overlap another ${section.label.toLowerCase()} entry. Concurrent roles are fine; check the months if only years were supplied.`,
      });
    }
  }

  return issues;
}

function appendDateQualityIssues(
  issues: ResumeValidationIssue[],
  section: ResumeDraftSection,
  entry: ResumeDraftEntry,
  parsed: ParsedResumeEntryDateRange,
) {
  const name =
    [entry.title, entry.subtitle].filter(Boolean).join(" — ") || section.label;
  const dates =
    entry.dateRange ??
    [entry.startDate, entry.endDate].filter(Boolean).join(" – ");
  if (
    parsed.hasMissingDateRange &&
    missingDateQualitySectionKinds.has(section.kind)
  ) {
    issues.push({
      id: `issue_date_missing_${entry.id}`,
      severity: "info",
      category: "date_quality",
      sectionId: section.id,
      entryId: entry.id,
      bulletId: null,
      message: `${name}: add a date or year if you know it.`,
    });
  } else if (
    parsed.hasUnparseableDateRange ||
    (!parsed.hasParseableDate &&
      Boolean(
        entry.dateRange?.trim() ||
        entry.startDate?.trim() ||
        entry.endDate?.trim(),
      ))
  ) {
    issues.push({
      id: `issue_date_ambiguous_${entry.id}`,
      severity: "info",
      category: "date_quality",
      sectionId: section.id,
      entryId: entry.id,
      bulletId: null,
      message: `${name}: check “${dates}”. The date could not be read; your wording was kept.`,
    });
  }

  if (parsed.endBeforeStart) {
    issues.push({
      id: `issue_date_reversed_${entry.id}`,
      severity: "warning",
      category: "date_quality",
      sectionId: section.id,
      entryId: entry.id,
      bulletId: null,
      message: `${name}: the end date in “${dates}” appears earlier than the start. Check the dates.`,
    });
  }

  if (parsed.hasFutureDate) {
    issues.push({
      id: `issue_date_future_${entry.id}`,
      severity: "warning",
      category: "date_quality",
      sectionId: section.id,
      entryId: entry.id,
      bulletId: null,
      message: `${name}: “${dates}” includes a future date. Check the dates.`,
    });
  }
}
