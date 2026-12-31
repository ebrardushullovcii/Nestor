import { normalizeEmployerKey, type SiteQuotaScope } from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";

import {
  normalizeHttpOrigin,
  normalizeSiteQuotaScopeInput,
} from "./site-quota-rules";
import type { PacingContext } from "./pacing-context";
export function siteQuotaPauses(
  context: Pick<PacingContext, "store" | "sql" | "changed">,
) {
  const { store, sql, changed } = context;
  return {
    pauseQueuedForSiteQuota(
      origin: string,
      reason: string,
      excludeApplicationIdOrOptions?:
        | number
        | {
            excludeApplicationId?: number;
            scope?: SiteQuotaScope | "account" | "site";
            employerKey?: string;
            company?: string | null;
          },
    ): number {
      const normalized = normalizeHttpOrigin(origin);
      if (!normalized) return 0;
      const options =
        typeof excludeApplicationIdOrOptions === "number"
          ? {
              excludeApplicationId: excludeApplicationIdOrOptions,
              scope: "platform" as const,
            }
          : excludeApplicationIdOrOptions;
      const scope =
        options?.scope !== undefined
          ? normalizeSiteQuotaScopeInput(options.scope)
          : "platform";
      const targetEmployerKey =
        scope === "platform"
          ? ""
          : options?.employerKey?.trim() ||
            (options?.company ? normalizeEmployerKey(options.company) : "");
      if (scope !== "platform" && !targetEmployerKey) {
        return 0;
      }
      return store.transaction(() => {
        const queuedRows = sql(
          `SELECT a.id, a.job_id, j.company, j.url, j.apply_url,
                  EXISTS (SELECT 1 FROM application_origins o WHERE o.application_id = a.id AND o.origin = ?) AS has_origin
           FROM applications a JOIN jobs j ON j.id = a.job_id
           WHERE a.state = 'queued' AND a.person_send = 0`,
        ).all(normalized as SQLInputValue) as Array<{
          id: number;
          job_id: number;
          company: string;
          url: string;
          apply_url: string | null;
          has_origin: number;
        }>;
        const now = Date.now();
        const pausedJobIds: number[] = [];
        for (const row of queuedRows) {
          if (row.id === options?.excludeApplicationId) continue;
          const targetOrigin =
            normalizeHttpOrigin(row.apply_url) ?? normalizeHttpOrigin(row.url);
          if (row.has_origin !== 1 && targetOrigin !== normalized) continue;
          if (scope !== "platform") {
            const rowEmployerKey = normalizeEmployerKey(row.company);
            if (!rowEmployerKey || rowEmployerKey !== targetEmployerKey) {
              continue;
            }
          }
          const res = sql(
            `UPDATE applications
             SET state = 'stopped',
                 error = ?,
                 updated_at = ?,
                 answer_recheck_at = NULL,
                 site_quota_paused = CASE
                   WHEN attempt = 0
                     AND submitted_at IS NULL
                     AND submission_outcome_json IS NULL
                     AND disposition IS NULL
                     AND posting_closed = 0
                     AND person_send = 0
                     AND review_refill = 0
                     AND send_request IS NULL
                     AND NOT EXISTS (SELECT 1 FROM application_details d WHERE d.application_id = applications.id)
                     AND NOT EXISTS (SELECT 1 FROM application_attempt_progress p WHERE p.application_id = applications.id)
                     AND NOT EXISTS (SELECT 1 FROM application_needs_you n WHERE n.application_id = applications.id)
                     AND NOT EXISTS (SELECT 1 FROM application_resume_archive r WHERE r.application_id = applications.id)
                     AND NOT EXISTS (SELECT 1 FROM application_origins o WHERE o.application_id = applications.id)
                   THEN 1
                   ELSE 0
                 END
             WHERE id = ? AND state = 'queued'`,
          ).run(reason, now, row.id);
          if (res.changes) pausedJobIds.push(row.job_id);
        }
        if (pausedJobIds.length > 0) changed(pausedJobIds);
        return pausedJobIds.length;
      });
    },

    /**
     * Pauses a claimed application that hit an active site-quota cooldown before
     * any browser/model attempt began. Restores `attempt = 0` and marks
     * `site_quota_paused = 1` only when no prior attempt or work exists.
     */
    pauseRunningForSiteQuota(
      id: number,
      attempt: number,
      reason: string,
    ): boolean {
      return store.transaction(() => {
        const untouched = Boolean(
          sql(
            `SELECT 1 FROM applications a
             WHERE a.id = ? AND a.attempt = ? AND a.state = 'running'
               AND a.attempt = 1
               AND a.submitted_at IS NULL
               AND a.submission_outcome_json IS NULL
               AND a.disposition IS NULL
               AND a.posting_closed = 0
               AND a.person_send = 0
               AND a.review_refill = 0
               AND a.send_request IS NULL
               AND NOT EXISTS (SELECT 1 FROM application_details d WHERE d.application_id = a.id)
               AND NOT EXISTS (SELECT 1 FROM application_attempt_progress p WHERE p.application_id = a.id)
               AND NOT EXISTS (SELECT 1 FROM application_needs_you n WHERE n.application_id = a.id)
               AND NOT EXISTS (SELECT 1 FROM application_resume_archive r WHERE r.application_id = a.id)
               AND NOT EXISTS (SELECT 1 FROM application_origins o WHERE o.application_id = a.id)`,
          ).get(id, attempt),
        );
        const row = sql(
          `UPDATE applications
           SET state = 'stopped',
               attempt = CASE WHEN ? = 1 THEN 0 ELSE attempt END,
               error = ?,
               updated_at = ?,
               answer_recheck_at = NULL,
               site_quota_paused = CASE WHEN ? = 1 THEN 1 ELSE 0 END
           WHERE id = ? AND attempt = ? AND state = 'running'
           RETURNING job_id`,
        ).get(
          untouched ? 1 : 0,
          reason,
          Date.now(),
          untouched ? 1 : 0,
          id,
          attempt,
        ) as { job_id: number } | undefined;
        if (row) changed([row.job_id]);
        return !!row;
      });
    },
  };
}
