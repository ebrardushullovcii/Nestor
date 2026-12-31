import {
  doesSiteQuotaCooldownApply,
  formatSiteQuotaCooldownReason,
  MAX_SITE_QUOTA_COOLDOWN_HOURS,
  normalizeEmployerKey,
  SiteQuotaCooldownSchema,
  type SiteQuotaCooldown,
  type SiteQuotaResetKind,
  type SiteQuotaScope,
} from "@nestor/contracts";
import type { SQLInputValue, StatementSync } from "node:sqlite";

import type { JobStore } from "../shared/store";

export { MAX_SITE_QUOTA_COOLDOWN_HOURS };
const EMPLOYER_PACING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_SITE_QUOTA_COOLDOWN_HOURS = 24;

export function normalizeHttpOrigin(
  raw: string | null | undefined,
): string | null {
  const parsed = URL.parse(raw ?? "");
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:"))
    return null;
  return parsed.origin;
}

export function formatSiteQuotaSkipDetail(cooldown: SiteQuotaCooldown): string {
  return formatSiteQuotaCooldownReason(cooldown);
}

type SiteQuotaCooldownDbRow = {
  origin: string;
  quote: string;
  scope: SiteQuotaScope | "account" | "site";
  employer: string | null;
  employer_key: string;
  reset_kind: SiteQuotaResetKind;
  reset_at: number | null;
  reset_hint: string | null;
  window_hours: number | null;
  recorded_at: number;
  expires_at: number;
  source_application_id: number | null;
};

const SITE_QUOTA_COOLDOWN_SELECT = `origin, quote, scope, employer, employer_key, reset_kind, reset_at, reset_hint, window_hours, recorded_at, expires_at, source_application_id`;

function parseSiteQuotaCooldownRow(
  row: SiteQuotaCooldownDbRow,
): SiteQuotaCooldown {
  return SiteQuotaCooldownSchema.parse({
    origin: row.origin,
    quote: row.quote,
    scope: row.scope,
    employer: row.employer,
    employerKey: row.employer_key ?? "",
    resetKind: row.reset_kind ?? "unknown",
    resetAt: row.reset_at !== null ? toIso(row.reset_at) : null,
    resetHint: row.reset_hint,
    windowHours: row.window_hours ?? null,
    recordedAt: toIso(row.recorded_at),
    expiresAt: toIso(row.expires_at),
    sourceApplicationId: row.source_application_id,
  });
}

export function readActiveSiteQuotaCooldowns(
  sql: (query: string) => StatementSync,
  nowMs: number = Date.now(),
): SiteQuotaCooldown[] {
  const rows = sql(
    `SELECT ${SITE_QUOTA_COOLDOWN_SELECT}
     FROM site_quota_cooldowns
     WHERE expires_at > ?
     ORDER BY expires_at DESC, recorded_at DESC`,
  ).all(nowMs) as SiteQuotaCooldownDbRow[];
  return rows.map(parseSiteQuotaCooldownRow);
}

export function findMatchingSiteQuotaCooldown(
  cooldowns: readonly SiteQuotaCooldown[],
  origin: string | null | undefined,
  company?: string | null,
): SiteQuotaCooldown | null {
  const normalized = normalizeHttpOrigin(origin);
  if (!normalized || cooldowns.length === 0) return null;
  for (const cooldown of cooldowns) {
    if (
      doesSiteQuotaCooldownApply(cooldown, {
        origin: normalized,
        company,
      })
    ) {
      return cooldown;
    }
  }
  return null;
}

