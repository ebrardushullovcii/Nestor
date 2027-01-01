import {
  ApplicationResumeArtifactSchema,
  type ApplicationResumeArtifact,
  ApplyExecutionResultSchema,
} from "@nestor/contracts";
import { rebaseResumePdfPath } from "../../documents/rebase-path";
import type { JobStore } from "../../shared/store";

export function rebaseResumeArtifactPaths(
  artifact: ApplicationResumeArtifact,
  dataDir: string | null,
): ApplicationResumeArtifact {
  const filePath = rebaseResumePdfPath(artifact.filePath, dataDir, {
    sha256: artifact.sha256,
  });
  const docx = artifact.docx
    ? (() => {
        const rebasedDocxPath = rebaseResumePdfPath(
          artifact.docx.filePath,
          dataDir,
          { sha256: artifact.docx.sha256 },
        );
        return rebasedDocxPath === artifact.docx.filePath
          ? artifact.docx
          : { ...artifact.docx, filePath: rebasedDocxPath };
      })()
    : undefined;
  if (filePath === artifact.filePath && docx === artifact.docx) {
    return artifact;
  }
  return {
    ...artifact,
    filePath,
    ...(docx ? { docx } : {}),
  };
}

export function parseRebasedResumeArtifact(
  rawJson: string,
  dataDir: string | null,
): ApplicationResumeArtifact | null {
  // An empty object was used when no attachment was recorded. A damaged
  // attachment still needs to surface as an error to the caller.
  if (/^\s*\{\s*\}\s*$/u.test(rawJson)) return null;
  const parsed = ApplicationResumeArtifactSchema.parse(JSON.parse(rawJson));
  return rebaseResumeArtifactPaths(parsed, dataDir);
}

export function getResumeArtifactFromStore(
  sql: JobStore["sql"],
  dataDir: string | null,
  applicationId: number,
  attempt?: number,
): ApplicationResumeArtifact | null {
  if (attempt === undefined) {
    const details = sql(
      "SELECT attempt, resume_artifact_json, execution_json FROM application_details WHERE application_id = ?",
    ).get(applicationId) as
      | {
          attempt: number;
          resume_artifact_json: string;
          execution_json: string | null;
        }
      | undefined;
    if (details && isExecutionSubmitted(details.execution_json)) {
      return parseRebasedResumeArtifact(details.resume_artifact_json, dataDir);
    }
    const latest = sql(`SELECT resume_artifact_json FROM (
      SELECT attempt, resume_artifact_json FROM application_details WHERE application_id = ?
      UNION ALL
      SELECT attempt, resume_artifact_json FROM application_resume_archive WHERE application_id = ?
    ) ORDER BY attempt DESC LIMIT 1`).get(applicationId, applicationId);
    return latest
      ? parseRebasedResumeArtifact(String(latest.resume_artifact_json), dataDir)
      : null;
  }
  const current = sql(
    "SELECT resume_artifact_json FROM application_details WHERE application_id = ? AND attempt = ?",
  ).get(applicationId, attempt);
  const stored =
    current ??
    sql(
      "SELECT resume_artifact_json FROM application_resume_archive WHERE application_id = ? AND attempt = ?",
    ).get(applicationId, attempt);
  return stored
    ? parseRebasedResumeArtifact(String(stored.resume_artifact_json), dataDir)
    : null;
}

export function isExecutionSubmitted(rawJson: string | null): boolean {
  if (!rawJson) return false;
  try {
    return (
      ApplyExecutionResultSchema.parse(JSON.parse(rawJson)).state ===
      "submitted"
    );
  } catch {
    return false;
  }
}
