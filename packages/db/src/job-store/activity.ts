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

import { createActivityControlStore } from "./activity-control";
import type { JobStore } from "./job-store";
import { toIso } from "./job-list";
import { STILL_FROM_MOVE } from "./job-moves";
import { resumeStatusDetail } from "./resumes";
import {
  APPLICATION_AWAITS_AI,
  APPLICATION_AWAITS_APPROVAL,
} from "./shortlist-status";
import { RECEIPT_CHECK_AT, RECEIPT_CHECK_PENDING } from "./application-schema";
import { modelWaitFor } from "./application-model-waits";

/** Finished work stays in Activity this long. */
const FINISHED_FOR_MS = 86_400_000;
const LIMIT = 10;
const stores = new WeakMap<JobStore, ActivityStore>();

// A pending check survives shutdown. Only the live operation can tell us
// whether a worker is checking it now, including during an access retry.
const CHECK_RUNNING = `(${RECEIPT_CHECK_PENDING} AND a.id IN (SELECT value FROM json_each(?1)))`;
// Refusals keep a failed attempt in the store until access recovers. They
// still belong to the queue, even beyond the last day of finished work.
const APPLY_WAITING = `((a.state = 'queued' AND NOT (${APPLICATION_AWAITS_APPROVAL}))
  OR ${RECEIPT_CHECK_PENDING} OR ${APPLICATION_AWAITS_AI})`;
const RESUME_WAITING = `(j.stage = 'shortlisted' AND (r.state = 'queued' OR (r.state = 'failed' AND r.recoverable_read = 0
  AND CASE WHEN json_valid(r.posting_result_json)
    THEN json_extract(r.posting_result_json, '$.failure.kind') IS 'ai_access' ELSE 0 END)))`;

export function createActivityStore(store: JobStore): ActivityStore {
  let activity = stores.get(store);
  if (!activity) {
    activity = openActivityStore(store);
    stores.set(store, activity);
  }
  return activity;
}

/**
 * Activity's rows: searches, resume writing and Apply work that are running
 * or finished within the last day, each from an indexed state and time.
 * Applications waiting on the person are left to Needs you.
 */
