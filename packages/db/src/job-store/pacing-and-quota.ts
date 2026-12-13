import {
  normalizeEmployerKey,
  SiteQuotaCooldownSchema,
  type SiteQuotaCooldown,
} from "@nestor/contracts";
import type { SQLInputValue, StatementSync } from "node:sqlite";

import type { JobStore } from "./job-store";

export const EMPLOYER_PACING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_SITE_QUOTA_COOLDOWN_HOURS = 24;
export const MAX_SITE_QUOTA_COOLDOWN_HOURS = 336;

export function normalizeHttpOrigin(
  raw: string | null | undefined,
): string | null {
  const parsed = URL.parse(raw ?? "");
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:"))
    return null;
  return parsed.origin;
}

export function formatSiteQuotaSkipDetail(cooldown: SiteQuotaCooldown): string {
  const host = URL.parse(cooldown.origin)?.host ?? cooldown.origin;
  const reset = cooldown.resetHint ? ` (${cooldown.resetHint})` : "";
  return `Paused by site application quota on ${host}: "${cooldown.quote}"${reset}.`;
}

export function formatEmployerPacingSkipDetail(
  company: string,
  limit: number,
): string {
  return `Reached your per-employer limit (${limit} ${limit === 1 ? "application" : "applications"} to ${company} in 7 days). Change this in Settings > Applying.`;
}

