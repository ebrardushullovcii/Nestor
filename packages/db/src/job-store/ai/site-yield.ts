import {
  JobSiteYieldMetricsQuerySchema,
  type JobSiteYieldMetrics,
  type JobSiteYieldMetricsQuery,
  type JobSiteYieldMetricsResponse,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import type { JobStore } from "../shared/store";
import { normalizeCost } from "./ai-usage-totals";
import { DAY_MS } from "../shared/dates";

type SiteYieldRow = {
  siteId: number;
  spendUsd: number;
  aiCalls: number;
  jobsFound: number;
  fit65Found: number;
  jobsOnlyHere: number;
  fit65OnlyHere: number;
  applicationsStarted: number;
  applicationsSubmitted: number;
};

/** What each job site cost and brought in. */
export function readSiteYieldMetrics(
  sql: JobStore["sql"],
  options: JobSiteYieldMetricsQuery & { nowMs?: number },
): JobSiteYieldMetricsResponse {
  const query = JobSiteYieldMetricsQuerySchema.parse({
    ...(options.windowDays !== undefined
      ? { windowDays: options.windowDays }
      : {}),
    ...(options.siteIds !== undefined ? { siteIds: options.siteIds } : {}),
  });
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - query.windowDays * DAY_MS;
  const filterSites = query.siteIds && query.siteIds.length > 0;
  const siteFilterSql = filterSites
    ? "WHERE s.id IN (SELECT value FROM json_each(?))"
    : "";
  const params: SQLInputValue[] = [cutoffMs, cutoffMs, cutoffMs];
  if (filterSites) params.push(JSON.stringify(query.siteIds));

  const rows = sql(
    `WITH usage_by_site AS (
           SELECT
             site_id,
             COALESCE(SUM(estimated_cost_usd), 0) AS spend_usd,
             COUNT(*) AS ai_calls
           FROM ai_usage
           WHERE created_at >= ? AND site_id IS NOT NULL
           GROUP BY site_id
         ),
         jobs_by_site AS (
           SELECT
             js.source_id,
             COUNT(DISTINCT j.id) AS jobs_found,
             COUNT(DISTINCT CASE WHEN j.fit_score >= 65 THEN j.id END) AS fit65_found,
             COUNT(DISTINCT CASE WHEN NOT EXISTS (
               SELECT 1 FROM job_sightings other
               WHERE other.job_id = j.id AND other.source_id <> js.source_id
             ) THEN j.id END) AS jobs_only_here,
             COUNT(DISTINCT CASE WHEN j.fit_score >= 65 AND NOT EXISTS (
               SELECT 1 FROM job_sightings other
               WHERE other.job_id = j.id AND other.source_id <> js.source_id
             ) THEN j.id END) AS fit65_only_here
           FROM job_sightings js
           JOIN jobs j ON j.id = js.job_id
           WHERE j.found_at >= ?
             AND j.hide_owner IS NOT 'closed_listing'
             AND COALESCE(j.stage_note, '') NOT LIKE 'Closed:%'
             AND NOT EXISTS (
               SELECT 1 FROM resumes r
               WHERE r.job_id = j.id
                 AND r.state = 'failed'
                 AND json_extract(r.posting_result_json, '$.category') = 'closed'
                 AND (j.verified_open_at IS NULL OR r.updated_at > j.verified_open_at)
             )
             AND NOT EXISTS (
               SELECT 1 FROM applications a
               WHERE a.job_id = j.id
                 AND a.submitted_at IS NULL
                 AND a.posting_closed = 1
                 AND (j.verified_open_at IS NULL OR a.updated_at > j.verified_open_at)
             )
           GROUP BY js.source_id
         ),
         apps_by_site AS (
           SELECT
             js.source_id,
             COUNT(DISTINCT a.id) AS apps_started,
             COUNT(DISTINCT CASE WHEN a.state = 'submitted' THEN a.id END) AS apps_submitted
           FROM job_sightings js
           JOIN applications a ON a.job_id = js.job_id
           WHERE COALESCE(a.submitted_at, a.updated_at, a.queued_at) >= ?
             AND (a.attempt > 0 OR a.state <> 'queued')
           GROUP BY js.source_id
         )
         SELECT
           s.id AS siteId,
           COALESCE(u.spend_usd, 0) AS spendUsd,
           COALESCE(u.ai_calls, 0) AS aiCalls,
           COALESCE(jb.jobs_found, 0) AS jobsFound,
           COALESCE(jb.fit65_found, 0) AS fit65Found,
           COALESCE(jb.jobs_only_here, 0) AS jobsOnlyHere,
           COALESCE(jb.fit65_only_here, 0) AS fit65OnlyHere,
           COALESCE(ap.apps_started, 0) AS applicationsStarted,
           COALESCE(ap.apps_submitted, 0) AS applicationsSubmitted
         FROM job_sites s
         LEFT JOIN usage_by_site u ON u.site_id = s.id
         LEFT JOIN jobs_by_site jb ON jb.source_id = CAST(s.id AS TEXT)
         LEFT JOIN apps_by_site ap ON ap.source_id = CAST(s.id AS TEXT)
         ${siteFilterSql}
         ORDER BY s.id ASC`,
  ).all(...params) as SiteYieldRow[];

  const bySiteId: Record<string, JobSiteYieldMetrics> = {};
  for (const row of rows) {
    const spendUsd = normalizeCost(row.spendUsd);
    const fit65Found = Number(row.fit65Found);
    const applicationsStarted = Number(row.applicationsStarted);
    const applicationsSubmitted = Number(row.applicationsSubmitted);
    bySiteId[String(row.siteId)] = {
      siteId: Number(row.siteId),
      windowDays: query.windowDays,
      spendUsd,
      aiCalls: Number(row.aiCalls),
      jobsFound: Number(row.jobsFound),
      fit65Found,
      jobsOnlyHere: Number(row.jobsOnlyHere),
      fit65OnlyHere: Number(row.fit65OnlyHere),
      costPerFit65Usd: fit65Found > 0 ? spendUsd / fit65Found : null,
      applicationsStarted,
      applicationsSubmitted,
      submitRate:
        applicationsStarted > 0
          ? applicationsSubmitted / applicationsStarted
          : null,
    };
  }
  return {
    windowDays: query.windowDays,
    generatedAt: new Date(nowMs).toISOString(),
    bySiteId,
  };
}
