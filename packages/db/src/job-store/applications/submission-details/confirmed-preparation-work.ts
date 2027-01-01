import {
  ApplicationResumeArtifactSchema,
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
} from "@nestor/contracts";
import { recordObservedApplicationTargets } from "../../postings/observed-apply-urls";
import type { ApplicationContext } from "../preparation/application-context";
import type { ApplicationWork } from "../preparation/attempt-resume-files";
import {
  rebaseResumeArtifactPaths,
  isExecutionSubmitted,
} from "../history/resume-artifact-reads";
export function confirmedPreparationWork(
  context: Pick<
    ApplicationContext,
    | "store"
    | "sql"
    | "dataDir"
    | "archivePreviousResume"
    | "changed"
    | "getApplication"
  >,
) {
  const {
    store,
    sql,
    dataDir,
    archivePreviousResume,
    changed,
    getApplication,
  } = context;
  return {
    /**
     * Persists confirmed submission details for either the active attempt or
     * an earlier attempt whose send just confirmed, preserving any newer
     * attempt's draft resume in `application_resume_archive` separately.
     */
    saveConfirmedSubmissionWork(
      id: number,
      work: Omit<ApplicationWork, "accessRecheck"> & {
        currentAttempt: number;
      },
    ): boolean {
      const parsedArtifact = ApplicationResumeArtifactSchema.parse(
        work.resumeArtifact,
      );
      const resumeArtifact = rebaseResumeArtifactPaths(parsedArtifact, dataDir);
      const execution = ApplyExecutionResultSchema.parse(work.execution);
      const review = ApplicationReviewCardSchema.nullable().parse(
        work.reviewCard,
      );
      return store.transaction(() => {
        const current = getApplication(id);
        const allowedStates =
          execution.state === "submitted"
            ? ["running", "submitted", "stopped"]
            : ["running", "submitted"];
        if (
          !current ||
          current.attempt !== work.currentAttempt ||
          !allowedStates.includes(current.state)
        )
          return false;
        if (resumeArtifact.jobId !== String(current.jobId))
          throw new Error("The application resume belongs to another job.");
        if (work.attempt < work.currentAttempt) {
          const existingDetails = sql(
            "SELECT attempt, execution_json FROM application_details WHERE application_id = ?",
          ).get(id) as
            | { attempt: number; execution_json: string | null }
            | undefined;
          // Never let a late confirmation for an earlier attempt overwrite a
          // newer attempt that already persisted submitted details.
          if (
            existingDetails &&
            existingDetails.attempt > work.attempt &&
            isExecutionSubmitted(existingDetails.execution_json)
          ) {
            return false;
          }
          // Archive the newer attempt's draft PDF before restoring the
          // confirmed earlier attempt's resume and details.
          sql(`INSERT OR IGNORE INTO application_resume_archive (application_id, attempt, resume_artifact_json)
            SELECT application_id, attempt, resume_artifact_json FROM application_details
            WHERE application_id = ? AND attempt != ?`).run(id, work.attempt);
        } else {
          archivePreviousResume(id, work.attempt);
        }
        sql(
          "DELETE FROM application_resume_archive WHERE application_id = ? AND attempt = ?",
        ).run(id, work.attempt);
        const executionJson = JSON.stringify(execution);
        const reviewJson = review ? JSON.stringify(review) : null;
        sql(`INSERT INTO application_details
          (application_id, attempt, resume_artifact_json, execution_json, review_json, authority_envelope_id, profile_digest)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET
          attempt = excluded.attempt, resume_artifact_json = excluded.resume_artifact_json,
          execution_json = excluded.execution_json, review_json = excluded.review_json,
          authority_envelope_id = excluded.authority_envelope_id, profile_digest = excluded.profile_digest, access_recheck = 0`).run(
          id,
          work.attempt,
          JSON.stringify(resumeArtifact),
          executionJson,
          reviewJson,
          work.authorityEnvelopeId,
          work.profileDigest,
        );
        recordObservedApplicationTargets(sql, current.jobId, {
          executionJson,
          reviewJson,
        });
        changed([current.jobId]);
        return true;
      });
    },
  };
}