function toIso(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

/**
 * Counts applications per normalized employer key that consume weekly employer
 * pacing slots: submitted/uncertain within `windowMs` plus in-flight queued,
 * running, or submitting rows. Shared between `applyJobs` and Daily run pre-gating.
 */
export function readEmployerPacingUsageMap(
  sql: (query: string) => StatementSync,
  nowMs: number = Date.now(),
  windowMs: number = EMPLOYER_PACING_WINDOW_MS,
  queuedThisCycle: readonly number[] = [],
): Map<string, number> {
  const usedByEmployer = new Map<string, number>();
  const cutoff = nowMs - windowMs;
  const existingRows = sql(
    `SELECT j.company, a.state, a.submitted_at, a.updated_at
     FROM applications a JOIN jobs j ON j.id = a.job_id
     WHERE (a.state = 'submitted' AND COALESCE(a.submitted_at, a.updated_at) >= ?)
        OR (a.state = 'uncertain' AND a.updated_at >= ?)
        OR a.state IN ('queued', 'running', 'submitting')
        OR a.job_id IN (SELECT value FROM json_each(?))`,
  ).all(cutoff, cutoff, JSON.stringify(queuedThisCycle)) as Array<{
    company: string;
    state: string;
    submitted_at: number | null;
    updated_at: number;
  }>;
  for (const existing of existingRows) {
    const key = normalizeEmployerKey(existing.company);
    if (!key) continue;
    usedByEmployer.set(key, (usedByEmployer.get(key) ?? 0) + 1);
  }
  return usedByEmployer;
}

export function createPacingAndQuotaMethods(
  store: JobStore,
  sql: (query: string) => StatementSync,
  changed: (jobIds?: number[]) => void,
) {
  return {
    isQueuedInBulk(id: number): boolean {
      const row = sql(
        "SELECT queued_in_bulk FROM applications WHERE id = ?",
      ).get(id) as { queued_in_bulk: number } | undefined;
      return row?.queued_in_bulk === 1;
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

    recordSiteQuotaCooldown(input: {
      origin: string;
      quote: string;
      scope?: "account" | "site";
      resetHint?: string | null;
      cooldownHours?: number | null;
      sourceApplicationId?: number | null;
      now?: number;
    }): SiteQuotaCooldown {
      const origin = normalizeHttpOrigin(input.origin);
      if (!origin) {
        throw new Error("A site quota cooldown origin must use HTTP or HTTPS.");
      }
      const now = input.now ?? Date.now();
      const rawHours = input.cooldownHours ?? DEFAULT_SITE_QUOTA_COOLDOWN_HOURS;
      const hours = Math.min(
        MAX_SITE_QUOTA_COOLDOWN_HOURS,
        Math.max(1, Math.round(rawHours)),
      );
      const expiresAt = now + hours * 60 * 60 * 1000;
      const scope = input.scope ?? "account";
      const quote = input.quote.trim();
      const resetHint = input.resetHint?.trim() || null;
      const sourceId = input.sourceApplicationId ?? null;
      sql(
        `INSERT INTO site_quota_cooldowns (origin, quote, scope, reset_hint, recorded_at, expires_at, source_application_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(origin) DO UPDATE SET
           quote = excluded.quote,
           scope = excluded.scope,
           reset_hint = excluded.reset_hint,
           recorded_at = excluded.recorded_at,
           expires_at = MAX(site_quota_cooldowns.expires_at, excluded.expires_at),
           source_application_id = excluded.source_application_id`,
      ).run(origin, quote, scope, resetHint, now, expiresAt, sourceId);
      return SiteQuotaCooldownSchema.parse({
        origin,
        quote,
        scope,
        resetHint,
        recordedAt: toIso(now),
        expiresAt: toIso(expiresAt),
        sourceApplicationId: sourceId,
      });
    },

    getActiveSiteQuotaCooldown(
      origin: string,
      now: number = Date.now(),
    ): SiteQuotaCooldown | null {
      const normalized = normalizeHttpOrigin(origin);
      if (!normalized) return null;
      const row = sql(
        `SELECT origin, quote, scope, reset_hint, recorded_at, expires_at, source_application_id
         FROM site_quota_cooldowns WHERE origin = ? AND expires_at > ?`,
      ).get(normalized, now) as
        | {
            origin: string;
            quote: string;
            scope: "account" | "site";
            reset_hint: string | null;
            recorded_at: number;
            expires_at: number;
            source_application_id: number | null;
          }
        | undefined;
      if (!row) return null;
      return SiteQuotaCooldownSchema.parse({
        origin: row.origin,
        quote: row.quote,
        scope: row.scope,
        resetHint: row.reset_hint,
        recordedAt: toIso(row.recorded_at),
        expiresAt: toIso(row.expires_at),
        sourceApplicationId: row.source_application_id,
      });
    },

    listActiveSiteQuotaCooldowns(
      now: number = Date.now(),
    ): SiteQuotaCooldown[] {
      const rows = sql(
        `SELECT origin, quote, scope, reset_hint, recorded_at, expires_at, source_application_id
         FROM site_quota_cooldowns WHERE expires_at > ? ORDER BY expires_at DESC`,
      ).all(now) as Array<{
        origin: string;
        quote: string;
        scope: "account" | "site";
        reset_hint: string | null;
        recorded_at: number;
        expires_at: number;
        source_application_id: number | null;
      }>;
      return rows.map((row) =>
        SiteQuotaCooldownSchema.parse({
          origin: row.origin,
          quote: row.quote,
          scope: row.scope,
          resetHint: row.reset_hint,
          recordedAt: toIso(row.recorded_at),
          expiresAt: toIso(row.expires_at),
          sourceApplicationId: row.source_application_id,
        }),
      );
    },

    clearSiteQuotaCooldown(origin: string): boolean {
      const normalized = normalizeHttpOrigin(origin);
      if (!normalized) return false;
      return (
        sql("DELETE FROM site_quota_cooldowns WHERE origin = ?").run(normalized)
          .changes > 0
      );
    },

    pauseQueuedForSiteQuota(
      origin: string,
      reason: string,
      excludeApplicationId?: number,
    ): number {
      const normalized = normalizeHttpOrigin(origin);
      if (!normalized) return 0;
      return store.transaction(() => {
        const queuedRows = sql(
          `SELECT a.id, a.job_id, j.url, j.apply_url,
                  EXISTS (SELECT 1 FROM application_origins o WHERE o.application_id = a.id AND o.origin = ?) AS has_origin
           FROM applications a JOIN jobs j ON j.id = a.job_id
           WHERE a.state = 'queued' AND a.person_send = 0`,
        ).all(normalized as SQLInputValue) as Array<{
          id: number;
          job_id: number;
          url: string;
          apply_url: string | null;
          has_origin: number;
        }>;
        const now = Date.now();
        const pausedJobIds: number[] = [];
        for (const row of queuedRows) {
          if (row.id === excludeApplicationId) continue;
          const targetOrigin =
            normalizeHttpOrigin(row.apply_url) ?? normalizeHttpOrigin(row.url);
          if (row.has_origin !== 1 && targetOrigin !== normalized) continue;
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
