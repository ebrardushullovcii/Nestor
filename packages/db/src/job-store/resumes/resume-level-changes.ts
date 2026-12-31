import { randomUUID } from "node:crypto";
import { type JobStage } from "@nestor/contracts";
import { rebaseResumePdfPath } from "../documents/document-paths";
import { compactDraftObjectForStorage } from "../documents/resume-source-refs";

import type { ResumeContext } from "./resume-context";
import type { PreviousResume, ResumeStore } from "./resume-store-types";
import { VERIFIED_LISTING_JSON, hasVerifiedListingMarker } from "./resume-row";
import { ResumeChangedError } from "./resume-change-errors";
export function resumeLevelChanges(
  context: Pick<
    ResumeContext,
    | "store"
    | "sql"
    | "dataDir"
    | "toStored"
    | "activeLeases"
    | "nextStamp"
    | "read"
    | "stageStamp"
    | "stageOf"
    | "moveMarker"
    | "changed"
    | "require"
    | "unapprove"
  >,
): Pick<ResumeStore, "setLevel" | "undoLevel"> {
  const {
    store,
    sql,
    dataDir,
    toStored,
    activeLeases,
    nextStamp,
    read,
    stageStamp,
    stageOf,
    moveMarker,
    changed,
    require,
    unapprove,
  } = context;
  return {
    setLevel(jobId, level) {
      return store.transaction(() => {
        const row = read(jobId);
        const now = nextStamp(row?.updated_at);
        const stages = unapprove(jobId, now);
        const afterStage = stageStamp(jobId)!.stage;
        const afterStageAt = stageStamp(jobId)!.stage_at;
        const afterMoveId = moveMarker(jobId);
        // Only a completed `ready` resume can become a new restore point. If the
        // current row is queued, writing, or failed, keep any earlier ready
        // snapshot intact (with a fresh changeId so older undo tokens stay bound
        // to their exact change) and never fabricate a ready snapshot from an
        // unwritten/failed row.
        let previous: PreviousResume | null = null;
        if (row?.state === "ready") {
          previous = {
            changeId: randomUUID(),
            level: row.level,
            draft: row.draft_json
              ? compactDraftObjectForStorage(sql, JSON.parse(row.draft_json))
                  .value
              : null,
            approvedAt: row.approved_at,
            pdfPath: row.pdf_path,
            pdfSha256: row.pdf_sha256,
            afterStage,
            afterStageAt,
            afterMoveId,
          };
        } else if (row?.previous_json) {
          const existing = JSON.parse(row.previous_json) as PreviousResume;
          previous = {
            ...existing,
            changeId: randomUUID(),
            afterStage,
            afterStageAt,
            afterMoveId,
          };
        }
        const keepVerified =
          level !== "original" &&
          row !== undefined &&
          row.state !== "ready" &&
          hasVerifiedListingMarker(row.posting_result_json);
        sql(
          `INSERT INTO resumes (job_id, level, state, updated_at, posting_result_json, previous_json, recoverable_read)
           VALUES (?, ?, 'queued', ?, ?, ?, 0)
           ON CONFLICT (job_id) DO UPDATE SET level = excluded.level, state = 'queued',
             error = NULL, posting_result_json = excluded.posting_result_json, recoverable_read = 0, updated_at = excluded.updated_at, previous_json = excluded.previous_json,
             approved_at = NULL, pdf_path = NULL`,
        ).run(
          jobId,
          level,
          now,
          keepVerified ? VERIFIED_LISTING_JSON : null,
          previous ? JSON.stringify(previous) : null,
        );
        // A person's rewrite takes this draft out of unattended Daily work.
        sql("DELETE FROM daily_run_shortlist WHERE job_id = ?").run(jobId);
        sql(
          "UPDATE applications SET daily_run_owned = 0 WHERE job_id = ? AND daily_run_owned = 1",
        ).run(jobId);
        activeLeases.delete(jobId);
        changed(jobId, stages);
        return toStored(require(jobId));
      });
    },

    undoLevel(jobId, changeId) {
      return store.transaction(() => {
        const row = require(jobId);
        if (
          changeId &&
          (!row.previous_json ||
            (JSON.parse(row.previous_json) as PreviousResume).changeId !==
              changeId)
        )
          throw new ResumeChangedError(
            "This resume changed since that level change. Later edits were kept.",
          );
        if (!row.previous_json) return toStored(row);
        const previous = JSON.parse(row.previous_json) as PreviousResume;
        if (
          stageOf(jobId) !== previous.afterStage ||
          stageStamp(jobId)?.stage_at !== previous.afterStageAt ||
          moveMarker(jobId) !== previous.afterMoveId
        )
          throw new ResumeChangedError(
            "This resume changed since that level change. Later job moves were kept.",
          );
        const now = nextStamp(row.updated_at);
        const previousSha =
          previous.pdfSha256 ??
          (previous.pdfPath && previous.approvedAt !== null
            ? ((
                sql(
                  `SELECT sha256 FROM resume_pdf_assets
                   WHERE job_id = ? AND path = ? AND approved_at = ?
                   LIMIT 1`,
                ).get(jobId, previous.pdfPath, previous.approvedAt) as
                  | { sha256: string }
                  | undefined
              )?.sha256 ?? null)
            : null);
        const restoredPdfPath = previous.pdfPath
          ? rebaseResumePdfPath(previous.pdfPath, dataDir, {
              sha256: previousSha,
            })
          : previous.pdfPath;
        const restoredDraftJson = previous.draft
          ? JSON.stringify(
              compactDraftObjectForStorage(sql, previous.draft).value,
            )
          : null;
        sql(
          `UPDATE resumes SET level = ?, state = 'ready', error = NULL, posting_result_json = NULL, recoverable_read = 0, draft_json = ?,
             updated_at = ?, previous_json = NULL, approved_at = ?, pdf_path = ?
           WHERE job_id = ?`,
        ).run(
          previous.level,
          restoredDraftJson,
          now,
          previous.approvedAt,
          restoredPdfPath,
          jobId,
        );
        activeLeases.delete(jobId);
        const stages: JobStage[] = ["shortlisted"];
        if (previous.approvedAt !== null && stageOf(jobId) === "shortlisted") {
          sql(
            "UPDATE jobs SET stage = 'resume', stage_at = ?, fit_stale = 0 WHERE id = ?",
          ).run(now, jobId);
          stages.push("resume");
        }
        changed(jobId, stages);
        return toStored(require(jobId));
      });
    },
  };
}
