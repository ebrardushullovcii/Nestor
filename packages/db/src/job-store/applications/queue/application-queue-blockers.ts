import {
  normalizeEmployerKey,
  type SiteQuotaCooldown,
  type EmployerNeedsYouSummary,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import { buildEmployerNeedsYouSummaryForJob } from "../../needs-you/employers/employer-needs-you-summary";
import { readEmployerRowsHoldingApply } from "../../needs-you/employers/employer-needs-you-rows";
import { HAS_APPLY_READY_RESUME } from "../../resumes/resumes";
import type { ApplicationContext } from "../preparation/application-context";
import {
  findMatchingSiteQuotaCooldown,
  normalizeHttpOrigin,
  readActiveSiteQuotaCooldowns,
} from "../../sends/pacing/site-quota-rules";
import { readEmployerPacingUsageMap } from "../../sends/pacing/employer-pacing-rules";
export function queueBlockers(input: {
  store: ApplicationContext["store"];
  sql: ApplicationContext["sql"];
  now: number;
  options: { maxApplicationsPerEmployerPerWeek?: number | null } | undefined;
  isBulkWave: boolean;
  skipEmployersWithOpenNeedsYou: boolean | undefined;
  queueWhere: string;
  params: SQLInputValue[];
}) {
  const {
    store,
    sql,
    now,
    options,
    isBulkWave,
    skipEmployersWithOpenNeedsYou,
    queueWhere,
    params,
  } = input;
  const openEmployerRows = readEmployerRowsHoldingApply(store);
  const employerBlockedByJob = new Map<number, EmployerNeedsYouSummary>();
  const siteQuotaBlockedByJob = new Map<number, SiteQuotaCooldown>();
  const pacingBlockedByJob = new Map<
    number,
    { company: string; limit: number }
  >();
  const rawEmployerLimit = options?.maxApplicationsPerEmployerPerWeek;
  const employerLimit =
    isBulkWave &&
    typeof rawEmployerLimit === "number" &&
    Number.isInteger(rawEmployerLimit) &&
    rawEmployerLimit >= 1
      ? rawEmployerLimit
      : null;
  const activeCooldowns = isBulkWave
    ? readActiveSiteQuotaCooldowns(sql, now)
    : [];

  if (
    (skipEmployersWithOpenNeedsYou && openEmployerRows.length > 0) ||
    activeCooldowns.length > 0 ||
    employerLimit !== null
  ) {
    const candidates = sql(
      `SELECT j.id, j.company, j.url, j.apply_url, a.state AS app_state, a.submitted_at AS app_submitted_at,
                    json_extract(a.submission_outcome_json, '$.outcome') AS app_outcome
             FROM jobs j
             LEFT JOIN applications a ON a.job_id = j.id
             WHERE ${queueWhere} AND ${HAS_APPLY_READY_RESUME}
             ORDER BY j.id`,
    ).all(...params) as Array<{
      id: number;
      company: string;
      url: string;
      apply_url: string | null;
      app_state: string | null;
      app_submitted_at: number | null;
      app_outcome: string | null;
    }>;
    const usedByEmployer =
      employerLimit !== null
        ? readEmployerPacingUsageMap(sql, now)
        : new Map<string, number>();
    for (const candidate of candidates) {
      // Only apply bulk gating to candidates that would actually be inserted or re-queued.
      const canInsertOrRequeue =
        candidate.app_state === null ||
        ((candidate.app_state === "stopped" ||
          candidate.app_state === "failed") &&
          candidate.app_submitted_at === null &&
          candidate.app_outcome !== "outcome_uncertain");
      if (!canInsertOrRequeue) continue;
      if (skipEmployersWithOpenNeedsYou && openEmployerRows.length > 0) {
        const summary = buildEmployerNeedsYouSummaryForJob(
          openEmployerRows,
          candidate.id,
          candidate.company,
        );
        if (summary) {
          employerBlockedByJob.set(candidate.id, summary);
          continue;
        }
      }
      if (activeCooldowns.length > 0) {
        const targetOrigin =
          normalizeHttpOrigin(candidate.apply_url) ??
          normalizeHttpOrigin(candidate.url);
        const cooldown = findMatchingSiteQuotaCooldown(
          activeCooldowns,
          targetOrigin,
          candidate.company,
        );
        if (cooldown) {
          siteQuotaBlockedByJob.set(candidate.id, cooldown);
          continue;
        }
      }
      if (employerLimit !== null) {
        const key = normalizeEmployerKey(candidate.company);
        if (key) {
          const used = usedByEmployer.get(key) ?? 0;
          if (used >= employerLimit) {
            pacingBlockedByJob.set(candidate.id, {
              company: candidate.company,
              limit: employerLimit,
            });
            continue;
          }
          usedByEmployer.set(key, used + 1);
        }
      }
    }
  }
  return {
    openEmployerRows,
    employerBlockedByJob,
    siteQuotaBlockedByJob,
    pacingBlockedByJob,
  };
}
