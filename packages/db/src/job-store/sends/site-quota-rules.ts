import {
  doesSiteQuotaCooldownApply,
  formatSiteQuotaCooldownReason,
  SiteQuotaCooldownSchema,
  type SiteQuotaCooldown,
  type SiteQuotaResetKind,
  type SiteQuotaScope,
} from "@nestor/contracts";
import type { StatementSync } from "node:sqlite";

import { toIso } from "./employer-pacing-rules";

export const DEFAULT_SITE_QUOTA_COOLDOWN_HOURS = 24;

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

export type SiteQuotaCooldownDbRow = {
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

export const SITE_QUOTA_COOLDOWN_SELECT = `origin, quote, scope, employer, employer_key, reset_kind, reset_at, reset_hint, window_hours, recorded_at, expires_at, source_application_id`;

export function parseSiteQuotaCooldownRow(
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

export function normalizeSiteQuotaScopeInput(
  scope: SiteQuotaScope | "account" | "site" | undefined,
): SiteQuotaScope {
  if (scope === "account" || scope === "site" || scope === "platform") {
    return "platform";
  }
  if (scope === "employer") return "employer";
  return "unknown";
}
