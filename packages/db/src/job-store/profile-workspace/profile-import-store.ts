import { CandidateProfileSchema } from "@nestor/contracts";
import type { JobFinderRepository } from "../../repository-types";
import type { ProfileStore } from "../profile/profile-store";
import type { PreferencesStore } from "../profile/preferences-store";
import type { SQLInputValue } from "node:sqlite";
import type { JobStore } from "../shared/store";
import {
  createSavedAnswersStore,
  readSavedApplicationAnswers,
} from "../needs-you/answers/saved/saved-answers";
import { createImportRows } from "./import-rows";

export const PROFILE_IMPORT_SCHEMA = `
CREATE TABLE IF NOT EXISTS profile_import_runs(id TEXT PRIMARY KEY,source_resume_id TEXT NOT NULL,status TEXT NOT NULL,started_at TEXT NOT NULL,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS profile_import_runs_source ON profile_import_runs(source_resume_id,started_at DESC,id);
CREATE INDEX IF NOT EXISTS profile_import_runs_status ON profile_import_runs(status,started_at DESC,id);
CREATE TABLE IF NOT EXISTS profile_import_documents(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,source_resume_id TEXT NOT NULL,created_at TEXT NOT NULL,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS profile_import_documents_run ON profile_import_documents(run_id,created_at DESC,id);
CREATE TABLE IF NOT EXISTS profile_import_candidates(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,resolution TEXT NOT NULL,created_at TEXT NOT NULL,value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS profile_import_candidates_run ON profile_import_candidates(run_id,resolution,created_at DESC,id);
`;
type ImportMethods = Pick<
  JobFinderRepository,
  | "listResumeImportRuns"
  | "getLatestResumeImportRun"
  | "upsertResumeImportRun"
  | "listResumeImportDocumentBundles"
  | "listResumeImportFieldCandidates"
  | "replaceResumeImportRunArtifacts"
  | "finalizeResumeImportRun"
>;
export function createProfileImportStore(
  store: JobStore,
  profile: ProfileStore,
  preferences: PreferencesStore,
) {
  const answers = createSavedAnswersStore(store);
  const version = () =>
    Number(
      store.sql("SELECT version FROM profile_revision WHERE id=1").get()!
        .version,
    );
  const current = () => CandidateProfileSchema.parse(profile.read());
  const { runs, documents, candidates, writeRun, replace } =
    createImportRows(store);
  const methods: ImportMethods = {
    listResumeImportRuns: (options) =>
      Promise.resolve().then(() => {
        const where: string[] = [];
        const args: SQLInputValue[] = [];
        if (options?.sourceResumeId) {
          where.push("source_resume_id=?");
          args.push(options.sourceResumeId);
        }
        if (options?.statuses?.length) {
          where.push("status IN (SELECT value FROM json_each(?))");
          args.push(JSON.stringify(options.statuses));
        }
        return runs(where.join(" AND ") || "1", args, options?.limit);
      }),
    getLatestResumeImportRun: (source) =>
      Promise.resolve().then(
        () =>
          runs(
            source ? "source_resume_id=?" : "1",
            source ? [source] : [],
            1,
          )[0] ?? null,
      ),
    upsertResumeImportRun: (row) =>
      Promise.resolve().then(() => store.transaction(() => writeRun(row))),
    listResumeImportDocumentBundles: (options) =>
      Promise.resolve().then(() => {
        const where: string[] = [];
        const args: SQLInputValue[] = [];
        if (options?.sourceResumeId) {
          where.push("source_resume_id=?");
          args.push(options.sourceResumeId);
        }
        if (options?.runId) {
          where.push("run_id=?");
          args.push(options.runId);
        }
        return documents(where.join(" AND ") || "1", args);
      }),
    listResumeImportFieldCandidates: (options) =>
      Promise.resolve().then(() => {
        const where: string[] = [];
        const args: SQLInputValue[] = [];
        if (options?.runId) {
          where.push("run_id=?");
          args.push(options.runId);
        }
        const resolutions = options?.resolution
          ? [options.resolution]
          : options?.resolutions;
        if (resolutions?.length) {
          where.push("resolution IN (SELECT value FROM json_each(?))");
          args.push(JSON.stringify(resolutions));
        }
        return candidates(where.join(" AND ") || "1", args);
      }),
    replaceResumeImportRunArtifacts: (input) =>
      Promise.resolve().then(() => store.transaction(() => replace(input))),
    finalizeResumeImportRun: (input) =>
      Promise.resolve().then(() =>
        store.transaction(() => {
          if (
            input.expectedProfileRevision !== undefined &&
            input.expectedProfileRevision !== version()
          )
            return {
              status: "stale" as const,
              profile: current(),
              searchPreferences: preferences.goals.read(),
              revision: version(),
            };
          profile.replace(input.profile);
          preferences.goals.replace(input.searchPreferences);
          replace(input);
          for (const answer of input.savedAnswers ?? []) {
            if (
              !answers.get({ key: answer.key, scope: answer.scope }) &&
              (!answer.kind ||
                !readSavedApplicationAnswers(store).some(
                  (saved) => saved.kind === answer.kind,
                ))
            )
              answers.upsert(answer);
          }
          return {
            status: "applied" as const,
            profile: current(),
            searchPreferences: preferences.goals.read(),
            revision: version(),
          };
        }),
      ),
  };
  return { methods };
}
