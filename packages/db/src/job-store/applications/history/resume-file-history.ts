import { type SubmissionOutcomeRecord } from "@nestor/contracts";
import { rebaseResumePdfPath } from "../../documents/rebase-path";
import type { ApplicationContext } from "../preparation/application-context";
export function resumeFileHistory(
  context: Pick<ApplicationContext, "sql" | "dataDir">,
) {
  const { sql, dataDir } = context;
  return {
    /** Indexed reads of the selected send and historical PDF/DOCX copies for this job. */
    getSendResumeHash(receipt: SubmissionOutcomeRecord): string | null {
      const row = sql(`SELECT json_extract(value, '$.resumeSha256') AS digest
        FROM send_preflights WHERE id = ? AND idempotency_key = ?
        AND json_extract(value, '$.jobId') = ?`).get(
        receipt.preflightId,
        receipt.idempotencyKey,
        receipt.jobId,
      );
      return typeof row?.digest === "string" ? row.digest.toLowerCase() : null;
    },

    resumePathsByHash(jobId: number, digest: string): string[] {
      return sql(`SELECT path FROM resume_pdf_assets WHERE job_id = ? AND sha256 = ? COLLATE NOCASE
        UNION
        SELECT json_extract(d.resume_artifact_json, '$.filePath') AS path
        FROM applications a JOIN application_resume_archive d ON d.application_id = a.id
        WHERE a.job_id = ?
          AND json_valid(d.resume_artifact_json)
          AND json_extract(d.resume_artifact_json, '$.sha256') = ? COLLATE NOCASE
        UNION
        SELECT json_extract(d.resume_artifact_json, '$.filePath') AS path
        FROM applications a JOIN application_details d ON d.application_id = a.id
        WHERE a.job_id = ?
          AND json_valid(d.resume_artifact_json)
          AND json_extract(d.resume_artifact_json, '$.sha256') = ? COLLATE NOCASE
        UNION
        SELECT json_extract(d.resume_artifact_json, '$.docx.filePath') AS path
        FROM applications a JOIN application_resume_archive d ON d.application_id = a.id
        WHERE a.job_id = ?
          AND json_valid(d.resume_artifact_json)
          AND json_extract(d.resume_artifact_json, '$.docx.filePath') IS NOT NULL
          AND json_extract(d.resume_artifact_json, '$.docx.sha256') = ? COLLATE NOCASE
        UNION
        SELECT json_extract(d.resume_artifact_json, '$.docx.filePath') AS path
        FROM applications a JOIN application_details d ON d.application_id = a.id
        WHERE a.job_id = ?
          AND json_valid(d.resume_artifact_json)
          AND json_extract(d.resume_artifact_json, '$.docx.filePath') IS NOT NULL
          AND json_extract(d.resume_artifact_json, '$.docx.sha256') = ? COLLATE NOCASE`)
        .all(
          jobId,
          digest,
          jobId,
          digest,
          jobId,
          digest,
          jobId,
          digest,
          jobId,
          digest,
        )
        .map((row) =>
          rebaseResumePdfPath(String(row.path), dataDir, { sha256: digest }),
        );
    },

    /** Job-level fallbacks without a send digest must predate or coincide with the press. */
    resumePdfAssetsThrough(
      jobId: number,
      throughMs: number,
    ): { filePath: string; sha256: string }[] {
      const rows = sql(`SELECT path, sha256 FROM resume_pdf_assets
        WHERE job_id = ? AND approved_at <= ?
        ORDER BY approved_at DESC, path, sha256`).all(jobId, throughMs) as {
        path: string;
        sha256: string;
      }[];
      return rows.map((row) => ({
        filePath: rebaseResumePdfPath(row.path, dataDir, {
          sha256: row.sha256,
        }),
        sha256: row.sha256.toLowerCase(),
      }));
    },
  };
}
