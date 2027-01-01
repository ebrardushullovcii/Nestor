import {
  CandidateProfileSchema,
  isRejectedReplacementResumeImport,
  ResumeImportRunSchema,
  ResumeImportFieldCandidateSchema,
  ResumeDocumentBundleSchema,
} from "@nestor/contracts";

import { createProfileWorkspace } from "./job-store/profile-workspace/profile-workspace";
import { readProfileSetupState } from "./job-store/profile-workspace/profile-setup";
import { createActivityControlStore } from "./job-store/shared/activity-control";
import type { JobStore } from "./job-store/shared/store";

/** Personal row-store reads never load job/application collections or old Profile values. */
export function readPersonalWorkspaceState(store: JobStore) {
  const personal = createProfileWorkspace(store);
  const activityControl = createActivityControlStore(store).read();
  return store.transaction(() => {
    const profile = CandidateProfileSchema.parse(personal.profile.read());
    // Read the newest import of any file, including a failed replacement file.
    const newest = store
      .sql(
        "SELECT id,value FROM profile_import_runs ORDER BY started_at DESC,id DESC LIMIT 1",
      )
      .get();
    const newestRun = newest
      ? ResumeImportRunSchema.parse(JSON.parse(String(newest.value)))
      : null;
    // A file the model said is not a resume never replaced the working one;
    // that resume's own import, with its open suggestions, is still current.
    const keptWorkingImport = isRejectedReplacementResumeImport(
      newestRun,
      profile.baseResume,
    );
    const run = keptWorkingImport
      ? store
          .sql(
            "SELECT id,value FROM profile_import_runs WHERE source_resume_id=? ORDER BY started_at DESC,id DESC LIMIT 1",
          )
          .get(profile.baseResume.id)
      : newest;
    const candidates = run
      ? store
          .sql(
            "SELECT value FROM profile_import_candidates WHERE run_id=? AND resolution IN ('needs_review','abstained') ORDER BY created_at,id",
          )
          .all(run.id!)
          .map((row) =>
            ResumeImportFieldCandidateSchema.parse(
              JSON.parse(String(row.value)),
            ),
          )
      : [];
    const bundle = run
      ? store
          .sql(
            "SELECT value FROM profile_import_documents WHERE run_id=? ORDER BY created_at DESC,id DESC LIMIT 1",
          )
          .get(run.id!)
      : undefined;
    return {
      profile,
      searchPreferences: personal.preferences.goals.read(),
      settings: personal.preferences.settings.read(),
      profileSetupState: readProfileSetupState(store),
      activityControl,
      latestResumeImportRun: !run
        ? null
        : run === newest
          ? newestRun
          : ResumeImportRunSchema.parse(JSON.parse(String(run.value))),
      latestResumeImportReviewCandidates: candidates,
      latestResumeImportBundle: bundle
        ? ResumeDocumentBundleSchema.parse(JSON.parse(String(bundle.value)))
        : null,
    };
  });
}