function normalizeSiteQuotaScopeInput(
  scope: SiteQuotaScope | "account" | "site" | undefined,
): SiteQuotaScope {
  if (scope === "account" || scope === "site" || scope === "platform") {
    return "platform";
  }
  if (scope === "employer") return "employer";
  return "unknown";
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

    recordSiteQuotaCooldown(input: {
      origin: string;
      quote: string;
      scope?: SiteQuotaScope | "account" | "site";
      employer?: string | null;
      resetKind?: SiteQuotaResetKind | null;
      resetAt?: string | null;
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
      const scope = normalizeSiteQuotaScopeInput(input.scope);
      const rawEmployer =
        scope === "platform" ? null : input.employer?.trim() || null;
      const employerKey = rawEmployer ? normalizeEmployerKey(rawEmployer) : "";
      const employer = employerKey ? rawEmployer : null;
      const parsedResetAt = input.resetAt
        ? Date.parse(input.resetAt)
        : Number.NaN;
      const validFutureResetAt =
        Number.isFinite(parsedResetAt) && parsedResetAt > now
          ? parsedResetAt
          : null;
      const windowHours =
        typeof input.cooldownHours === "number" &&
        Number.isFinite(input.cooldownHours) &&
        input.cooldownHours >= 1
          ? Math.min(
              MAX_SITE_QUOTA_COOLDOWN_HOURS,
              Math.max(1, Math.round(input.cooldownHours)),
            )
          : null;
      let resetKind: SiteQuotaResetKind;
      let resetAtMs: number | null = null;
      let expiresAt: number;
      if (input.resetKind === "rolling_window") {
        resetKind = "rolling_window";
        expiresAt =
          now +
          (windowHours ?? DEFAULT_SITE_QUOTA_COOLDOWN_HOURS) * 60 * 60 * 1000;
      } else if (validFutureResetAt !== null) {
        resetKind = "observed_reset";
        resetAtMs = validFutureResetAt;
        expiresAt = validFutureResetAt;
      } else if (input.resetKind === "observed_reset" && windowHours !== null) {
        resetKind = "observed_reset";
        expiresAt = now + windowHours * 60 * 60 * 1000;
      } else if (input.resetKind === "unknown") {
        resetKind = "unknown";
        expiresAt =
          now +
          (windowHours ?? DEFAULT_SITE_QUOTA_COOLDOWN_HOURS) * 60 * 60 * 1000;
      } else if (windowHours !== null) {
        resetKind = "observed_reset";
        expiresAt = now + windowHours * 60 * 60 * 1000;
      } else {
        resetKind = "unknown";
        expiresAt = now + DEFAULT_SITE_QUOTA_COOLDOWN_HOURS * 60 * 60 * 1000;
      }
      const quote = input.quote.trim();
      const resetHint = input.resetHint?.trim() || null;
      const sourceId = input.sourceApplicationId ?? null;
      return store.transaction(() => {
        sql(
          `INSERT INTO site_quota_cooldowns (
             origin, quote, scope, employer, employer_key, reset_kind, reset_at,
             reset_hint, window_hours, recorded_at, expires_at, source_application_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(origin, scope, employer_key) DO UPDATE SET
             quote = excluded.quote,
             employer = COALESCE(excluded.employer, site_quota_cooldowns.employer),
             reset_hint = COALESCE(excluded.reset_hint, site_quota_cooldowns.reset_hint),
             reset_kind = CASE
               WHEN site_quota_cooldowns.expires_at > excluded.recorded_at
                 AND excluded.reset_kind = 'unknown'
                 AND excluded.window_hours IS NULL
                 AND site_quota_cooldowns.reset_kind <> 'unknown'
               THEN site_quota_cooldowns.reset_kind
               ELSE excluded.reset_kind
             END,
             reset_at = CASE
               WHEN site_quota_cooldowns.expires_at > excluded.recorded_at
                 AND excluded.reset_kind = 'unknown'
                 AND excluded.window_hours IS NULL
                 AND site_quota_cooldowns.reset_kind <> 'unknown'
               THEN site_quota_cooldowns.reset_at
               ELSE excluded.reset_at
             END,
             window_hours = CASE
               WHEN site_quota_cooldowns.expires_at > excluded.recorded_at
                 AND excluded.reset_kind = 'unknown'
                 AND excluded.window_hours IS NULL
                 AND site_quota_cooldowns.reset_kind <> 'unknown'
               THEN site_quota_cooldowns.window_hours
               ELSE excluded.window_hours
             END,
             recorded_at = excluded.recorded_at,
             expires_at = CASE
               WHEN site_quota_cooldowns.expires_at > excluded.recorded_at
                 AND excluded.reset_kind = 'unknown'
                 AND excluded.window_hours IS NULL
                 AND site_quota_cooldowns.reset_kind <> 'unknown'
               THEN site_quota_cooldowns.expires_at
               WHEN site_quota_cooldowns.expires_at > excluded.recorded_at
                 AND excluded.reset_kind = 'unknown'
                 AND site_quota_cooldowns.reset_kind = 'unknown'
               THEN MAX(site_quota_cooldowns.expires_at, excluded.expires_at)
               ELSE excluded.expires_at
             END,
             source_application_id = excluded.source_application_id`,
        ).run(
          origin,
          quote,
          scope,
          employer,
          employerKey,
          resetKind,
          resetAtMs,
          resetHint,
          windowHours,
          now,
          expiresAt,
          sourceId,
        );
        if (scope === "employer" && employerKey !== "") {
          sql(
            `DELETE FROM site_quota_cooldowns
             WHERE origin = ? AND scope = 'unknown' AND employer_key = ?`,
          ).run(origin, employerKey);
        }
        const stored = sql(
          `SELECT ${SITE_QUOTA_COOLDOWN_SELECT}
           FROM site_quota_cooldowns
           WHERE origin = ? AND scope = ? AND employer_key = ?`,
        ).get(origin, scope, employerKey) as SiteQuotaCooldownDbRow;
        return parseSiteQuotaCooldownRow(stored);
      });
    },

    getActiveSiteQuotaCooldown(
      origin: string,
      optionsOrNow?: number | { company?: string | null; now?: number },
    ): SiteQuotaCooldown | null {
      const normalized = normalizeHttpOrigin(origin);
      if (!normalized) return null;
      const now =
        typeof optionsOrNow === "number"
          ? optionsOrNow
          : (optionsOrNow?.now ?? Date.now());
      const company =
        typeof optionsOrNow === "object" ? optionsOrNow.company : undefined;
      const rows = sql(
        `SELECT ${SITE_QUOTA_COOLDOWN_SELECT}
         FROM site_quota_cooldowns
         WHERE origin = ? AND expires_at > ?
         ORDER BY expires_at DESC, recorded_at DESC`,
      ).all(normalized, now) as SiteQuotaCooldownDbRow[];
      const parsed = rows.map(parseSiteQuotaCooldownRow);
      return findMatchingSiteQuotaCooldown(parsed, normalized, company);
    },

    listActiveSiteQuotaCooldowns(
      now: number = Date.now(),
    ): SiteQuotaCooldown[] {
      return readActiveSiteQuotaCooldowns(sql, now);
    },

    clearSiteQuotaCooldown(
      origin: string,
      options?: { company?: string | null },
    ): boolean {
      const normalized = normalizeHttpOrigin(origin);
      if (!normalized) return false;
      if (options && "company" in options) {
        const employerKey = options.company
          ? normalizeEmployerKey(options.company)
          : "";
        if (employerKey) {
          return (
            sql(
              `DELETE FROM site_quota_cooldowns
               WHERE origin = ? AND (scope = 'platform' OR employer_key = ?)`,
            ).run(normalized, employerKey).changes > 0
          );
        }
        return (
          sql(
            `DELETE FROM site_quota_cooldowns
             WHERE origin = ? AND scope = 'platform'`,
          ).run(normalized).changes > 0
        );
      }
      return (
        sql("DELETE FROM site_quota_cooldowns WHERE origin = ?").run(normalized)
          .changes > 0
      );
    },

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
