import type { PatchWorkspace } from "./profile-copilot-dependencies";
import {
  type ProfileCopilotPatchGroup,
  CandidateProfileSchema,
  CandidateExperienceSchema,
  CandidateEducationSchema,
  CandidateCertificationSchema,
  CandidateProjectSchema,
  CandidateLinkSchema,
  CandidateLanguageSchema,
  CandidateProofBankEntrySchema,
} from "@nestor/contracts";
import { createUniqueId } from "../../shared/job-finder-text-and-ids";
import {
  areEquivalentExperienceRecords,
  areEquivalentEducationRecords,
} from "../../resume-import/record-identity/resume-record-identity";

type RecordPatch<TRecord extends { id: string }> = {
  [TKey in keyof Omit<TRecord, "id">]?: TRecord[TKey] | undefined;
} & { id: string };

/**
 * A role the Assistant adds goes where it belongs in time. Appended, the
 * newest job from a split ("Senior Backend Engineer from 2023") sat below a
 * 2015 internship. Only a list that already runs newest first is reordered,
 * and only the new card moves.
 */
function placeNewExperiencesByDate<
  TRecord extends { id: string; startDate?: string | null },
>(before: readonly TRecord[], after: readonly TRecord[]): TRecord[] {
  const beforeIds = new Set(before.map((entry) => entry.id));
  const added = after.filter((entry) => !beforeIds.has(entry.id));
  const kept = after.filter((entry) => beforeIds.has(entry.id));
  if (added.length === 0) {
    return [...after];
  }
  const startOf = (entry: TRecord) => entry.startDate?.trim() || null;
  const datedKept = kept.map(startOf).filter((date): date is string => !!date);
  const newestFirst = datedKept.every(
    (date, index) => index === 0 || (datedKept[index - 1] ?? "") >= date,
  );
  if (!newestFirst) {
    return [...after];
  }
  const next = [...kept];
  for (const entry of added) {
    const start = startOf(entry);
    const index = start
      ? next.findIndex((existing) => {
          const existingStart = startOf(existing);
          return existingStart !== null && existingStart < start;
        })
      : -1;
    if (index === -1) {
      next.push(entry);
    } else {
      next.splice(index, 0, entry);
    }
  }
  return next;
}

function replaceOrInsertRecord<TRecord extends { id: string }>(
  records: readonly TRecord[],
  record: RecordPatch<TRecord>,
  materializeRecord: (incoming: RecordPatch<TRecord>) => TRecord,
  isSameRecord?: (existing: TRecord, incoming: RecordPatch<TRecord>) => boolean,
): TRecord[] {
  const existingIndex = records.findIndex((entry) => entry.id === record.id);

  if (existingIndex >= 0) {
    const existing = records[existingIndex] as TRecord;
    const next = [...records];
    next[existingIndex] = mergeRecordIntoExisting(existing, record);
    return next;
  }

  // The assistant usually describes the record it means ("my Marketing
  // Manager role") instead of quoting its id. Matching on identity fields
  // turns "add the company to that role" into an edit of the existing card
  // rather than a second card beside it.
  const equivalentIndex = isSameRecord
    ? records.findIndex((entry) => isSameRecord(entry, record))
    : -1;
  if (equivalentIndex >= 0) {
    const existing = records[equivalentIndex] as TRecord;
    const next = [...records];
    next[equivalentIndex] = mergeRecordIntoExisting(existing, record);
    return next;
  }

  return [...records, materializeRecord(record)];
}

/**
 * Omitted fields keep the value already on the card. Explicit nulls, empty
 * lists, and booleans win, so the assistant can clear a location or remove
 * the final bullet without disturbing unrelated fields.
 */
function mergeRecordIntoExisting<TRecord extends { id: string }>(
  existing: TRecord,
  incoming: RecordPatch<TRecord>,
): TRecord {
  const merged: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(
    incoming as Record<string, unknown>,
  )) {
    if (key === "id") {
      continue;
    }
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged as TRecord;
}

function removeRecord<TRecord extends { id: string }>(
  records: readonly TRecord[],
  recordId: string,
): TRecord[] {
  return records.filter((entry) => entry.id !== recordId);
}

