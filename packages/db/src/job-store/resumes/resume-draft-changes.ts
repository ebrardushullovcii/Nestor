import { type JobStage } from "@nestor/contracts";
import { rebaseResumePdfPath } from "../documents/document-paths";
import {
  compactStoredPreviousJson,
  compactStoredResumeDraftJson,
} from "../documents/resume-source-refs";

import type { ResumeContext } from "./resume-context";
import type { ResumeRow, ResumeStore } from "./resume-store-types";
import { ResumeChangedError } from "./resume-change-errors";
export function resumeDraftChanges(
  context: Pick<
    ResumeContext,
    | "store"
    | "sql"
    | "dataDir"
    | "toStored"
    | "stageStamp"
    | "stageOf"
    | "moveMarker"
    | "changed"
    | "require"
    | "unapprove"
    | "recordChange"
  >,
): Pick<ResumeStore, "saveDraft" | "undoChange"> {
  const {
    store,
    sql,
    dataDir,
    toStored,
    stageStamp,
    stageOf,
    moveMarker,
    changed,
    require,
    unapprove,
    recordChange,
  } = context;
  return {
    saveDraft(jobId, draft, expectedUpdatedAt) {
      return store.transaction(() => {
        const row = require(jobId);
        if (row.state !== "ready")
          throw new ResumeChangedError(
            "This resume changed since editing started: it is being written. Your edits were kept in the editor.",
          );
        if (new Date(row.updated_at).toISOString() !== expectedUpdatedAt) {
          throw new ResumeChangedError(
            "This resume changed since you opened it. Showing the newer one.",
          );
        }
        const now = Math.max(Date.now(), row.updated_at + 1);
        const beforeStage = stageStamp(jobId)!;
        const stages = unapprove(jobId, now);
        sql(
          `UPDATE resumes SET draft_json = ?, updated_at = ?, approved_at = NULL, pdf_path = NULL, previous_json = NULL
           WHERE job_id = ?`,
        ).run(compactStoredResumeDraftJson(sql, draft), now, jobId);
        changed(jobId, stages);
        return recordChange(row, beforeStage);
      });
    },

    undoChange(jobId, changeId) {
      return store.transaction(() => {
        const row = require(jobId);
        const change = sql(
          "SELECT * FROM resume_changes WHERE id = ? AND job_id = ?",
        ).get(changeId, jobId) as
          | {
              before_json: string;
              before_stage: JobStage;
              before_stage_at: number | null;
              after_stage: JobStage;
              after_stage_at: number | null;
              after_move_id: number | null;
              expected_updated_at: number;
              undone_at: number | null;
            }
          | undefined;
        if (!change) throw new Error("That resume change no longer exists.");
        if (change.undone_at !== null) return toStored(row);
        if (
          row.updated_at !== change.expected_updated_at ||
          stageOf(jobId) !== change.after_stage ||
          stageStamp(jobId)?.stage_at !== change.after_stage_at ||
          moveMarker(jobId) !== change.after_move_id
        )
          throw new ResumeChangedError(
            "This resume changed since that change. Later edits and job moves were kept.",
          );
        const before = JSON.parse(change.before_json) as ResumeRow;
        const restoredPdfPath = before.pdf_path
          ? rebaseResumePdfPath(before.pdf_path, dataDir, {
              sha256: before.pdf_sha256,
            })
          : before.pdf_path;
        const restoredDraftJson = before.draft_json
          ? compactStoredResumeDraftJson(sql, before.draft_json)
          : null;
        const restoredPreviousJson = compactStoredPreviousJson(
          sql,
          before.previous_json,
        );
        const now = Math.max(Date.now(), row.updated_at + 1);
        sql(`UPDATE resumes SET level=?,state=?,error=?,posting_result_json=?,recoverable_read=?,draft_json=?,previous_json=?,
          approved_at=?,pdf_path=?,updated_at=? WHERE job_id=?`).run(
          before.level,
          before.state,
          before.error,
          before.posting_result_json ?? null,
          before.recoverable_read ?? 0,
          restoredDraftJson,
          restoredPreviousJson,
          before.approved_at,
          restoredPdfPath,
          now,
          jobId,
        );
        if (change.before_stage !== change.after_stage)
          sql("UPDATE jobs SET stage=?,stage_at=? WHERE id=?").run(
            change.before_stage,
            now,
            jobId,
          );
        sql("UPDATE resume_changes SET undone_at=? WHERE id=?").run(
          now,
          changeId,
        );
        // Restoring an exact earlier version makes that version's own inverse current again.
        sql(`UPDATE resume_changes SET expected_updated_at=?,after_stage_at=?
          WHERE job_id=? AND expected_updated_at=? AND after_stage=? AND after_stage_at=?
            AND after_move_id=? AND undone_at IS NULL`).run(
          now,
          stageStamp(jobId)!.stage_at,
          jobId,
          before.updated_at,
          change.before_stage,
          change.before_stage_at,
          change.after_move_id,
        );
        changed(jobId, [change.before_stage, change.after_stage]);
        return toStored(require(jobId));
      });
    },
  };
}
