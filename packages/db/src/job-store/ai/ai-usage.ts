import {
  AiUsageRecordInputSchema,
  AiUsageSearchQuerySchema,
  type AiUsageRecordInput,
  type AiUsageSearchSummary,
  type AiUsageSummary,
  type JobSiteYieldMetricsQuery,
  type JobSiteYieldMetricsResponse,
} from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import { queryWindowTotals } from "./ai-usage-totals";
import {
  queryByPurpose,
  queryByModel,
  queryBySite,
} from "./ai-usage-breakdowns";
import { readSiteYieldMetrics } from "./site-yield";
import { readAiUsageSummary } from "./ai-usage-summary";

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
CREATE INDEX IF NOT EXISTS ai_usage_summary_cover ON ai_usage (
  created_at DESC,
  status,
  purpose,
  provider,
  model,
  site_id,
  input_tokens,
  cached_input_tokens,
  output_tokens,
  reasoning_tokens,
  estimated_cost_usd
);
CREATE INDEX IF NOT EXISTS ai_usage_purpose ON ai_usage (purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_model ON ai_usage (model, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_site_id ON ai_usage (site_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_search_id ON ai_usage (search_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_job_id ON ai_usage (job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_application_id ON ai_usage (application_id, created_at DESC);
CREATE INDEX IF NOT EXISTS job_sightings_by_source_id ON job_sightings (source_id, job_id);
`;

export function createAiUsageStore(store: JobStore) {
  const { sql } = store;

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

    summary: (
      options: { windowDays?: number; nowMs?: number } = {},
    ): AiUsageSummary => readAiUsageSummary(store, options),

    bySearchId(searchIdInput: string): AiUsageSearchSummary {
      const { searchId } = AiUsageSearchQuerySchema.parse({
        searchId: searchIdInput,
      });
      return {
        searchId,
        totals: queryWindowTotals(sql, "search_id = ?", searchId),
        byPurpose: queryByPurpose(sql, "search_id = ?", searchId),
        byModel: queryByModel(sql, "search_id = ?", searchId),
        bySite: queryBySite(sql, "search_id = ?", searchId),
      };
    },

    siteYieldMetrics: (
      options: JobSiteYieldMetricsQuery & { nowMs?: number } = {},
    ): JobSiteYieldMetricsResponse => readSiteYieldMetrics(sql, options),
  };
}
