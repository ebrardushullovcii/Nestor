import type { ApplicationResumeArtifact } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { getResumeArtifactFromStore } from "../history/resume-artifact-reads";

export function persistSubmittedResumeAssetFromStore(
  sql: JobStore["sql"],
  dataDir: string | null,
  jobId: number,
  applicationId: number,
  resultId: string,
  submittedAtMs: number,
): void {
  const attempt = parseReceiptAttempt(applicationId, resultId);
  if (attempt === null) return;
  let parsed: ApplicationResumeArtifact | null;
  try {
    parsed = getResumeArtifactFromStore(sql, dataDir, applicationId, attempt);
  } catch {
    return;
  }
  if (!parsed) return;
  const sha256 = parsed.sha256?.trim();
  const filePath = parsed.filePath.trim();
  if (!sha256 || !filePath) return;
  const resumeRow = sql("SELECT approved_at FROM resumes WHERE job_id = ?").get(
    jobId,
  ) as { approved_at: number | null } | undefined;
  const parsedApprovedAt = parsed.approvedAt
    ? Date.parse(parsed.approvedAt)
    : Number.NaN;
  const approvedAt = Number.isFinite(parsedApprovedAt)
    ? parsedApprovedAt
    : (resumeRow?.approved_at ?? submittedAtMs);
  sql(
    `INSERT OR IGNORE INTO resume_pdf_assets (job_id, path, approved_at, sha256)
     VALUES (?, ?, ?, ?)`,
  ).run(jobId, filePath, approvedAt, sha256);
}

export function parseReceiptAttempt(
  applicationId: number,
  resultId: string,
): number | null {
  const prefix = `application_${applicationId}_attempt_`;
  if (!resultId.startsWith(prefix)) return null;
  const parsed = Number(resultId.slice(prefix.length));
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
