import type { ResumeProfileExtraction } from "@nestor/ai-providers";
import { type CandidateProfile } from "@nestor/contracts";
import {
  areEquivalentEducationRecords,
  areEquivalentExperienceRecords,
  scoreEducationRecordCompleteness,
  scoreExperienceRecordCompleteness,
} from "./resume-record-identity";

import {
  normalizeText,
  uniqueStrings,
} from "../../shared/job-finder-text-and-ids";
import {
  normalizeRecordKey,
  uniqueRecordId,
  buildExtractionId,
  safeStringArray,
  preferLongerText,
} from "./profile-record-merge-identity";

function keepMostCompleteInPlace<TRecord>(
  records: readonly TRecord[],
  isSameRecord: (left: TRecord, right: TRecord) => boolean,
  completeness: (record: TRecord) => number,
): TRecord[] {
  const kept: TRecord[] = [];
  for (const record of records) {
    const duplicateIndex = kept.findIndex((existing) =>
      isSameRecord(existing, record),
    );
    if (duplicateIndex === -1) {
      kept.push(record);
      continue;
    }
    const existing = kept[duplicateIndex];
    if (
      existing !== undefined &&
      completeness(record) > completeness(existing)
    ) {
      kept[duplicateIndex] = record;
    }
  }
  return kept;
}

function mergeWorkModes(
  existing: CandidateProfile["experiences"][number]["workMode"] | undefined,
  incoming: CandidateProfile["experiences"][number]["workMode"] | undefined,
): CandidateProfile["experiences"][number]["workMode"] {
  return [...new Set([...(existing ?? []), ...(incoming ?? [])])];
}

export function mergeExperienceRecords(
  existing: CandidateProfile["experiences"],
  extracted: ResumeProfileExtraction["experiences"],
  options: { replaceAchievementsForRecordIds?: readonly string[] } = {},
): CandidateProfile["experiences"] {
  // Duplicate saved cards collapse into the more complete one, in the place
  // the first of them held: sorting by completeness first reordered the
  // person's whole work history on every import.
  const merged = keepMostCompleteInPlace(
    existing,
    areEquivalentExperienceRecords,
    scoreExperienceRecordCompleteness,
  );

  extracted.forEach((entry, index) => {
    const key = normalizeRecordKey([
      entry.companyName,
      entry.title,
      entry.startDate,
    ]);
    const matchIndex = merged.findIndex(
      (existingEntry) =>
        ("id" in entry && entry.id === existingEntry.id) ||
        normalizeRecordKey([
          existingEntry.companyName,
          existingEntry.title,
          existingEntry.startDate,
        ]) === key ||
        areEquivalentExperienceRecords(existingEntry, entry),
    );
    const match = matchIndex === -1 ? null : (merged[matchIndex] ?? null);
    const nextEntry = {
      id:
        match?.id ??
        uniqueRecordId(
          merged,
          buildExtractionId("experience", index, [
            entry.companyName,
            entry.title,
            entry.startDate,
          ]),
        ),
      ...mergeExperiencePlacement(entry, match),
      ...mergeExperienceDatesAndSummary(entry, match),
      achievements:
        match && options.replaceAchievementsForRecordIds?.includes(match.id)
          ? uniqueStrings(safeStringArray(entry.achievements))
          : uniqueStrings([
              ...safeStringArray(match?.achievements),
              ...safeStringArray(entry.achievements),
            ]),
      skills: uniqueStrings([
        ...safeStringArray(match?.skills),
        ...safeStringArray(entry.skills),
      ]),
      domainTags: uniqueStrings([
        ...safeStringArray(match?.domainTags),
        ...safeStringArray(entry.domainTags),
      ]),
      ...mergeExperienceScope(entry, match),
    };

    if (matchIndex === -1) {
      merged.push(nextEntry);
      return;
    }

    merged.splice(matchIndex, 1, nextEntry);
  });

  return merged;
}

