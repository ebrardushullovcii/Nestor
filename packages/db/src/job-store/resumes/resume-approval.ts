import { type JobStage } from "@nestor/contracts";
import { rebaseResumePdfPath } from "../documents/document-paths";

import type { ResumeContext } from "./resume-context";
import type { ResumeStore } from "./resume-store-types";
import { iso } from "./resume-row";
import { ResumeChangedError } from "./resume-change-errors";
export function resumeApproval(
  context: Pick<
    ResumeContext,
    | "store"
    | "sql"
    | "dataDir"
    | "toStored"
    | "stageStamp"
    | "stageOf"
    | "changed"
    | "require"
    | "recordChange"
  >,
): Pick<ResumeStore, "approve"> {
  const {
    store,
    sql,
    dataDir,
    toStored,
    stageStamp,
    stageOf,
    changed,
    require,
    recordChange,
  } = context;
  return {
    approve(jobId, pdfPath, sha256, expectedUpdatedAt) {
      return store.transaction(() => {
        const row = require(jobId);
        if (
          expectedUpdatedAt !== undefined &&
          iso(row.updated_at) !== expectedUpdatedAt
        )
          throw new ResumeChangedError(
            "This resume changed since approval started. The newer draft was kept; read it before approving.",
          );
        if (row.state !== "ready") {
          throw new Error("This resume is still being written.");
        }
        if (row.approved_at !== null) return { ...toStored(row), undoId: null };
        const beforeStage = stageStamp(jobId)!;
        const now = Math.max(Date.now(), row.updated_at + 1);
        const resolvedPdfPath = pdfPath
          ? rebaseResumePdfPath(pdfPath, dataDir, { sha256 })
          : pdfPath;
        sql(
          `UPDATE resumes SET approved_at = ?, pdf_path = ?, previous_json = NULL, updated_at = ?
           WHERE job_id = ?`,
        ).run(now, resolvedPdfPath, now, jobId);
        if (resolvedPdfPath && sha256)
          sql(
            "INSERT OR REPLACE INTO resume_pdf_assets(job_id,path,approved_at,sha256) VALUES(?,?,?,?)",
          ).run(jobId, resolvedPdfPath, now, sha256);
        const stages: JobStage[] = ["shortlisted"];
        if (stageOf(jobId) === "shortlisted") {
          sql(
            "UPDATE jobs SET stage = 'resume', stage_at = ?, fit_stale = 0 WHERE id = ?",
          ).run(now, jobId);
          stages.push("resume");
        }
        changed(jobId, stages);
        return recordChange(row, beforeStage);
      });
    },
  };
}
