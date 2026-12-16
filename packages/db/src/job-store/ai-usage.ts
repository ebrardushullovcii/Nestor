import {
  AiUsageRecordInputSchema,
  AiUsageSearchQuerySchema,
  AiUsageSummaryQuerySchema,
  JobSiteYieldMetricsQuerySchema,
  classifyAiUsageStage,
  type AiUsageModelBreakdown,
  type AiUsagePurposeBreakdown,
  type AiUsageRecordInput,
  type AiUsageSearchSummary,
  type AiUsageSiteBreakdown,
  type AiUsageStageBreakdown,
  type AiUsageStageBucket,
  type AiUsageSummary,
  type AiUsageWindowTotals,
  type JobSiteYieldMetrics,
  type JobSiteYieldMetricsQuery,
  type JobSiteYieldMetricsResponse,
} from "@nestor/contracts";
import type { SQLInputValue } from "node:sqlite";
import type { JobStore } from "./job-store";

const DAY_MS = 86_400_000;
const STAGE_ORDER: readonly AiUsageStageBucket[] = [
  "discovery",
  "fit",
  "writing",
  "apply",
  "assistant",
  "other",
];

export const AI_USAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  purpose TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  reasoning_effort TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  search_id TEXT,
  site_id INTEGER,
  job_id INTEGER,
  application_id INTEGER,
  status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'cancelled')),
  UNIQUE (request_id, attempt)
);
CREATE INDEX IF NOT EXISTS ai_usage_created_at ON ai_usage (created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_purpose ON ai_usage (purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_model ON ai_usage (model, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_site_id ON ai_usage (site_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_search_id ON ai_usage (search_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_job_id ON ai_usage (job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_application_id ON ai_usage (application_id, created_at DESC);
CREATE INDEX IF NOT EXISTS job_sightings_by_source_id ON job_sightings (source_id, job_id);
`;

type WindowTotalsRow = {
  calls: number;
  okCalls: number;
  errorCalls: number;
  cancelledCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

type PurposeRow = {
  purpose: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

type ModelRow = {
  provider: string;
  model: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

type SiteUsageRow = {
  siteId: number;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
};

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

function normalizeCost(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value;
}

function toWindowTotals(row: WindowTotalsRow | undefined): AiUsageWindowTotals {
  const calls = Number(row?.calls ?? 0);
  const inputTokens = Number(row?.inputTokens ?? 0);
  const cachedInputTokens = Math.min(
    inputTokens,
    Number(row?.cachedInputTokens ?? 0),
  );
  const outputTokens = Number(row?.outputTokens ?? 0);
  const reasoningTokens = Math.min(
    outputTokens,
    Number(row?.reasoningTokens ?? 0),
  );
  return {
    calls,
    okCalls: Number(row?.okCalls ?? 0),
    errorCalls: Number(row?.errorCalls ?? 0),
    cancelledCalls: Number(row?.cancelledCalls ?? 0),
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningTokens,
    cacheHitRate: inputTokens > 0 ? cachedInputTokens / inputTokens : 0,
    reasoningShare: outputTokens > 0 ? reasoningTokens / outputTokens : 0,
    estimatedCostUsd: normalizeCost(row?.estimatedCostUsd),
  };
}

function buildStageBreakdown(
  byPurpose: readonly AiUsagePurposeBreakdown[],
): AiUsageStageBreakdown[] {
  const map = new Map<AiUsageStageBucket, AiUsageStageBreakdown>();
  for (const stage of STAGE_ORDER) {
    map.set(stage, {
      stage,
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      estimatedCostUsd: 0,
    });
  }
  for (const entry of byPurpose) {
    const bucket = map.get(entry.stage)!;
    bucket.calls += entry.calls;
    bucket.inputTokens += entry.inputTokens;
    bucket.cachedInputTokens += entry.cachedInputTokens;
    bucket.outputTokens += entry.outputTokens;
    bucket.reasoningTokens += entry.reasoningTokens;
    bucket.estimatedCostUsd += entry.estimatedCostUsd;
  }
  return STAGE_ORDER.map((stage) => map.get(stage)!).filter(
    (entry) =>
      entry.calls > 0 ||
      entry.stage === "discovery" ||
      entry.stage === "fit" ||
      entry.stage === "writing" ||
      entry.stage === "apply",
  );
}

function startOfLocalDayMs(nowMs: number): number {
  const date = new Date(nowMs);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

export function createAiUsageStore(store: JobStore) {
  const { sql } = store;

  const queryWindowTotals = (
    whereSql: string,
    ...params: SQLInputValue[]
  ): AiUsageWindowTotals => {
    const row = sql(
      `SELECT
        COUNT(*) AS calls,
        COALESCE(SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END), 0) AS okCalls,
        COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS errorCalls,
        COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelledCalls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE ${whereSql}`,
    ).get(...params) as WindowTotalsRow | undefined;
    return toWindowTotals(row);
  };

  const queryByPurpose = (
    whereSql: string,
    ...params: SQLInputValue[]
  ): AiUsagePurposeBreakdown[] => {
    const rows = sql(
      `SELECT
        purpose,
        COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE ${whereSql}
      GROUP BY purpose
      ORDER BY estimatedCostUsd DESC, calls DESC, purpose ASC`,
    ).all(...params) as PurposeRow[];
    return rows.map((row) => ({
      purpose: row.purpose,
      stage: classifyAiUsageStage(row.purpose),
      calls: Number(row.calls),
      inputTokens: Number(row.inputTokens),
      cachedInputTokens: Number(row.cachedInputTokens),
      outputTokens: Number(row.outputTokens),
      reasoningTokens: Number(row.reasoningTokens),
      estimatedCostUsd: normalizeCost(row.estimatedCostUsd),
    }));
  };

  const queryByModel = (
    whereSql: string,
    ...params: SQLInputValue[]
  ): AiUsageModelBreakdown[] => {
    const rows = sql(
      `SELECT
        provider,
        model,
        COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE ${whereSql}
      GROUP BY provider, model
      ORDER BY estimatedCostUsd DESC, calls DESC, model ASC`,
    ).all(...params) as ModelRow[];
    return rows.map((row) => ({
      provider: row.provider,
      model: row.model,
      calls: Number(row.calls),
      inputTokens: Number(row.inputTokens),
      cachedInputTokens: Number(row.cachedInputTokens),
      outputTokens: Number(row.outputTokens),
      reasoningTokens: Number(row.reasoningTokens),
      estimatedCostUsd: normalizeCost(row.estimatedCostUsd),
    }));
  };

  const queryBySite = (
    whereSql: string,
    ...params: SQLInputValue[]
  ): AiUsageSiteBreakdown[] => {
    const rows = sql(
      `SELECT
        site_id AS siteId,
        COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(cached_input_tokens), 0) AS cachedInputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        COALESCE(SUM(reasoning_tokens), 0) AS reasoningTokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS estimatedCostUsd
      FROM ai_usage
      WHERE ${whereSql} AND site_id IS NOT NULL
      GROUP BY site_id
      ORDER BY estimatedCostUsd DESC, calls DESC, site_id ASC`,
    ).all(...params) as SiteUsageRow[];
    return rows.map((row) => ({
      siteId: Number(row.siteId),
      calls: Number(row.calls),
      inputTokens: Number(row.inputTokens),
      cachedInputTokens: Number(row.cachedInputTokens),
      outputTokens: Number(row.outputTokens),
      reasoningTokens: Number(row.reasoningTokens),
      estimatedCostUsd: normalizeCost(row.estimatedCostUsd),
    }));
  };

  return {
    record(input: AiUsageRecordInput): boolean {
      const parsed = AiUsageRecordInputSchema.parse(input);
      const result = sql(
        `INSERT OR IGNORE INTO ai_usage (
          request_id, attempt, created_at, purpose, provider, model,
          reasoning_effort, input_tokens, cached_input_tokens, output_tokens,
          reasoning_tokens, estimated_cost_usd, search_id, site_id, job_id,
          application_id, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        parsed.requestId,
        parsed.attempt,
        parsed.createdAt,
        parsed.purpose,
        parsed.provider,
        parsed.model,
        parsed.reasoningEffort ?? null,
        parsed.inputTokens,
        parsed.cachedInputTokens,
        parsed.outputTokens,
        parsed.reasoningTokens,
        parsed.estimatedCostUsd,
        parsed.searchId ?? null,
        parsed.siteId ?? null,
        parsed.jobId ?? null,
        parsed.applicationId ?? null,
        parsed.status,
      );
      return Number(result.changes) > 0;
    },

    summary(
      options: { windowDays?: number; nowMs?: number } = {},
    ): AiUsageSummary {
      const { windowDays } = AiUsageSummaryQuerySchema.parse({
        ...(options.windowDays !== undefined
          ? { windowDays: options.windowDays }
          : {}),
      });
      const nowMs = options.nowMs ?? Date.now();
      const todayStartMs = startOfLocalDayMs(nowMs);
      const sevenDaysCutoffMs = nowMs - 7 * DAY_MS;
      const thirtyDaysCutoffMs = nowMs - 30 * DAY_MS;
      const windowCutoffMs = nowMs - windowDays * DAY_MS;
      const byPurpose = queryByPurpose("created_at >= ?", windowCutoffMs);
      return {
        generatedAt: new Date(nowMs).toISOString(),
        windowDays,
        today: queryWindowTotals("created_at >= ?", todayStartMs),
        last7d: queryWindowTotals("created_at >= ?", sevenDaysCutoffMs),
        last30d: queryWindowTotals("created_at >= ?", thirtyDaysCutoffMs),
        byStage: buildStageBreakdown(byPurpose),
        byPurpose,
        byModel: queryByModel("created_at >= ?", windowCutoffMs),
        bySite: queryBySite("created_at >= ?", windowCutoffMs),
      };
    },

    bySearchId(searchIdInput: string): AiUsageSearchSummary {
      const { searchId } = AiUsageSearchQuerySchema.parse({
        searchId: searchIdInput,
      });
      return {
        searchId,
        totals: queryWindowTotals("search_id = ?", searchId),
        byPurpose: queryByPurpose("search_id = ?", searchId),
        byModel: queryByModel("search_id = ?", searchId),
        bySite: queryBySite("search_id = ?", searchId),
      };
    },

    siteYieldMetrics(
      options: JobSiteYieldMetricsQuery & { nowMs?: number } = {},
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
    },
  };
}
export type AiUsageStore = ReturnType<typeof createAiUsageStore>;