export function mergeEducationRecords(
  existing: CandidateProfile["education"],
  extracted: ResumeProfileExtraction["education"],
): CandidateProfile["education"] {
  const merged = keepMostCompleteInPlace(
    existing,
    areEquivalentEducationRecords,
    scoreEducationRecordCompleteness,
  );

  // The identity rules need a school. A record without one (a degree read
  // without its school) still matches the very same reading on re-import.
  const sameReading = (
    left: CandidateProfile["education"][number],
    right: ResumeProfileExtraction["education"][number],
  ) => {
    const key = (record: typeof left | typeof right) =>
      [
        record.schoolName,
        record.degree,
        record.fieldOfStudy,
        record.startDate,
        record.endDate,
      ]
        .map((part) => normalizeText(part ?? ""))
        .join("|");
    return (
      Boolean(left.degree || left.fieldOfStudy) && key(left) === key(right)
    );
  };

  extracted.forEach((entry, index) => {
    const matchIndex = merged.findIndex(
      (existingEntry) =>
        areEquivalentEducationRecords(existingEntry, entry) ||
        sameReading(existingEntry, entry),
    );
    const match = matchIndex === -1 ? null : (merged[matchIndex] ?? null);
    const nextEntry = {
      id:
        match?.id ??
        uniqueRecordId(
          merged,
          buildExtractionId("education", index, [
            entry.schoolName,
            entry.degree,
            entry.startDate,
          ]),
        ),
      ...mergeEducationFields(entry, match),
    };

    if (matchIndex === -1) {
      merged.push(nextEntry);
      return;
    }

    merged.splice(matchIndex, 1, nextEntry);
  });

  return merged;
}

function mergeExperiencePlacement(
  entry: ResumeProfileExtraction["experiences"][number],
  match: CandidateProfile["experiences"][number] | null,
) {
  return {
    companyName: entry.companyName ?? match?.companyName ?? null,
    companyUrl: entry.companyUrl ?? match?.companyUrl ?? null,
    title: entry.title ?? match?.title ?? null,
    employmentType: entry.employmentType ?? match?.employmentType ?? null,
    location: entry.location ?? match?.location ?? null,
    workMode: mergeWorkModes(match?.workMode, entry.workMode),
  };
}

function mergeExperienceDatesAndSummary(
  entry: ResumeProfileExtraction["experiences"][number],
  match: CandidateProfile["experiences"][number] | null,
) {
  return {
    startDate: entry.startDate ?? match?.startDate ?? null,
    endDate: entry.endDate ?? match?.endDate ?? null,
    isCurrent: entry.isCurrent,
    isDraft:
      !(entry.companyName ?? match?.companyName) &&
      !(entry.title ?? match?.title),
    summary: preferLongerText(match?.summary, entry.summary),
  };
}

function mergeExperienceScope(
  entry: ResumeProfileExtraction["experiences"][number],
  match: CandidateProfile["experiences"][number] | null,
) {
  return {
    peopleManagementScope:
      entry.peopleManagementScope ?? match?.peopleManagementScope ?? null,
    ownershipScope: entry.ownershipScope ?? match?.ownershipScope ?? null,
  };
}

function mergeEducationFields(
  entry: ResumeProfileExtraction["education"][number],
  match: CandidateProfile["education"][number] | null,
) {
  return {
    schoolName: entry.schoolName ?? match?.schoolName ?? null,
    degree: entry.degree ?? match?.degree ?? null,
    fieldOfStudy: preferLongerText(match?.fieldOfStudy, entry.fieldOfStudy),
    location: entry.location ?? match?.location ?? null,
    startDate: entry.startDate ?? match?.startDate ?? null,
    endDate: entry.endDate ?? match?.endDate ?? null,
    isDraft: !(entry.schoolName ?? match?.schoolName),
    summary: preferLongerText(match?.summary, entry.summary),
  };
}
