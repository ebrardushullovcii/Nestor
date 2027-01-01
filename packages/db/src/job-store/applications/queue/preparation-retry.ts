import {
  ApplicationApplyModeSchema,
  normalizeEmployerKey,
  type ApplicationApplyMode,
} from "@nestor/contracts";
import type { ApplicationContext } from "../preparation/application-context";
import { normalizeHttpOrigin } from "../../sends/pacing/site-quota-rules";
export function preparationRetry(
  context: Pick<ApplicationContext, "store" | "sql" | "changed">,
) {
  const { store, sql, changed } = context;
  return {
    /** Only an explicit Try again / Apply again queues another preparation. */
    retryPreparation(
      id: number,
      attempt: number,
      options?: { automatic?: boolean; mode?: ApplicationApplyMode },
    ): boolean {
      const nextMode =
        options?.automatic !== true && options?.mode !== undefined
          ? ApplicationApplyModeSchema.parse(options.mode)
          : null;
      return store.transaction(() => {
        const now = Date.now();
        const automatic = options?.automatic === true;
        const row = sql(`UPDATE applications SET
          prior_verdict_json = CASE
            WHEN site_quota_paused = 1 AND attempt = 0
              THEN prior_verdict_json
            WHEN posting_closed = 1
              OR disposition IS NOT NULL
              OR COALESCE(trim(error), '') <> ''
            THEN json_object(
              'state', CASE
                WHEN posting_closed = 1 THEN 'closed'
                WHEN disposition = 'skipped' THEN 'skipped'
                ELSE state
              END,
              'postingClosed', posting_closed = 1,
              'disposition', disposition,
              'error', error
            )
            ELSE prior_verdict_json
          END,
          mode = COALESCE(?, mode),
          state='queued', review_refill=0,
          queued_in_bulk=CASE WHEN ? = 1 THEN queued_in_bulk ELSE 0 END,
          quiet_needs_you=CASE WHEN ? = 1 THEN quiet_needs_you ELSE 0 END,
          daily_run_owned=CASE WHEN ? = 1 THEN daily_run_owned ELSE 0 END,
          site_quota_paused=0,
          queued_at=?, updated_at=?, error=NULL, disposition=NULL, posting_closed=0,
          answer_recheck_at=NULL, answer_recheck_revision=NULL
          WHERE id=? AND attempt=? AND state IN ('ready','needs_you','stopped','failed')
          AND submitted_at IS NULL
          AND COALESCE(json_extract(submission_outcome_json,'$.outcome'),'not_submitted')='not_submitted'
          RETURNING job_id`).get(
          nextMode,
          automatic ? 1 : 0,
          automatic ? 1 : 0,
          automatic ? 1 : 0,
          now,
          now,
          id,
          attempt,
        ) as { job_id: number } | undefined;
        if (row) {
          if (!automatic) {
            if (nextMode !== null) {
              sql(
                "DELETE FROM application_instructions WHERE application_id = ?",
              ).run(id);
            }
            const job = sql(
              "SELECT company, url, apply_url FROM jobs WHERE id = ?",
            ).get(row.job_id) as
              | { company: string; url: string; apply_url: string | null }
              | undefined;
            const targetOrigin = job
              ? (normalizeHttpOrigin(job.apply_url) ??
                normalizeHttpOrigin(job.url))
              : null;
            const visitedOrigins = (
              sql(
                "SELECT origin FROM application_origins WHERE application_id = ?",
              ).all(id) as Array<{ origin: string }>
            )
              .map((entry) => normalizeHttpOrigin(entry.origin))
              .filter((entry): entry is string => entry !== null);
            const clearOrigins = new Set<string>([
              ...(targetOrigin ? [targetOrigin] : []),
              ...visitedOrigins,
            ]);
            const employerKey = job?.company
              ? normalizeEmployerKey(job.company)
              : "";
            for (const clearOrigin of clearOrigins) {
              if (employerKey) {
                sql(
                  `DELETE FROM site_quota_cooldowns
                   WHERE origin = ? AND (scope = 'platform' OR employer_key = ?)`,
                ).run(clearOrigin, employerKey);
              } else {
                sql(
                  `DELETE FROM site_quota_cooldowns
                   WHERE origin = ? AND scope = 'platform'`,
                ).run(clearOrigin);
              }
            }
          }
          sql(
            `UPDATE tracker SET status = 'applying', status_at = ?, archived_at = NULL
             WHERE job_id = ? AND status IN ('withdrawn', 'not_sent') AND applied_at IS NULL`,
          ).run(now, row.job_id);
          changed([row.job_id]);
        }
        return !!row;
      });
    },
  };
}

export function preparationAccess(
  context: Pick<
    ApplicationContext,
    "store" | "sql" | "changed" | "getApplication"
  >,
) {
  const { store, sql, changed, getApplication } = context;
  return {
    /** Admit one access retry only after the watcher excludes a person-held page. */
    recheckAccess(id: number, attempt: number): boolean {
      return store.transaction(() => {
        const result =
          sql(`UPDATE application_details SET access_recheck=2 WHERE application_id=? AND attempt=? AND access_recheck=1
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id AND a.attempt=application_details.attempt AND a.state='needs_you')`).run(
            id,
            attempt,
          );
        if (result.changes) changed([getApplication(id)!.jobId]);
        return !!result.changes;
      });
    },

    /**
     * The person pressed Check again on a sign-in they finished: the next run
     * re-enters this application from its own address with GET, under the
     * same sign-in item. A site that still asks stops it there again.
     */
    retryAccessForPerson(id: number, attempt: number): boolean {
      return store.transaction(() => {
        const result =
          sql(`UPDATE application_details SET access_recheck=2 WHERE application_id=? AND attempt=?
          AND EXISTS (SELECT 1 FROM applications a WHERE a.id=application_id AND a.attempt=application_details.attempt AND a.state='needs_you')`).run(
            id,
            attempt,
          );
        if (result.changes) {
          sql(
            "UPDATE applications SET quiet_needs_you = 0, daily_run_owned = 0 WHERE id = ? AND attempt = ?",
          ).run(id, attempt);
          changed([getApplication(id)!.jobId]);
        }
        return !!result.changes;
      });
    },
  };
}
