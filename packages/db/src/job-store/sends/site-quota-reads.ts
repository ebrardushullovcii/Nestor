import type { SiteQuotaCooldownDbRow } from "./site-quota-rules";
import {
  normalizeEmployerKey,
  type SiteQuotaCooldown,
} from "@nestor/contracts";

import {
  normalizeHttpOrigin,
  SITE_QUOTA_COOLDOWN_SELECT,
  parseSiteQuotaCooldownRow,
  readActiveSiteQuotaCooldowns,
  findMatchingSiteQuotaCooldown,
} from "./site-quota-rules";
import type { PacingContext } from "./pacing-context";
export function siteQuotaReads(context: Pick<PacingContext, "sql">) {
  const { sql } = context;
  return {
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
  };
}
