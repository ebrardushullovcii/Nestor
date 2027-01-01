import type {
  ResumeDraft,
  ResumeDraftEntry,
  ResumeDraftSection,
} from "@nestor/contracts";
import { normalizeText } from "../../shared/job-finder-text-and-ids";

import {
  parseResumeEntryDateRange,
  sectionSupportsDeterministicEntryOrdering,
} from "./resume-entry-date-range";

function getEntryTieBreaker(entry: ResumeDraftEntry): string {
  return normalizeText(
    [entry.title, entry.subtitle, entry.location, entry.id]
      .filter(Boolean)
      .join(" "),
  );
}

function compareEntriesNewestFirst(
  left: { entry: ResumeDraftEntry; index: number },
  right: { entry: ResumeDraftEntry; index: number },
): number {
  const leftDate = parseResumeEntryDateRange(left.entry);
  const rightDate = parseResumeEntryDateRange(right.entry);
  const leftConfident =
    leftDate.hasParseableDate && !leftDate.hasUnparseableDateRange;
  const rightConfident =
    rightDate.hasParseableDate && !rightDate.hasUnparseableDateRange;

  if (leftConfident !== rightConfident) {
    return leftConfident ? -1 : 1;
  }

  if (leftDate.isCurrent !== rightDate.isCurrent) {
    return leftDate.isCurrent ? -1 : 1;
  }

  const leftEnd = leftDate.isCurrent
    ? Number.MAX_SAFE_INTEGER
    : (leftDate.endMonth ?? leftDate.startMonth ?? Number.MIN_SAFE_INTEGER);
  const rightEnd = rightDate.isCurrent
    ? Number.MAX_SAFE_INTEGER
    : (rightDate.endMonth ?? rightDate.startMonth ?? Number.MIN_SAFE_INTEGER);

  if (leftEnd !== rightEnd) {
    return rightEnd - leftEnd;
  }

  const leftStart = leftDate.startMonth ?? Number.MIN_SAFE_INTEGER;
  const rightStart = rightDate.startMonth ?? Number.MIN_SAFE_INTEGER;
  if (leftStart !== rightStart) {
    return rightStart - leftStart;
  }

  if (left.entry.sortOrder !== right.entry.sortOrder) {
    return left.entry.sortOrder - right.entry.sortOrder;
  }

  const tieBreaker = getEntryTieBreaker(left.entry).localeCompare(
    getEntryTieBreaker(right.entry),
  );
  if (tieBreaker !== 0) {
    return tieBreaker;
  }

  return left.index - right.index;
}

function renumberEntries(
  entries: readonly ResumeDraftEntry[],
  updatedEntryId?: string | null,
  updatedAt?: string | null,
): ResumeDraftEntry[] {
  return entries.map((entry, index) => {
    const shouldUpdateTimestamp = Boolean(
      updatedAt && updatedEntryId && entry.id === updatedEntryId,
    );
    if (entry.sortOrder === index && !shouldUpdateTimestamp) {
      return entry;
    }

    return {
      ...entry,
      sortOrder: index,
      ...(shouldUpdateTimestamp ? { updatedAt: updatedAt as string } : {}),
    };
  });
}

export function orderEntriesNewestFirst(
  entries: readonly ResumeDraftEntry[],
): ResumeDraftEntry[] {
  return renumberEntries(
    entries
      .map((entry, index) => ({ entry, index }))
      .sort(compareEntriesNewestFirst)
      .map(({ entry }) => entry),
  );
}

function orderEntriesByManualSortOrder(
  entries: readonly ResumeDraftEntry[],
): ResumeDraftEntry[] {
  return renumberEntries(
    entries
      .map((entry, index) => ({ entry, index }))
      .sort((left, right) => {
        const sortOrderDifference =
          left.entry.sortOrder - right.entry.sortOrder;
        return sortOrderDifference !== 0
          ? sortOrderDifference
          : left.index - right.index;
      })
      .map(({ entry }) => entry),
  );
}

export function normalizeResumeDraftSectionEntryOrdering(
  section: ResumeDraftSection,
): ResumeDraftSection {
  if (!sectionSupportsDeterministicEntryOrdering(section)) {
    return section;
  }

  const entryOrderMode =
    section.entryOrderMode === "manual" ? "manual" : "chronology";
  const entries =
    entryOrderMode === "manual"
      ? orderEntriesByManualSortOrder(section.entries)
      : orderEntriesNewestFirst(section.entries);

  return {
    ...section,
    entryOrderMode,
    entries,
  };
}

export function normalizeResumeDraftEntryOrdering(
  draft: ResumeDraft,
): ResumeDraft {
  return {
    ...draft,
    sections: draft.sections.map((section) =>
      normalizeResumeDraftSectionEntryOrdering(section),
    ),
  };
}

export function resetSectionEntryOrderToChronology(
  section: ResumeDraftSection,
): ResumeDraftSection {
  if (!sectionSupportsDeterministicEntryOrdering(section)) {
    return section;
  }

  return {
    ...section,
    entryOrderMode: "chronology",
    entries: orderEntriesNewestFirst(section.entries),
  };
}

export function moveSectionEntry(input: {
  anchorEntryId: string | null;
  position: "after" | "before" | null;
  section: ResumeDraftSection;
  targetEntryId: string;
  updatedAt: string;
}): ResumeDraftSection {
  const normalizedSection = normalizeResumeDraftSectionEntryOrdering({
    ...input.section,
    entryOrderMode:
      input.section.entryOrderMode === "manual" ? "manual" : "chronology",
  });
  const entries = [...normalizedSection.entries];
  const currentIndex = entries.findIndex(
    (entry) => entry.id === input.targetEntryId,
  );

  if (currentIndex < 0) {
    throw new Error(`Unable to find entry '${input.targetEntryId}'.`);
  }

  const [movingEntry] = entries.splice(currentIndex, 1);
  if (!movingEntry) {
    return input.section;
  }

  if (!input.anchorEntryId) {
    entries.push(movingEntry);
  } else {
    const anchorIndex = entries.findIndex(
      (entry) => entry.id === input.anchorEntryId,
    );
    if (anchorIndex < 0) {
      throw new Error(`Unable to find anchor entry '${input.anchorEntryId}'.`);
    }

    const destinationIndex =
      input.position === "before" ? anchorIndex : anchorIndex + 1;
    entries.splice(destinationIndex, 0, movingEntry);
  }

  const nextEntries = renumberEntries(
    entries,
    input.targetEntryId,
    input.updatedAt,
  );
  const orderChanged = nextEntries.some(
    (entry, index) => normalizedSection.entries[index]?.id !== entry.id,
  );

  if (!orderChanged) {
    return input.section;
  }

  return {
    ...input.section,
    entryOrderMode: "manual",
    entries: nextEntries,
  };
}