function reorderRecords<TRecord extends { id: string }>(
  records: readonly TRecord[],
  orderedRecordIds: readonly string[],
): TRecord[] {
  const recordsById = new Map(records.map((record) => [record.id, record]));
  if (
    orderedRecordIds.length !== records.length ||
    orderedRecordIds.some((recordId) => !recordsById.has(recordId))
  ) {
    throw new Error(
      "The education order must name every saved education card once.",
    );
  }
  return orderedRecordIds.map((recordId) => recordsById.get(recordId)!);
}

export function applyProfileHistoryOperation(
  next: PatchWorkspace,
  operation: ProfileCopilotPatchGroup["operations"][number],
): void {
  switch (operation.operation) {
    case "upsert_experience_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        experiences: placeNewExperiencesByDate(
          next.profile.experiences,
          replaceOrInsertRecord(
            next.profile.experiences,
            {
              ...operation.record,
              id: operation.record.id ?? createUniqueId("experience"),
            },
            (record) => CandidateExperienceSchema.parse(record),
            areEquivalentExperienceRecords,
          ),
        ),
      });
      break;
    case "remove_experience_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        experiences: removeRecord(next.profile.experiences, operation.recordId),
      });
      break;
    case "upsert_education_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        education: replaceOrInsertRecord(
          next.profile.education,
          {
            ...operation.record,
            id: operation.record.id ?? createUniqueId("education"),
          },
          (record) => CandidateEducationSchema.parse(record),
          areEquivalentEducationRecords,
        ),
      });
      break;
    case "remove_education_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        education: removeRecord(next.profile.education, operation.recordId),
      });
      break;
    case "reorder_education_records":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        education: reorderRecords(
          next.profile.education,
          operation.orderedRecordIds,
        ),
      });
      break;
    case "upsert_certification_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        certifications: replaceOrInsertRecord(
          next.profile.certifications,
          {
            ...operation.record,
            id: operation.record.id ?? createUniqueId("certification"),
          },
          (record) => CandidateCertificationSchema.parse(record),
        ),
      });
      break;
    case "remove_certification_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        certifications: removeRecord(
          next.profile.certifications,
          operation.recordId,
        ),
      });
      break;
    default:
      applyProfilePortfolioOperation(next, operation);
  }
}

function applyProfilePortfolioOperation(
  next: PatchWorkspace,
  operation: ProfileCopilotPatchGroup["operations"][number],
): void {
  switch (operation.operation) {
    case "upsert_project_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        projects: replaceOrInsertRecord(
          next.profile.projects,
          {
            ...operation.record,
            id: operation.record.id ?? createUniqueId("project"),
          },
          (record) => CandidateProjectSchema.parse(record),
        ),
      });
      break;
    case "remove_project_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        projects: removeRecord(next.profile.projects, operation.recordId),
      });
      break;
    case "upsert_link_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        links: replaceOrInsertRecord(
          next.profile.links,
          {
            ...operation.record,
            id: operation.record.id ?? createUniqueId("link"),
          },
          (record) => CandidateLinkSchema.parse(record),
        ),
      });
      break;
    case "remove_link_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        links: removeRecord(next.profile.links, operation.recordId),
      });
      break;
    case "upsert_language_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        spokenLanguages: replaceOrInsertRecord(
          next.profile.spokenLanguages,
          {
            ...operation.record,
            id: operation.record.id ?? createUniqueId("language"),
          },
          (record) => CandidateLanguageSchema.parse(record),
        ),
      });
      break;
    case "remove_language_record":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        spokenLanguages: removeRecord(
          next.profile.spokenLanguages,
          operation.recordId,
        ),
      });
      break;
    case "upsert_proof_point":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        proofBank: replaceOrInsertRecord(
          next.profile.proofBank,
          {
            ...operation.record,
            id: operation.record.id ?? createUniqueId("proof"),
          },
          (record) => CandidateProofBankEntrySchema.parse(record),
        ),
      });
      break;
    case "remove_proof_point":
      next.profile = CandidateProfileSchema.parse({
        ...next.profile,
        proofBank: removeRecord(next.profile.proofBank, operation.recordId),
      });
      break;
  }
}
