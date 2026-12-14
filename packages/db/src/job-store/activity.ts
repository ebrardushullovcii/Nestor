import type {
  ActivityApplication,
  ActivityFeed,
  ActivityMove,
  ActivityResume,
  ActivitySearch,
  ApplicationWorkState,
  JobStage,
  ResumeLevel,
  ResumeState,
  TriageStage,
} from "@nestor/contracts";
import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";

import type { JobStore } from "./job-store";
import { toIso } from "./job-list";
import { STILL_FROM_MOVE } from "./job-moves";
import { resumeStatusDetail } from "./resumes";
import { APPLICATION_AWAITS_APPROVAL } from "./shortlist-status";
import { RECEIPT_CHECK_PENDING } from "./application-schema";

/** Finished work stays in Activity this long. */
const FINISHED_FOR_MS = 86_400_000;
const LIMIT = 10;

/**
 * Activity's rows: searches, resume writing and Apply work that are running
 * or finished within the last day, each from an indexed state and time.
 * Applications waiting on the person are left to Needs you.
 */
export function createActivityStore(store: JobStore) {
  const { sql } = store;
  return {
    feed(now = Date.now()): ActivityFeed {
      const since = now - FINISHED_FOR_MS;
      const searches = (
        sql(
          `SELECT id, state, started_at, finished_at, sources_done, sources_total, added, error
           FROM searches WHERE state = 'running' OR finished_at >= ?
           ORDER BY started_at DESC LIMIT 3`,
        ).all(since) as {
          id: string;
          state: ActivitySearch["state"];
          started_at: number;
          finished_at: number | null;
          sources_done: number;
          sources_total: number;
          added: number;
          error: string | null;
        }[]
      ).map(
        (row): ActivitySearch => ({
          id: row.id,
          state: row.state,
          startedAt: toIso(row.started_at),
          finishedAt: row.finished_at === null ? null : toIso(row.finished_at),
          sourcesDone: row.sources_done,
          sourcesTotal: row.sources_total,
          added: row.added,
          error: row.error,
        }),
      );
      const resumes = (
        sql(
          `SELECT r.job_id, j.stage, j.title, j.company, r.level, r.state, r.approved_at,
                  r.updated_at, r.error, r.recoverable_read, r.posting_result_json
           FROM resumes r JOIN jobs j ON j.id = r.job_id
           WHERE r.state IN ('queued', 'writing')
              OR (r.state IN ('ready', 'failed') AND r.updated_at >= ?)
           ORDER BY r.state IN ('queued', 'writing') DESC, r.updated_at DESC
           LIMIT ${LIMIT}`,
        ).all(since) as {
          job_id: number;
          stage: JobStage;
          title: string;
          company: string;
          level: ResumeLevel;
          state: ResumeState;
          approved_at: number | null;
          updated_at: number;
          error: string | null;
          recoverable_read: number;
          posting_result_json: string | null;
        }[]
      ).map((row): ActivityResume => {
        const detail = resumeStatusDetail(row);
        const needsApproval =
          row.state === "ready" &&
          row.level === "aggressive" &&
          row.approved_at === null;
        return {
          jobId: row.job_id,
          stage: row.stage,
          title: row.title,
          company: row.company,
          state: row.state,
          at: toIso(row.updated_at),
          error: detail.error,
          ...(detail.recoverableRead ? { recoverableRead: true } : {}),
          ...(detail.postingResult
            ? { postingResult: detail.postingResult }
            : {}),
          ...(detail.failure ? { failure: detail.failure } : {}),
          ...(needsApproval ? { needsApproval: true } : {}),
        };
      });
      const applications = (
        sql(
          `SELECT a.id, a.job_id, j.title, j.company, CASE WHEN a.posting_closed=1 THEN 'closed' ELSE COALESCE(a.disposition,a.state) END AS state, a.updated_at, a.error,
            ${RECEIPT_CHECK_PENDING} AS receipt_check_pending
           FROM applications a JOIN jobs j ON j.id = a.job_id
           WHERE (a.state IN ('queued', 'running', 'submitting') AND NOT (${APPLICATION_AWAITS_APPROVAL}))
              OR ${RECEIPT_CHECK_PENDING}
              OR ((a.state IN ('ready', 'submitted', 'stopped', 'failed', 'uncertain') OR a.disposition='blocked')
                  AND a.updated_at >= ?)
           ORDER BY (a.state IN ('queued', 'running', 'submitting') OR ${RECEIPT_CHECK_PENDING}) DESC, a.updated_at DESC
           LIMIT ${LIMIT}`,
        ).all(since) as {
          id: number;
          job_id: number;
          title: string;
          company: string;
          state: ApplicationWorkState;
          receipt_check_pending: number;
          updated_at: number;
          error: string | null;
        }[]
      ).map(
        (row): ActivityApplication => ({
          id: row.id,
          ...(row.receipt_check_pending ? { receiptCheckPending: true } : {}),
          jobId: row.job_id,
          title: row.title,
          company: row.company,
          state: row.state,
          at: toIso(row.updated_at),
          error: row.error,
        }),
      );
      const activity = sql(
        `WITH work AS (
          SELECT error FROM searches WHERE state = 'running'
          UNION ALL
          SELECT error FROM resumes WHERE state IN ('queued', 'writing')
          UNION ALL
          SELECT a.error FROM applications a JOIN jobs j ON j.id=a.job_id
          WHERE (a.state IN ('queued', 'running', 'submitting') AND NOT (${APPLICATION_AWAITS_APPROVAL}))
            OR ${RECEIPT_CHECK_PENDING}
        )
        SELECT COUNT(*) - COUNT(CASE WHEN error = ?1 THEN 1 END) AS running,
               COUNT(CASE WHEN error = ?1 THEN 1 END) AS parked
        FROM work`,
      ).get(NESTOR_REQUEST_REJECTED_MESSAGE) as {
        running: number;
        parked: number;
      };
      const moves = (
        sql(
          `SELECT m.id, m.at, m.to_stage,
             (SELECT group_concat(DISTINCT i.from_stage) FROM job_move_items i
              WHERE i.move_id = m.id) AS from_stages,
             (SELECT COUNT(*) FROM job_move_items i WHERE i.move_id = m.id) AS count,
             (SELECT COUNT(*) FROM job_move_items i JOIN jobs j ON j.id = i.job_id
              WHERE i.move_id = m.id AND ${STILL_FROM_MOVE}) AS still_there,
             j.title, j.company
           FROM job_moves m
           JOIN jobs j ON j.id = (SELECT MIN(job_id) FROM job_move_items i
                                  WHERE i.move_id = m.id)
           WHERE m.at >= ?
           ORDER BY m.id DESC LIMIT ${LIMIT}`,
        ).all(since) as {
          id: number;
          at: number;
          to_stage: TriageStage;
          from_stages: string;
          count: number;
          still_there: number;
          title: string;
          company: string;
        }[]
      ).map(
        (row): ActivityMove => ({
          id: row.id,
          at: toIso(row.at),
          to: row.to_stage,
          from: row.from_stages.split(",") as JobStage[],
          count: row.count,
          title: row.title,
          company: row.company,
          stillThere: row.still_there,
        }),
      );
      return {
        searches,
        resumes,
        applications,
        moves,
        running: activity.running,
        ...(activity.parked > 0 ? { requestRejected: true } : {}),
      };
    },
  };
}

export type ActivityStore = ReturnType<typeof createActivityStore>;
