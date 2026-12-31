import { resumePdfUsage } from "./resume-pdf-usage";
import { rebaseResumePdfPath } from "../documents/document-paths";

import type { ResumeContext } from "./resume-context";
import type { ResumeStore } from "./resume-store-types";
export function resumePdfFiles(
  context: Pick<ResumeContext, "store" | "sql" | "dataDir">,
): Pick<
  ResumeStore,
  | "rememberPdfHash"
  | "approvedJobIds"
  | "pdfPathsInUse"
  | "applicationResumeFile"
> {
  const { sql, dataDir } = context;
  return {
    rememberPdfHash(jobId, sha256) {
      const row = sql(
        "SELECT pdf_path, approved_at FROM resumes WHERE job_id = ? AND pdf_path IS NOT NULL AND approved_at IS NOT NULL",
      ).get(jobId) as { pdf_path: string; approved_at: number } | undefined;
      if (!row) return;
      const resolvedPath = rebaseResumePdfPath(row.pdf_path, dataDir, {
        sha256,
      });
      if (resolvedPath !== row.pdf_path) {
        sql(
          "UPDATE resumes SET pdf_path = ? WHERE job_id = ? AND pdf_path = ?",
        ).run(resolvedPath, jobId, row.pdf_path);
      }
      sql(
        `INSERT OR IGNORE INTO resume_pdf_assets (job_id, path, approved_at, sha256)
         VALUES (?, ?, ?, ?)`,
      ).run(jobId, resolvedPath, row.approved_at, sha256);
    },
    approvedJobIds() {
      return (
        sql(
          "SELECT job_id FROM resumes WHERE approved_at IS NOT NULL ORDER BY job_id",
        ).all() as { job_id: number }[]
      ).map((row) => row.job_id);
    },
    ...resumePdfUsage(context),
    applicationResumeFile(identity) {
      const row = sql(
        `SELECT path, sha256 FROM (
           SELECT 0 AS priority,
             json_extract(resume_artifact_json, '$.filePath') AS path,
             json_extract(resume_artifact_json, '$.sha256') AS sha256
           FROM application_details
           WHERE json_valid(resume_artifact_json)
             AND json_extract(resume_artifact_json, '$.exportArtifactId') = ?
             AND json_extract(resume_artifact_json, '$.sha256') IS NOT NULL
           UNION ALL
           SELECT 1 AS priority,
             json_extract(resume_artifact_json, '$.filePath') AS path,
             json_extract(resume_artifact_json, '$.sha256') AS sha256
           FROM application_resume_archive
           WHERE json_valid(resume_artifact_json)
             AND json_extract(resume_artifact_json, '$.exportArtifactId') = ?
             AND json_extract(resume_artifact_json, '$.sha256') IS NOT NULL
         ) ORDER BY priority ASC LIMIT 1`,
      ).get(identity, identity) as { path: string; sha256: string } | undefined;
      return row
        ? {
            ...row,
            path: rebaseResumePdfPath(row.path, dataDir, {
              sha256: row.sha256,
            }),
          }
        : null;
    },
  };
}
