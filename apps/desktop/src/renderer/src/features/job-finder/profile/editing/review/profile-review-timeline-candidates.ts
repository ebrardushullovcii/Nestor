import { normalizeWorkModeList } from "@nestor/contracts";
import type { ResumeImportFieldCandidateSummary } from "@nestor/contracts";
import {
  areEquivalentEducationRecords,
  areEquivalentExperienceRecords,
  scoreEducationRecordCompleteness,
  scoreExperienceRecordCompleteness,
} from "@nestor/job-finder/resume-record-identity";
import type {
  EducationFormEntry,
  ExperienceFormEntry,
} from "../../../shared/job-finder-types";
import { joinListInput } from "../../../shared/job-finder-utils";
import {
  isObject,
  normalizeIdentityText,
  normalizeIdentityDate,
  buildExperienceFormFingerprint,
  buildEducationFormFingerprint,
} from "./profile-review-value-fingerprint";

function normalizeExperienceWorkMode(
  value: unknown,
): ExperienceFormEntry["workMode"] {
  const normalized = normalizeWorkModeList(value);

  return Array.isArray(normalized)
    ? normalized.filter(
        (entry): entry is ExperienceFormEntry["workMode"][number] =>
          typeof entry === "string",
      )
    : [];
}

function buildExperienceIdentity(entry: ExperienceFormEntry) {
  return [
    normalizeIdentityText(entry.title),
    normalizeIdentityText(entry.companyName),
    normalizeIdentityDate(entry.startDate),
    normalizeIdentityDate(entry.endDate),
  ].join("|");
}

function buildEducationIdentity(entry: EducationFormEntry) {
  return [
    normalizeIdentityText(entry.schoolName),
    normalizeIdentityText(entry.degree),
    normalizeIdentityDate(entry.startDate),
    normalizeIdentityDate(entry.endDate),
  ].join("|");
}

function shouldReplaceCandidateEntry(
  existingScore: number,
  nextScore: number,
  existingKey: string,
  nextKey: string,
) {
  if (existingScore !== nextScore) {
    return existingScore < nextScore;
  }

  return nextKey.localeCompare(existingKey) < 0;
}

type TimelineReviewCandidateRecord = {
  id: string;
  sourceCandidateId?: string | null;
};

type TimelineCandidateMerger<Row extends TimelineReviewCandidateRecord> = {
  fromCandidate: (
    candidate: ResumeImportFieldCandidateSummary,
    value: Record<string, unknown>,
  ) => Row;
  matches: (
    row: Row,
    next: Row,
    candidate: ResumeImportFieldCandidateSummary,
  ) => boolean;
  score: (row: Row) => number;
};

function mergeTimelineReviewCandidates<
  Row extends TimelineReviewCandidateRecord,
>(
  existing: Row[],
  candidates: readonly ResumeImportFieldCandidateSummary[],
  section: "experience" | "education",
  merger: TimelineCandidateMerger<Row>,
): Row[] {
  const merged = [...existing];
  const canonicalEntryIds = new Set(
    existing
      .filter((entry) => !entry.sourceCandidateId)
      .map((entry) => entry.id),
  );

  for (const candidate of candidates) {
    if (
      candidate.target.section !== section ||
      candidate.target.key !== "record" ||
      !isObject(candidate.value)
    ) {
      continue;
    }

    const nextEntry = merger.fromCandidate(candidate, candidate.value);
    const matchingIndex = merged.findIndex((entry) =>
      merger.matches(entry, nextEntry, candidate),
    );

    if (matchingIndex === -1) {
      merged.push(nextEntry);
      continue;
    }

    const existingEntry = merged[matchingIndex];
    if (existingEntry && canonicalEntryIds.has(existingEntry.id)) {
      continue;
    }

    const existingScore = existingEntry ? merger.score(existingEntry) : 0;
    const nextScore = merger.score(nextEntry);
    const existingKey =
      existingEntry?.sourceCandidateId ?? existingEntry?.id ?? "";
    const nextKey = nextEntry.sourceCandidateId ?? nextEntry.id;

    if (
      shouldReplaceCandidateEntry(
        existingScore,
        nextScore,
        existingKey,
        nextKey,
      )
    ) {
      merged.splice(matchingIndex, 1, nextEntry);
    }
  }

  return merged;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function listText(value: unknown): string {
  return joinListInput(
    Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
}

function experienceFromCandidate(
  candidate: ResumeImportFieldCandidateSummary,
  value: Record<string, unknown>,
): ExperienceFormEntry {
  const nextEntry: ExperienceFormEntry = {
    id: candidate.target.recordId ?? candidate.id,
    companyName: text(value.companyName),
    companyUrl: text(value.companyUrl),
    title: text(value.title),
    employmentType: text(value.employmentType),
    location: text(value.location),
    workMode: normalizeExperienceWorkMode(value.workMode),
    startDate: text(value.startDate),
    endDate: text(value.endDate),
    isCurrent: value.isCurrent === true,
    summary: text(value.summary),
    achievements: listText(value.achievements),
    skills: listText(value.skills),
    domainTags: listText(value.domainTags),
    peopleManagementScope: text(value.peopleManagementScope),
    ownershipScope: text(value.ownershipScope),
  };
  return {
    ...nextEntry,
    sourceCandidateId: candidate.id,
    sourceCandidateFingerprint: buildExperienceFormFingerprint(nextEntry),
  };
}

function educationFromCandidate(
  candidate: ResumeImportFieldCandidateSummary,
  value: Record<string, unknown>,
): EducationFormEntry {
  const nextEntry: EducationFormEntry = {
    id: candidate.target.recordId ?? candidate.id,
    schoolName: text(value.schoolName),
    degree: text(value.degree),
    fieldOfStudy: text(value.fieldOfStudy),
    location: text(value.location),
    startDate: text(value.startDate),
    endDate: text(value.endDate),
    summary: text(value.summary),
  };
  return {
    ...nextEntry,
    sourceCandidateId: candidate.id,
    sourceCandidateFingerprint: buildEducationFormFingerprint(nextEntry),
  };
}

export function mergeExperienceReviewCandidates(
  existing: ExperienceFormEntry[],
  candidates: readonly ResumeImportFieldCandidateSummary[],
) {
  return mergeTimelineReviewCandidates(existing, candidates, "experience", {
    fromCandidate: experienceFromCandidate,
    matches: (entry, next, candidate) =>
      entry.id === candidate.target.recordId ||
      buildExperienceIdentity(entry) === buildExperienceIdentity(next) ||
      areEquivalentExperienceRecords(entry, next),
    score: scoreExperienceRecordCompleteness,
  });
}

export function mergeEducationReviewCandidates(
  existing: EducationFormEntry[],
  candidates: readonly ResumeImportFieldCandidateSummary[],
) {
  return mergeTimelineReviewCandidates(existing, candidates, "education", {
    fromCandidate: educationFromCandidate,
    matches: (entry, next) =>
      buildEducationIdentity(entry) === buildEducationIdentity(next) ||
      areEquivalentEducationRecords(entry, next),
    score: scoreEducationRecordCompleteness,
  });
}
