import { type ShortlistStatus } from "@nestor/contracts";
import { toFilterSql } from "../jobs/list/job-list-filter";
import {
  CAN_QUEUE_BULK_APPLICATION,
  HAS_APPLY_READY_RESUME,
  HAS_WRITTEN_READY_RESUME,
  shortlistStatusOf,
} from "../status/shortlist-status";
import {
  APPLICATION_STATUS_VIEW,
  applicationStatusFrom,
} from "../status/status";
import type { ResumeContext } from "./resume-context";
import type { ResumeStore } from "./resume-store-types";
export function applyReadyResumes(
  context: Pick<ResumeContext, "sql">,
): Pick<
  ResumeStore,
  | "countReady"
  | "countReadyAggressive"
  | "listBulkApplyReadyCompanies"
  | "applyReadyIds"
  | "bulkApplyReadyIds"
  | "shortlistApplications"
> {
  const { sql } = context;
  return {
    countReady(filter, bulk = false) {
      const { where, params } = toFilterSql(filter);
      const readiness = bulk
        ? HAS_APPLY_READY_RESUME
        : HAS_WRITTEN_READY_RESUME;
      const eligible = bulk ? `AND ${CAN_QUEUE_BULK_APPLICATION}` : "";
      return (
        sql(
          `SELECT count(*) AS n FROM jobs j WHERE ${where} AND ${readiness} ${eligible}`,
        ).get(...params) as { n: number }
      ).n;
    },

    countReadyAggressive(filter) {
      const { where, params } = toFilterSql(filter);
      return (
        sql(
          `SELECT count(*) AS n FROM jobs j
           WHERE ${where}
             AND j.stage IN ('shortlisted', 'resume')
             AND EXISTS (
               SELECT 1 FROM resumes r
               WHERE r.job_id = j.id
                 AND r.state = 'ready'
                 AND r.level = 'aggressive'
             )`,
        ).get(...params) as { n: number }
      ).n;
    },

    listBulkApplyReadyCompanies(filter) {
      const { where, params } = toFilterSql(filter);
      return sql(
        `SELECT j.id, j.company FROM jobs j
         WHERE ${where} AND ${HAS_APPLY_READY_RESUME} AND ${CAN_QUEUE_BULK_APPLICATION}
         ORDER BY j.id`,
      ).all(...params) as Array<{ id: number; company: string }>;
    },

    applyReadyIds(ids) {
      const rows = sql(
        `SELECT j.id FROM jobs j WHERE j.id IN (SELECT value FROM json_each(?))
          AND ${HAS_APPLY_READY_RESUME}`,
      ).all(JSON.stringify(ids)) as { id: number }[];
      return new Set(rows.map((row) => row.id));
    },

    bulkApplyReadyIds(ids) {
      const rows = sql(
        `SELECT j.id FROM jobs j WHERE j.id IN (SELECT value FROM json_each(?))
          AND ${HAS_APPLY_READY_RESUME} AND ${CAN_QUEUE_BULK_APPLICATION}`,
      ).all(JSON.stringify(ids)) as { id: number }[];
      return new Set(rows.map((row) => row.id));
    },

    shortlistApplications(ids) {
      // Each application's reason is set down once, then its place in the
      // list is read from it: the same status the list's filter files it
      // under, without asking the rule a second time.
      const rows = sql(
        `WITH page AS MATERIALIZED (
           SELECT a.id AS id, s.reason AS reason
           FROM applications a JOIN ${APPLICATION_STATUS_VIEW} s ON s.job_id = a.job_id
           WHERE a.job_id IN (SELECT value FROM json_each(?))
             AND (s.archived = 0 OR a.posting_closed = 1)
         )
         SELECT a.job_id, a.id, page.reason, a.error, a.updated_at,
           (j.stage_at > a.updated_at OR COALESCE(r.approved_at, 0) > a.updated_at) AS superseded,
           ${shortlistStatusOf("page.reason")} AS shortlist_status
         FROM page JOIN applications a ON a.id = page.id
         JOIN jobs j ON j.id = a.job_id
         LEFT JOIN resumes r ON r.job_id = a.job_id
         LEFT JOIN tracker t ON t.job_id = a.job_id`,
      ).all(JSON.stringify(ids)) as {
        job_id: number;
        id: number;
        reason: string;
        error: string | null;
        updated_at: number;
        superseded: number;
        shortlist_status: ShortlistStatus;
      }[];
      return new Map(
        rows.flatMap((row) => {
          const { lane, reason } = applicationStatusFrom(row.reason, false);
          if (lane === "sent") return [];
          // Ended, and Apply can take the job up again from Shortlisted. A
          // closed posting, a failure and an application left waiting with
          // nothing open keep leading the row: each has its own way on.
          const ended =
            lane === "not_sent" &&
            reason !== "closed" &&
            reason !== "failed" &&
            reason !== "checked_not_sent" &&
            reason !== "nothing_open";
          return [
            [
              row.job_id,
              ended
                ? {
                    application: null,
                    endedApplication: {
                      id: row.id,
                      reason,
                      ...(row.superseded ? { superseded: true as const } : {}),
                      ...(row.shortlist_status === "stopped" ||
                      row.shortlist_status === "not_sent"
                        ? { shown: true as const }
                        : {}),
                    },
                  }
                : {
                    application: {
                      id: row.id,
                      lane,
                      reason,
                      ...(lane === "not_sent"
                        ? {
                            detail: row.error,
                            triedAt: new Date(row.updated_at).toISOString(),
                          }
                        : {}),
                    },
                    endedApplication: null,
                  },
            ] as const,
          ];
        }),
      );
    },
  };
}
