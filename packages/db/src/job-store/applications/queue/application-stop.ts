import {
  AGGRESSIVE_APPROVAL_REQUIRED_ERROR,
  APPLICATION_STOP_REASONS,
  type ApplicationStopCause,
  isAiProviderAccessMessage,
} from "@nestor/contracts";
import { invalidateEmployerFits } from "../../fit/employer-fits";
import type { ApplicationContext } from "../preparation/application-context";
export function applicationStop(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "changed" | "getApplication"
  >,
) {
  const { store, sql, changed, getApplication } = context;
  return {
    skip(id: number, attempt: number, reason: string): boolean {
      return store.transaction(() => {
        const row = sql(
          "UPDATE applications SET state='stopped', disposition='skipped', error=?, updated_at=? WHERE id=? AND attempt=? AND state IN ('running','needs_you') RETURNING job_id",
        ).get(reason, Date.now(), id, attempt) as
          | { job_id: number }
          | undefined;
        if (row) {
          const detached = sql(
            "DELETE FROM application_needs_you WHERE application_id=? RETURNING task_id",
          ).all(id) as { task_id: number }[];
          for (const task of detached)
            sql(`UPDATE needs_you SET resolved_at=? WHERE id=? AND resolved_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM application_needs_you n JOIN applications a ON a.id=n.application_id WHERE n.task_id=needs_you.id AND n.attempt=a.attempt)
            AND NOT EXISTS (SELECT 1 FROM source_needs_you s WHERE s.task_id=needs_you.id)`).run(
              Date.now(),
              task.task_id,
            );
          sql("UPDATE jobs SET location_fit_pending = 1 WHERE id = ?").run(
            row.job_id,
          );
          invalidateEmployerFits(store, getApplication(id)!.company, id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    block(id: number, attempt: number, reason: string): boolean {
      return store.transaction(() => {
        const row = sql(
          "UPDATE applications SET state='needs_you',disposition='blocked',error=?,updated_at=? WHERE id=? AND attempt=? AND state IN ('running','needs_you') RETURNING job_id",
        ).get(reason, Date.now(), id, attempt) as
          | { job_id: number }
          | undefined;
        if (row) {
          if (reason.trim())
            invalidateEmployerFits(store, getApplication(id)!.company, id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    stop(id: number, reason?: string): boolean {
      return store.transaction(() => {
        const row =
          reason === undefined
            ? (sql(
                `UPDATE applications
                 SET state = 'stopped', updated_at = ?, answer_recheck_at = NULL,
                     daily_run_owned = 0, site_quota_paused = 0
                 WHERE id = ? AND state IN ('queued', 'running', 'needs_you', 'ready')
                 RETURNING job_id, error`,
              ).get(Date.now(), id) as
                | { job_id: number; error: string | null }
                | undefined)
            : (sql(
                `UPDATE applications
                 SET state = 'stopped', error = ?, updated_at = ?, answer_recheck_at = NULL,
                     daily_run_owned = 0, site_quota_paused = 0
                 WHERE id = ? AND state IN ('queued', 'running', 'needs_you', 'ready')
                   AND submitted_at IS NULL
                   AND COALESCE(json_extract(submission_outcome_json, '$.outcome'), 'not_submitted') = 'not_submitted'
                 RETURNING job_id, error`,
              ).get(reason, Date.now(), id) as
                | { job_id: number; error: string | null }
                | undefined);
        if (row) {
          if (
            row.error?.trim() &&
            row.error.trim() !== AGGRESSIVE_APPROVAL_REQUIRED_ERROR
          )
            invalidateEmployerFits(store, getApplication(id)!.company, id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },

    /**
     * Stop, recording who stopped it as the caller knows it. Also cancel
     * work waiting for AI access. The row's reason becomes the stop's cause, so
     * the next start never backfills it as unrecorded. The attempt's earlier
     * summary stays in its execution record.
     */
    stopByCause(id: number, cause: ApplicationStopCause): boolean {
      return store.transaction(() => {
        const prior = sql(
          `SELECT state, error FROM applications
           WHERE id = ? AND (state IN ('queued', 'running', 'needs_you', 'ready')
             OR (state = 'failed' AND submitted_at IS NULL AND
               COALESCE(json_extract(submission_outcome_json, '$.outcome'), 'not_submitted') = 'not_submitted'))`,
        ).get(id) as { state: string; error: string | null } | undefined;
        if (
          !prior ||
          (prior.state === "failed" && !isAiProviderAccessMessage(prior.error))
        )
          return false;
        const row = sql(
          `UPDATE applications
           SET state = 'stopped', error = ?, updated_at = ?, answer_recheck_at = NULL,
               daily_run_owned = 0, site_quota_paused = 0
           WHERE id = ? AND state = ?
           RETURNING job_id`,
        ).get(APPLICATION_STOP_REASONS[cause], Date.now(), id, prior.state) as
          | { job_id: number }
          | undefined;
        if (!row) return false;
        // As with a bare stop: only a row that already carried an outcome
        // changes what fit assessments know about the employer.
        if (
          prior.error?.trim() &&
          prior.error.trim() !== AGGRESSIVE_APPROVAL_REQUIRED_ERROR
        )
          invalidateEmployerFits(store, getApplication(id)!.company, id);
        changed([row.job_id]);
        return true;
      });
    },
  };
}
