import { type ShortlistStatus } from "@nestor/contracts";
import { fixedPlan } from "../shared/statements";
import { toFilterSql } from "../jobs/list/job-list-filter";
import {
  CAN_APPLY_TO_SELECTION,
  SHORTLIST_STATUS,
  shortlistStatusJoins,
} from "../status/shortlist-status";
import { JOB_HAS_OPEN_OR_CLOSED_APPLICATION } from "../status/status";
import type { ResumeContext } from "./resume-context";
import type { ResumeRow, ResumeStore } from "./resume-store-types";
import { iso, readResumePostingResult, resumeStatusDetail } from "./resume-row";
export function resumeQueueReads(
  context: Pick<ResumeContext, "sql" | "providerWaiting">,
): Pick<
  ResumeStore,
  "listUnwritten" | "statuses" | "statusCounts" | "retryCounts"
> {
  const { sql, providerWaiting } = context;
  return {
    listUnwritten(limit, excludedIds = new Set()) {
      return (
        sql(
          `SELECT j.id FROM jobs j LEFT JOIN resumes r ON r.job_id = j.id
           WHERE j.stage = 'shortlisted' AND (r.job_id IS NULL OR r.state = 'queued')
             AND j.id NOT IN (SELECT value FROM json_each(?))
           ORDER BY j.stage_at, j.id LIMIT ?`,
        ).all(JSON.stringify([...excludedIds]), limit) as { id: number }[]
      ).map((row) => row.id);
    },

    statuses(ids) {
      const rows = sql(
        `SELECT job_id, level, state, approved_at, error, recoverable_read, updated_at, posting_result_json FROM resumes
         WHERE job_id IN (SELECT value FROM json_each(?))`,
      ).all(JSON.stringify(ids)) as ResumeRow[];
      return new Map(
        rows.map((row) => [
          row.job_id,
          {
            level: row.level,
            state: row.state,
            approvedAt: iso(row.approved_at),
            ...resumeStatusDetail(row),
            ...(row.state === "writing" && providerWaiting.has(row.job_id)
              ? { providerWaiting: true }
              : {}),
          },
        ]),
      );
    },

    statusCounts(filter) {
      if (filter.stage !== "shortlisted" && filter.stage !== "resume")
        return {};
      // Counts describe the choices within this search, before picking a status.
      const { where, params } = toFilterSql({
        ...filter,
        shortlistStatus: undefined,
      });
      const groups = sql(
        fixedPlan(`SELECT ${SHORTLIST_STATUS} AS current_status, COUNT(*) AS n,
                SUM(${CAN_APPLY_TO_SELECTION}) AS available
           FROM jobs j ${shortlistStatusJoins("j")}
           WHERE ${where} GROUP BY current_status`),
      ).all(...params) as {
        current_status: ShortlistStatus;
        n: number;
        available: number;
      }[];
      const counts: Partial<Record<ShortlistStatus, number>> = {};
      for (const group of groups) {
        counts[group.current_status] = group.n;
        counts.can_apply = (counts.can_apply ?? 0) + group.available;
      }
      return counts;
    },

    retryCounts(filter) {
      const counts = { failures: 0, postings: 0 };
      if (filter.stage !== "shortlisted") return counts;
      const { where, params } = toFilterSql(filter);
      const rows = sql(
        fixedPlan(`SELECT r.error, r.posting_result_json, r.recoverable_read FROM jobs j JOIN resumes r ON j.id = r.job_id
         WHERE ${where} AND r.state = 'failed'
           AND NOT (r.recoverable_read = 1 AND ${JOB_HAS_OPEN_OR_CLOSED_APPLICATION})`),
      ).all(...params) as Pick<
        ResumeRow,
        "error" | "posting_result_json" | "recoverable_read"
      >[];
      for (const row of rows) {
        if (
          row.recoverable_read === 1 ||
          readResumePostingResult(row.posting_result_json, row.error)
        )
          counts.postings++;
        else counts.failures++;
      }
      return counts;
    },
  };
}
