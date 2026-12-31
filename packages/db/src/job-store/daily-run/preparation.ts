import type {
  ApplyJobSkip,
  DailyPreparationReason,
  DailyRunReport,
} from "@nestor/contracts";

import { DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE } from "../resumes/resumes";
import type { JobStore } from "../shared/store";
import { resumeStatusDetail } from "../resumes/resume-row";

type Entry = DailyRunReport["preparation"]["jobs"][number];
type Outcome = Pick<Entry, "reason" | "detail">;
type Row = Pick<Entry, "jobId" | "title" | "company" | "stage"> &
  Parameters<typeof resumeStatusDetail>[0] & {
    level: string | null;
    approved_at: number | null;
    write_on_shortlist: number;
    default_aggressive: number;
    reason: DailyPreparationReason | null;
    detail: string | null;
  };

function preparationOutcome(row: Row, skip?: ApplyJobSkip): Outcome {
  if (row.reason) return { reason: row.reason, detail: row.detail };
  const status = resumeStatusDetail(row);
  const posting = skip?.postingResult ?? status.postingResult;
  if (posting) return { reason: posting.category, detail: posting.reason };
  if (status.recoverableRead)
    return { reason: "posting_unverified", detail: status.error };
  if (skip) return { reason: skip.reason, detail: skip.detail };
  if (row.stage !== "shortlisted") return { reason: "job_moved", detail: null };
  if (row.state === "failed")
    return { reason: "resume_failed", detail: status.error };
  if (
    row.state === "ready" &&
    row.level === "aggressive" &&
    row.approved_at === null
  )
    return {
      reason: "resume_approval_required",
      detail:
        "Review the proposed assumptions and approve this Aggressive resume before applying.",
    };
  if (
    row.write_on_shortlist === 0 &&
    (row.state === null || row.state === "queued") &&
    (row.level === "aggressive" ||
      (row.level === null && row.default_aggressive === 1))
  )
    return {
      reason: "resume_approval_required",
      detail:
        "Write, review, and approve this Aggressive resume before applying.",
    };
  if (row.state === "queued" || row.state === "writing")
    return { reason: "resume_waiting", detail: status.error };
  return { reason: "not_queued", detail: null };
}

// The ownership table is temporary. Once a job moves or a later run takes
// over, only the recorded outcome can explain what happened in this run.
export function createDailyPreparation(store: JobStore) {
  const { sql } = store;
  function readRows(cycleId: string, pendingOnly: boolean) {
    return sql(
      `WITH picked AS (
        SELECT job_id, reason, detail FROM daily_run_preparations
        WHERE cycle_id = ? AND (? = 0 OR reason IS NULL)
        UNION ALL
        SELECT d.job_id, NULL, NULL FROM daily_run_shortlist d
        WHERE ? = 0 AND d.cycle_id = ? AND NOT EXISTS (
          SELECT 1 FROM daily_run_preparations p
          WHERE p.job_id = d.job_id AND p.cycle_id = d.cycle_id
        )
      )
      SELECT p.job_id AS jobId, p.reason, p.detail, j.title, j.company, j.stage,
             r.level, r.approved_at, r.state, r.error, r.updated_at, r.recoverable_read, r.posting_result_json,
             COALESCE((SELECT write_resumes_on_shortlist FROM profile_settings WHERE id = 1), 1) AS write_on_shortlist,
             CASE WHEN ${DEFAULT_RESUME_LEVEL_IS_AGGRESSIVE} THEN 1 ELSE 0 END AS default_aggressive
      FROM picked p JOIN jobs j ON j.id = p.job_id
      LEFT JOIN resumes r ON r.job_id = j.id AND p.reason IS NULL
      ORDER BY p.job_id`,
    ).all(cycleId, Number(pendingOnly), Number(pendingOnly), cycleId) as Row[];
  }

  function record(cycleId: string, skipped?: readonly ApplyJobSkip[]) {
    const byId = skipped && new Map(skipped.map((s) => [s.jobId, s]));
    const update = sql(
      `UPDATE daily_run_preparations SET reason = ?, detail = ?
       WHERE cycle_id = ? AND job_id = ? AND reason IS NULL`,
    );
    for (const row of readRows(cycleId, true)) {
      const skip = byId?.get(row.jobId);
      if (byId && !skip) continue;
      const { reason, detail } = preparationOutcome(row, skip);
      update.run(reason, detail, cycleId, row.jobId);
    }
  }

  function report(
    cycleId: string,
    expected: number,
    offset: number,
    limit: number,
  ): DailyRunReport["preparation"] {
    const rows = readRows(cycleId, false);
    const counts: DailyRunReport["preparation"]["counts"] = {};
    const jobs: Entry[] = [];
    for (const [index, row] of rows.entries()) {
      const { reason, detail } = preparationOutcome(row);
      counts[reason] = (counts[reason] ?? 0) + 1;
      if (index >= offset && index < offset + limit) {
        const { jobId, title, company, stage } = row;
        jobs.push({
          jobId,
          title,
          company,
          stage,
          reason,
          detail,
          source: row.reason ? "run" : "current",
        });
      }
    }
    return {
      total: rows.length,
      missing: Math.max(0, expected - rows.length),
      counts,
      jobs,
    };
  }

  return { record, report };
}
