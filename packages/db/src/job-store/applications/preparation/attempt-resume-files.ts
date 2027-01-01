import { resumeFileHistory } from "../history/resume-file-history";
import {
  ApplicationReviewCardSchema,
  ApplyExecutionResultSchema,
  type ApplicationResumeArtifact,
  type ApplicationReviewCard,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import type { ApplicationContext } from "./application-context";
export function attemptResumeFiles(
  context: Pick<
    ApplicationContext,
    "sql" | "dataDir" | "parseRebasedResumeArtifact" | "getResumeArtifact"
  >,
) {
  const { sql, parseRebasedResumeArtifact, getResumeArtifact } = context;
  return {
    /** Details for one application, never part of a list or workspace snapshot. */
    getWork(id: number): ApplicationWork | null {
      const row = sql(
        "SELECT * FROM application_details WHERE application_id = ?",
      ).get(id) as
        | {
            attempt: number;
            resume_artifact_json: string;
            execution_json: string | null;
            review_json: string | null;
            authority_envelope_id: string | null;
            access_recheck: number;
            profile_digest: string;
          }
        | undefined;
      const resumeArtifact = row?.execution_json
        ? parseRebasedResumeArtifact(row.resume_artifact_json)
        : null;
      return row?.execution_json && resumeArtifact
        ? {
            attempt: row.attempt,
            resumeArtifact,
            execution: ApplyExecutionResultSchema.parse(
              JSON.parse(row.execution_json),
            ),
            reviewCard: row.review_json
              ? ApplicationReviewCardSchema.parse(JSON.parse(row.review_json))
              : null,
            authorityEnvelopeId: row.authority_envelope_id,
            accessRecheck: row.access_recheck > 0,
            profileDigest: row.profile_digest,
          }
        : null;
    },

    getResumeArtifact,

    /** Find the catalog artifact that supplied a retained upload (PDF or companion DOCX). */
    findResumeArtifact(
      id: number,
      artifactId: string,
      throughAttempt: number,
      digest?: string,
    ): ApplicationResumeArtifact | null {
      const docxParentId = artifactId.endsWith("_docx")
        ? artifactId.slice(0, -"_docx".length)
        : null;
      const row = sql(`SELECT resume_artifact_json FROM (
        SELECT attempt, resume_artifact_json FROM application_details WHERE application_id = ?
        UNION ALL
        SELECT attempt, resume_artifact_json FROM application_resume_archive WHERE application_id = ?
      ) WHERE attempt <= ?
        AND json_valid(resume_artifact_json)
        AND (
          (
            json_extract(resume_artifact_json, '$.id') = ?
            AND (
              ? IS NULL
              OR json_extract(resume_artifact_json, '$.sha256') = ? COLLATE NOCASE
              OR json_extract(resume_artifact_json, '$.docx.sha256') = ? COLLATE NOCASE
            )
          )
          OR (
            ? IS NOT NULL
            AND json_extract(resume_artifact_json, '$.id') = ?
            AND json_extract(resume_artifact_json, '$.docx.sha256') IS NOT NULL
            AND (
              ? IS NULL
              OR json_extract(resume_artifact_json, '$.docx.sha256') = ? COLLATE NOCASE
            )
          )
        )
      ORDER BY attempt DESC LIMIT 1`).get(
        id,
        id,
        throughAttempt,
        artifactId,
        digest ?? null,
        digest ?? null,
        digest ?? null,
        docxParentId,
        docxParentId,
        digest ?? null,
        digest ?? null,
      );
      return row
        ? parseRebasedResumeArtifact(String(row.resume_artifact_json))
        : null;
    },
    ...resumeFileHistory(context),
  };
}

export interface ApplicationWork {
  attempt: number;
  resumeArtifact: ApplicationResumeArtifact;
  execution: ApplyExecutionResult;
  reviewCard: ApplicationReviewCard | null;
  authorityEnvelopeId: string | null;
  accessRecheck: boolean;
  profileDigest: string;
}