function openActivityStore(store: JobStore) {
  const { sql } = store;
  const control = createActivityControlStore(store);
  const checks = new Map<number, Promise<unknown>>();
  const listeners = new Set<() => void>();
  function changed() {
    for (const listener of listeners) listener();
  }
  return {
    onChange(listener: () => void) {
      const notify = () => {
        try {
          listener();
        } catch {
          // Reporting cannot interrupt a check or a pause.
        }
      };
      listeners.add(notify);
      const unsubscribe = control.onChange(notify);
      return () => {
        unsubscribe();
        listeners.delete(notify);
      };
    },
    trackReceiptCheck(id: number, operation: Promise<unknown>) {
      checks.set(id, operation);
      const settled = () => {
        if (checks.get(id) !== operation) return;
        checks.delete(id);
        changed();
      };
      void operation.then(settled, settled);
      changed();
    },
    feed(
      now = Date.now(),
      live?: {
        aiAccessPaused: boolean;
        pausedSearchId(): string | undefined;
      },
    ): ActivityFeed {
      const since = now - FINISHED_FOR_MS;
      const searches = (
        sql(
          `SELECT s.id, s.state, s.started_at, s.finished_at, s.sources_done, s.sources_total, s.added, s.error,
                  (SELECT COUNT(*) FROM search_sources ss WHERE ss.search_id = s.id AND ss.state = 'failed') AS sources_failed
           FROM searches s WHERE s.state = 'running' OR s.finished_at >= ?
           ORDER BY s.state = 'running' DESC, s.started_at DESC LIMIT 3`,
        ).all(since) as {
          id: string;
          state: ActivitySearch["state"];
          started_at: number;
          finished_at: number | null;
          sources_done: number;
          sources_total: number;
          sources_failed: number;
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
          ...(row.sources_failed > 0
            ? { sourcesFailed: row.sources_failed }
            : {}),
          added: row.added,
          error: row.error,
        }),
      );
      const checkIds = JSON.stringify([...checks.keys()]);
      // Keep every active worker ahead of the bounded queue preview. A large
      // new selection must never push the job already in progress out of view.
      const activity = sql(
        `WITH work AS (
          SELECT 'resume' AS kind, r.state = 'writing' AS active, r.error, 0 AS checking
          FROM resumes r JOIN jobs j ON j.id = r.job_id
          WHERE r.state = 'writing' OR ${RESUME_WAITING}
          UNION ALL
          SELECT 'application', a.state IN ('running', 'submitting'), a.error, ${CHECK_RUNNING}
          FROM applications a JOIN jobs j ON j.id=a.job_id
          WHERE a.state IN ('running', 'submitting') OR ${APPLY_WAITING}
        )
        SELECT COUNT(*) FILTER (WHERE kind = 'resume' AND active) AS writing,
               COUNT(*) FILTER (WHERE kind = 'resume' AND NOT active) AS queued_resumes,
               COUNT(*) FILTER (WHERE kind = 'application' AND (active OR checking)) AS applying,
               COUNT(*) FILTER (WHERE kind = 'application' AND NOT active AND NOT checking) AS queued_applications,
               COUNT(*) FILTER (WHERE checking) AS checking,
               COUNT(*) FILTER (WHERE error = ?2) AS parked
        FROM work`,
      ).get(checkIds, NESTOR_REQUEST_REJECTED_MESSAGE) as {
        writing: number;
        queued_resumes: number;
        applying: number;
        queued_applications: number;
        checking: number;
        parked: number;
      };
      const resumes = (
        sql(
          `SELECT r.job_id, j.stage, j.title, j.company, r.level, r.state, r.approved_at,
                  r.updated_at, r.error, r.recoverable_read, r.posting_result_json
           FROM resumes r JOIN jobs j ON j.id = r.job_id
           WHERE r.state = 'writing' OR ${RESUME_WAITING}
              OR (r.state IN ('ready', 'failed') AND r.updated_at >= ?)
           ORDER BY r.state = 'writing' DESC, ${RESUME_WAITING} DESC, r.updated_at DESC
           LIMIT ?`,
        ).all(since, LIMIT + activity.writing) as {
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
          ...(row.level === "original" ? { original: true } : {}),
        };
      });
      const applications = (
        sql(
          `SELECT a.id, a.attempt, a.job_id, j.title, j.company, CASE WHEN a.posting_closed=1 THEN 'closed' ELSE COALESCE(a.disposition,a.state) END AS state, a.updated_at, a.error,
            ${RECEIPT_CHECK_PENDING} AS receipt_check_pending, ${RECEIPT_CHECK_AT} AS receipt_check_at, ${CHECK_RUNNING} AS checking
           FROM applications a JOIN jobs j ON j.id = a.job_id
           WHERE a.state IN ('running', 'submitting') OR ${APPLY_WAITING}
              OR ((a.state IN ('ready', 'submitted', 'stopped', 'failed', 'uncertain') OR a.disposition='blocked')
                  AND a.updated_at >= ?2)
           ORDER BY (a.state IN ('running', 'submitting') OR ${CHECK_RUNNING}) DESC,
                    receipt_check_pending DESC, (a.state = 'queued' OR ${APPLICATION_AWAITS_AI}) DESC, a.updated_at DESC
           LIMIT ?3`,
        ).all(checkIds, since, LIMIT + activity.applying) as {
          id: number;
          attempt: number;
          job_id: number;
          title: string;
          company: string;
          state: ApplicationWorkState;
          receipt_check_pending: number;
          receipt_check_at: number | null;
          checking: number;
          updated_at: number;
          error: string | null;
        }[]
      ).map(
        (row): ActivityApplication => ({
          id: row.id,
          ...(row.checking ? { receiptCheckRunning: true } : {}),
          ...(row.receipt_check_pending ? { receiptCheckPending: true } : {}),
          ...(row.receipt_check_pending && row.receipt_check_at !== null
            ? { receiptCheckAt: toIso(row.receipt_check_at) }
            : {}),
          ...modelWaitFor(store, {
            id: row.id,
            state: row.state,
            attempt: row.attempt,
            receiptCheckPending: row.receipt_check_pending,
          }),
          jobId: row.job_id,
          title: row.title,
          company: row.company,
          state: row.state,
          at: toIso(row.updated_at),
          error: row.error,
        }),
      );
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
      const liveSearches = searches.filter(
        (search) => search.state === "running",
      );
      // A search suspended for AI access keeps its running record. Its
      // live status is only needed when a search is present.
      const pausedId = liveSearches.length ? live?.pausedSearchId() : undefined;
      let runningSearches = 0;
      let parkedSearch = false;
      for (const search of liveSearches) {
        if (search.error === NESTOR_REQUEST_REJECTED_MESSAGE)
          parkedSearch = true;
        else if (search.id === pausedId) search.aiAccessPaused = true;
        else runningSearches++;
      }
      return {
        searches,
        resumes,
        applications,
        moves,
        running: runningSearches + activity.writing + activity.applying,
        ...(activity.checking ? { offlineHeld: activity.checking } : {}),
        ...(activity.queued_applications > LIMIT
          ? { moreQueuedApplications: activity.queued_applications - LIMIT }
          : {}),
        ...(activity.queued_resumes > LIMIT
          ? { moreQueuedResumes: activity.queued_resumes - LIMIT }
          : {}),
        ...(live?.aiAccessPaused ? { aiAccessPaused: true } : {}),
        ...(control.read().paused ? { applyPaused: true } : {}),
        ...(parkedSearch || activity.parked > 0
          ? { requestRejected: true }
          : {}),
      };
    },
  };
}

export type ActivityStore = ReturnType<typeof openActivityStore>;
