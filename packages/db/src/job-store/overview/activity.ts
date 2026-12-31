import type {
  ActivityApplication,
  ActivityFeed,
  ActivityMove,
  ActivityResume,
  ActivitySearch,
  ApplicationReason,
  JobStage,
  ResumeLevel,
  ResumeState,
  TriageStage,
} from "@nestor/contracts";
import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";

import { createActivityControlStore } from "../shared/activity-control";

import { STILL_FROM_MOVE } from "../jobs/job-moves";

import { modelWaitFor } from "../status/application-model-waits";
import { fixedPlan } from "../shared/statements";
import {
  APPLICATION_MAY_BE_WORKING,
  APPLICATION_STATUS_VIEW,
  APPLY_WORK_REASONS,
  UNSENT_UNARCHIVED_STATUS,
  applicationStatusFrom,
  reasonsOfLanes,
} from "../status/status";
import type { JobStore } from "../shared/store";
import { toIso } from "../shared/to-iso";
import { RECEIPT_CHECK_AT } from "../status/application-row-sql";
import { resumeStatusDetail } from "../resumes/resume-row";

/** Finished work stays in Activity this long. */
const FINISHED_FOR_MS = 86_400_000;
const LIMIT = 10;
const stores = new WeakMap<JobStore, ActivityStore>();

// A pending check survives shutdown. Only the live operation can tell us
// whether a worker is checking it now, including during an access retry.
const CHECK_RUNNING = `(c.reason = 'checking_send' AND c.id IN (SELECT value FROM json_each(?1)))`;
// Every application Apply may be working on, each with its status read
// once: the rows are set down first, so counting, filtering and sorting by
// the reason below never work the rule out again.
const APPLY_CANDIDATES = `SELECT a.id, s.reason
  FROM applications a JOIN ${APPLICATION_STATUS_VIEW} s ON s.application_id = a.id
  WHERE ${APPLICATION_MAY_BE_WORKING} AND ${UNSENT_UNARCHIVED_STATUS}`;
// Apply's work: what it fills in or sends now, what waits for its turn, a
// send it is settling and an attempt waiting for AI access or a restart,
// even beyond the last day of finished work. An application held by Needs
// you, a resume approval, a failed resume or a resume still being written
// is not Apply's work, so it is never counted or listed as such.
const APPLY_WORK = `c.reason IN (${APPLY_WORK_REASONS})`;
// A worker has it right now.
const APPLY_ACTIVE = `c.reason IN ('filling', 'sending')`;
// What finished or came to rest: sent, ready to send, a send to check, or
// ended without sending, and a page handed to the person's own browser.
const APPLY_SETTLED = `(c.reason IN (${reasonsOfLanes(["sent", "ready", "unconfirmed", "not_sent"])}) OR c.reason = 'own_browser')`;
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
        fixedPlan(`WITH candidates AS MATERIALIZED (${APPLY_CANDIDATES}),
        work AS (
          SELECT 'resume' AS kind, r.state = 'writing' AS active, r.error, 0 AS checking
          FROM resumes r JOIN jobs j ON j.id = r.job_id
          WHERE r.state = 'writing' OR ${RESUME_WAITING}
          UNION ALL
          SELECT 'application', ${APPLY_ACTIVE},
            CASE WHEN c.reason = 'waiting_for_restart' THEN ?2 END, ${CHECK_RUNNING}
          FROM candidates c
          WHERE ${APPLY_WORK}
        )
        SELECT COUNT(*) FILTER (WHERE kind = 'resume' AND active) AS writing,
               COUNT(*) FILTER (WHERE kind = 'resume' AND NOT active) AS queued_resumes,
               COUNT(*) FILTER (WHERE kind = 'application' AND (active OR checking)) AS applying,
               COUNT(*) FILTER (WHERE kind = 'application' AND NOT active AND NOT checking) AS queued_applications,
               COUNT(*) FILTER (WHERE checking) AS checking,
               COUNT(*) FILTER (WHERE error = ?2) AS parked
        FROM work`),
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
      // Apply's work first, whenever it began; then what finished or came to
      // rest within the last day. Applications waiting on the person are
      // left to Needs you, apart from a page handed to their own browser.
      const applications = (
        sql(
          // Each arm on its own index: Apply's possible work from the
          // application states it can be in, then the day's updates.
          fixedPlan(`WITH candidates AS MATERIALIZED (
             ${APPLY_CANDIDATES}
             UNION
             SELECT recent.id, s.reason
             FROM applications recent JOIN ${APPLICATION_STATUS_VIEW} s ON s.application_id = recent.id
             WHERE recent.updated_at >= ?2 AND s.archived = 0
           )
           SELECT a.id, a.attempt, a.job_id, j.title, j.company, c.reason, a.updated_at, a.error,
             ${RECEIPT_CHECK_AT} AS receipt_check_at, ${CHECK_RUNNING} AS checking
           FROM candidates c JOIN applications a ON a.id = c.id
           JOIN jobs j ON j.id = a.job_id
           WHERE ${APPLY_WORK} OR (a.updated_at >= ?2 AND ${APPLY_SETTLED})
           ORDER BY (${APPLY_ACTIVE} OR ${CHECK_RUNNING}) DESC,
                    (c.reason = 'checking_send') DESC, (${APPLY_WORK}) DESC, a.updated_at DESC
           LIMIT ?3`),
        ).all(checkIds, since, LIMIT + activity.applying) as {
          id: number;
          attempt: number;
          job_id: number;
          title: string;
          company: string;
          reason: ApplicationReason;
          receipt_check_at: number | null;
          checking: number;
          updated_at: number;
          error: string | null;
        }[]
      ).map((row): ActivityApplication => {
        const { lane, reason } = applicationStatusFrom(row.reason, false);
        return {
          id: row.id,
          ...(row.checking ? { receiptCheckRunning: true } : {}),
          ...(reason === "checking_send" && row.receipt_check_at !== null
            ? { receiptCheckAt: toIso(row.receipt_check_at) }
            : {}),
          // Only while Apply fills in the form: sending and checks keep their own words.
          ...(reason === "filling"
            ? modelWaitFor(store, {
                id: row.id,
                state: "running",
                attempt: row.attempt,
              })
            : {}),
          jobId: row.job_id,
          title: row.title,
          company: row.company,
          lane,
          reason,
          at: toIso(row.updated_at),
          error: row.error,
        };
      });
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

type ActivityStore = ReturnType<typeof openActivityStore>;
