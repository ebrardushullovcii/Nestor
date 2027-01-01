import {
  ApplicationRecordSchema,
  CandidateProfileSchema,
  JobFinderSettingsSchema,
  JobSearchPreferencesSchema,
  ResumeDraftSchema,
  ResumeExportArtifactSchema,
  SavedJobSchema,
  SourceInstructionArtifactSchema,
} from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

export const ms = (value: string | null | undefined) =>
  value ? Date.parse(value) || 0 : 0;

/** Schema failures must never put a person's saved values in an error log. */
export function parse<T>(
  schema: { parse(value: unknown): T },
  value: unknown,
): T {
  try {
    return schema.parse(value);
  } catch {
    throw new Error(
      "The older workspace could not be imported. Its data is unchanged.",
    );
  }
}

export function readRows<T>(
  db: DatabaseSync,
  table: string,
  schema: { parse(value: unknown): T },
): T[] {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
      .get(table)
  )
    return [];
  return db
    .prepare(`SELECT value FROM "${table}" ORDER BY rowid`)
    .all()
    .map((row) => parse(schema, JSON.parse(String(row.value)) as unknown));
}

export type LegacyWorkspace = ReturnType<typeof readLegacyWorkspace>;

/** Everything the import keeps from the older file. */
export function readLegacyWorkspace(source: DatabaseSync) {
  const state = (key: string): unknown => {
    const row = source
      .prepare("SELECT value FROM singleton_state WHERE key=?")
      .get(key);
    return row ? (JSON.parse(String(row.value)) as unknown) : undefined;
  };
  const legacyProfile = state("profile");
  const profile =
    legacyProfile === undefined
      ? null
      : parse(CandidateProfileSchema, legacyProfile);
  const legacyGoals = state("search_preferences");
  const goals =
    legacyGoals === undefined
      ? null
      : parse(JobSearchPreferencesSchema, legacyGoals);
  const legacySettings = state("settings");
  const settings =
    legacySettings === undefined
      ? null
      : parse(JobFinderSettingsSchema, legacySettings);
  const jobs = readRows(source, "saved_jobs", SavedJobSchema);
  const drafts = readRows(source, "resume_drafts", ResumeDraftSchema);
  const exports = readRows(
    source,
    "resume_export_artifacts",
    ResumeExportArtifactSchema,
  );
  const applications = readRows(
    source,
    "application_records",
    ApplicationRecordSchema,
  );
  const instructions = readRows(
    source,
    "source_instruction_artifacts",
    SourceInstructionArtifactSchema,
  );
  return {
    state,
    profile,
    goals,
    settings,
    jobs,
    drafts,
    exports,
    applications,
    instructions,
  };
}
