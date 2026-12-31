import type { SiteQuotaCooldownDbRow } from "./site-quota-rules";
import {
  MAX_SITE_QUOTA_COOLDOWN_HOURS,
  normalizeEmployerKey,
  type SiteQuotaCooldown,
  type SiteQuotaResetKind,
  type SiteQuotaScope,
} from "@nestor/contracts";

import {
  DEFAULT_SITE_QUOTA_COOLDOWN_HOURS,
  normalizeHttpOrigin,
  SITE_QUOTA_COOLDOWN_SELECT,
  parseSiteQuotaCooldownRow,
  normalizeSiteQuotaScopeInput,
} from "./site-quota-rules";
import type { PacingContext } from "./pacing-context";
export function siteQuotaRecord(context: Pick<PacingContext, "store" | "sql">) {
  const { store, sql } = context;
  return {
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
  };
}
