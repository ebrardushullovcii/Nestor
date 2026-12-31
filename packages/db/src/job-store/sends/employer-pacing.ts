import { normalizeEmployerKey } from "@nestor/contracts";

import { EMPLOYER_PACING_WINDOW_MS, toIso } from "./employer-pacing-rules";
import type { PacingContext } from "./pacing-context";
export function employerPacing(
  context: Pick<PacingContext, "store" | "sql" | "changed">,
) {
  const { store, sql, changed } = context;
  return {
    isQueuedInBulk(id: number): boolean {
      const row = sql(
        "SELECT queued_in_bulk FROM applications WHERE id = ?",
      ).get(id) as { queued_in_bulk: number } | undefined;
      return row?.queued_in_bulk === 1;
    },

    /** One history read for the whole queue, irrespective of employer count. */
    recentEmployerOutcomes(now = Date.now()) {
      const cutoff = now - EMPLOYER_PACING_WINDOW_MS;
      const rows = sql(
        `SELECT j.company, a.state, COUNT(*) AS n
         FROM applications a JOIN jobs j ON j.id = a.job_id
         WHERE (a.state = 'submitted' AND COALESCE(a.submitted_at, a.updated_at) >= ?)
            OR (a.state = 'uncertain' AND a.updated_at >= ?)
         GROUP BY j.company, a.state`,
      ).iterate(cutoff, cutoff) as Iterable<{
        company: string;
        state: "submitted" | "uncertain";
        n: number;
      }>;
      const counts = new Map<
        string,
        { submittedCount: number; totalCount: number }
      >();
      for (const row of rows) {
        const key = normalizeEmployerKey(row.company);
        if (!key) continue;
        const count = counts.get(key) ?? { submittedCount: 0, totalCount: 0 };
        if (row.state === "submitted") count.submittedCount += row.n;
        count.totalCount += row.n;
        counts.set(key, count);
      }
      return counts;
    },

    countEmployerApplicationsInWindow(
      company: string,
      windowMs: number = EMPLOYER_PACING_WINDOW_MS,
      options?: { excludeApplicationId?: number; now?: number },
    ): {
      submittedCount: number;
      uncertainCount: number;
      totalCount: number;
      recentSubmissions: Array<{
        applicationId: number;
        jobId: number;
        title: string;
        submittedAt: string;
        state: "submitted" | "uncertain";
      }>;
      activeWaveCount: number;
    } {
      const key = normalizeEmployerKey(company);
      if (!key) {
        return {
          submittedCount: 0,
          uncertainCount: 0,
          totalCount: 0,
          recentSubmissions: [],
          activeWaveCount: 0,
        };
      }
      const now = options?.now ?? Date.now();
      const cutoff = now - windowMs;
      const rows = sql(
        `SELECT a.id, a.job_id, j.title, j.company, a.state, a.submitted_at, a.updated_at
         FROM applications a JOIN jobs j ON j.id = a.job_id
         WHERE (a.state = 'submitted' AND COALESCE(a.submitted_at, a.updated_at) >= ?)
            OR (a.state = 'uncertain' AND a.updated_at >= ?)
            OR a.state IN ('queued', 'running', 'submitting')
         ORDER BY COALESCE(a.submitted_at, a.updated_at) DESC, a.id DESC`,
      ).all(cutoff, cutoff) as Array<{
        id: number;
        job_id: number;
        title: string;
        company: string;
        state: string;
        submitted_at: number | null;
        updated_at: number;
      }>;
      let submittedCount = 0;
      let uncertainCount = 0;
      let activeWaveCount = 0;
      const recentSubmissions: Array<{
        applicationId: number;
        jobId: number;
        title: string;
        submittedAt: string;
        state: "submitted" | "uncertain";
      }> = [];
      for (const row of rows) {
        if (normalizeEmployerKey(row.company) !== key) continue;
        if (row.state === "submitted") {
          submittedCount += 1;
          recentSubmissions.push({
            applicationId: row.id,
            jobId: row.job_id,
            title: row.title,
            submittedAt: toIso(row.submitted_at ?? row.updated_at),
            state: "submitted",
          });
        } else if (row.state === "uncertain") {
          uncertainCount += 1;
          recentSubmissions.push({
            applicationId: row.id,
            jobId: row.job_id,
            title: row.title,
            submittedAt: toIso(row.updated_at),
            state: "uncertain",
          });
        } else if (
          row.id !== options?.excludeApplicationId &&
          (row.state === "queued" ||
            row.state === "running" ||
            row.state === "submitting")
        ) {
          activeWaveCount += 1;
        }
      }
      return {
        submittedCount,
        uncertainCount,
        totalCount: submittedCount + uncertainCount,
        recentSubmissions,
        activeWaveCount,
      };
    },

    pauseQueuedForEmployerPacing(
      company: string,
      reason: string,
      options?: { excludeApplicationId?: number; bulkOnly?: boolean },
    ): number {
      const key = normalizeEmployerKey(company);
      if (!key) return 0;
      return store.transaction(() => {
        const queuedRows = sql(
          `SELECT a.id, a.job_id, j.company, a.queued_in_bulk
           FROM applications a JOIN jobs j ON j.id = a.job_id
           WHERE a.state = 'queued' AND a.person_send = 0`,
        ).all() as Array<{
          id: number;
          job_id: number;
          company: string;
          queued_in_bulk: number;
        }>;
        const now = Date.now();
        const pausedJobIds: number[] = [];
        for (const row of queuedRows) {
          if (row.id === options?.excludeApplicationId) continue;
          if (options?.bulkOnly && row.queued_in_bulk !== 1) continue;
          if (normalizeEmployerKey(row.company) !== key) continue;
          const res = sql(
            `UPDATE applications
             SET state = 'stopped', error = ?, updated_at = ?, answer_recheck_at = NULL,
                 site_quota_paused = 0
             WHERE id = ? AND state = 'queued'`,
          ).run(reason, now, row.id);
          if (res.changes) pausedJobIds.push(row.job_id);
        }
        if (pausedJobIds.length > 0) changed(pausedJobIds);
        return pausedJobIds.length;
      });
    },
  };
}
