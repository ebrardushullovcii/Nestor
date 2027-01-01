import {
  ApplicationAttemptProgressSchema,
  ApplicationResumeArtifactSchema,
  type ApplicationAttemptProgress,
  type ApplicationResumeArtifact,
} from "@nestor/contracts";
import type { ApplicationContext } from "../preparation/application-context";
import { rebaseResumeArtifactPaths } from "../history/resume-artifact-reads";
export function attemptProgress(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "dataDir" | "archivePreviousResume" | "getApplication"
  >,
) {
  const { store, sql, dataDir, archivePreviousResume, getApplication } =
    context;
  return {
    /** This survives crashes and is independent of a completed review card. */
    saveAttemptProgress(
      id: number,
      attempt: number,
      progress: ApplicationAttemptProgress,
      options?: { allowSubmittedOrStopped?: boolean },
    ): boolean {
      const allowedStateClause = options?.allowSubmittedOrStopped
        ? "state IN ('running', 'submitted', 'stopped')"
        : "state = 'running'";
      const result =
        sql(`INSERT INTO application_attempt_progress (application_id, attempt, progress_json)
        SELECT id, attempt, ? FROM applications WHERE id = ? AND attempt = ? AND ${allowedStateClause}
        ON CONFLICT (application_id, attempt) DO UPDATE SET progress_json = excluded.progress_json`).run(
          JSON.stringify(ApplicationAttemptProgressSchema.parse(progress)),
          id,
          attempt,
        );
      return Number(result.changes) > 0;
    },

    getAttemptProgress(
      id: number,
      attempt: number,
    ): ApplicationAttemptProgress | null {
      const row = sql(`SELECT progress_json FROM application_attempt_progress
        WHERE application_id = ? AND attempt = ?`).get(id, attempt) as
        | { progress_json: string }
        | undefined;
      return row
        ? ApplicationAttemptProgressSchema.parse(JSON.parse(row.progress_json))
        : null;
    },

    earlierAttemptProgress(id: number, attempt: number) {
      const rows =
        sql(`SELECT attempt, progress_json FROM application_attempt_progress
        WHERE application_id = ? AND attempt < ? ORDER BY attempt`).all(
          id,
          attempt,
        ) as { attempt: number; progress_json: string }[];
      return rows.map((row) => ({
        attempt: row.attempt,
        ...ApplicationAttemptProgressSchema.parse(
          JSON.parse(row.progress_json),
        ),
      }));
    },

    setResumeArtifact(
      id: number,
      attempt: number,
      artifact: ApplicationResumeArtifact,
      profileDigest: string,
    ): boolean {
      const parsed = ApplicationResumeArtifactSchema.parse(artifact);
      artifact = rebaseResumeArtifactPaths(parsed, dataDir);
      return store.transaction(() => {
        const row = getApplication(id);
        if (!row || row.attempt !== attempt || row.state !== "running")
          return false;
        if (artifact.jobId !== String(row.jobId))
          throw new Error("The application resume belongs to another job.");
        const existing = sql(
          "SELECT attempt, execution_json, review_json FROM application_details WHERE application_id = ?",
        ).get(id) as
          | {
              attempt: number;
              execution_json: string | null;
              review_json: string | null;
            }
          | undefined;
        if (
          existing &&
          existing.attempt < attempt &&
          (existing.execution_json !== null || existing.review_json !== null)
        ) {
          // Keep the prior attempt's committed execution, review card, envelope,
          // and accessRecheck intact until this attempt writes a checkpoint
          // (`saveWork` / `saveConfirmedSubmissionWork`), while staging this
          // attempt's resume in `application_resume_archive` so crash/send
          // recovery and `getResumeArtifact` see it immediately.
          sql(`INSERT INTO application_resume_archive (application_id, attempt, resume_artifact_json)
            VALUES (?, ?, ?)
            ON CONFLICT(application_id, attempt) DO UPDATE SET
              resume_artifact_json = excluded.resume_artifact_json`).run(
            id,
            attempt,
            JSON.stringify(artifact),
          );
          return true;
        }
        archivePreviousResume(id, attempt);
        sql(
          "DELETE FROM application_resume_archive WHERE application_id = ? AND attempt = ?",
        ).run(id, attempt);
        sql(`INSERT INTO application_details (application_id, attempt, resume_artifact_json, profile_digest)
          VALUES (?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET attempt = excluded.attempt,
          resume_artifact_json = excluded.resume_artifact_json, execution_json = NULL,
          review_json = NULL, authority_envelope_id = NULL, profile_digest = excluded.profile_digest`).run(
          id,
          attempt,
          JSON.stringify(artifact),
          profileDigest,
        );
        return true;
      });
    },
  };
}
